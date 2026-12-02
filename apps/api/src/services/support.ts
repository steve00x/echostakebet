// Support inbox: players write to the team (from Help or the account page);
// staff answer in the back office. Players get a notification on each reply.
import { all, one, run, tx, type DB } from '../db.ts';
import { conflict, notFound, tooMany } from '../lib/errors.ts';
import { notify } from './notifications.ts';
import { localPhone } from '../../../../packages/shared/phone.ts';

export const SUPPORT_TOPICS = ['deposit', 'withdrawal', 'bet', 'account', 'games', 'other'] as const;
export type SupportTopic = (typeof SUPPORT_TOPICS)[number];
/** Open conversations one player may have at a time (stops floods). */
const MAX_OPEN = 5;

const ticketDTO = (t: Record<string, any>) => ({
  id: t.id as number, subject: t.subject as string, topic: t.topic as SupportTopic, status: t.status as 'open' | 'answered' | 'closed',
  createdAt: t.created_at as number, updatedAt: t.updated_at as number, unread: !!t.player_unread,
});

// ---------- Player side ----------

export function createTicket(db: DB, userId: number, input: { subject: string; topic: SupportTopic; body: string }, now = Date.now()) {
  const open = Number(one(db, "SELECT COUNT(*) AS n FROM support_tickets WHERE user_id = ? AND status != 'closed'", userId)!.n);
  if (open >= MAX_OPEN) throw tooMany(`You already have ${open} open conversations. Add to one of those instead.`);
  return tx(db, () => {
    const { id } = run(db, 'INSERT INTO support_tickets (user_id, subject, topic, created_at, updated_at) VALUES (?, ?, ?, ?, ?)', userId, input.subject, input.topic, now, now);
    run(db, 'INSERT INTO support_messages (ticket_id, author_id, staff, body, created_at) VALUES (?, ?, 0, ?, ?)', id, userId, input.body, now);
    return getTicket(db, id, userId);
  });
}

export function myTickets(db: DB, userId: number) {
  return all(db, 'SELECT * FROM support_tickets WHERE user_id = ? ORDER BY updated_at DESC LIMIT 50', userId).map(ticketDTO);
}

/** One conversation; when userId is given it must be that player's (and marks replies read). */
export function getTicket(db: DB, id: number, userId?: number) {
  const t = one(db, 'SELECT t.*, u.phone FROM support_tickets t JOIN users u ON u.id = t.user_id WHERE t.id = ?', id);
  if (!t || (userId != null && t.user_id !== userId)) throw notFound('Conversation not found');
  if (userId != null && t.player_unread) run(db, 'UPDATE support_tickets SET player_unread = 0 WHERE id = ?', id);
  const messages = all(db, 'SELECT m.*, u.phone FROM support_messages m JOIN users u ON u.id = m.author_id WHERE m.ticket_id = ? ORDER BY m.id', id).map((m) => ({
    id: m.id as number, staff: !!m.staff, body: m.body as string, createdAt: m.created_at as number,
    // Players see "EchoStake team", never which admin answered.
    author: m.staff ? (userId != null ? 'EchoStake team' : localPhone(m.phone)) : 'You',
  }));
  return { ...ticketDTO(t), userId: t.user_id as number, phone: localPhone(t.phone), messages };
}

export function playerReply(db: DB, userId: number, id: number, body: string, now = Date.now()) {
  const t = one(db, 'SELECT * FROM support_tickets WHERE id = ? AND user_id = ?', id, userId);
  if (!t) throw notFound('Conversation not found');
  run(db, 'INSERT INTO support_messages (ticket_id, author_id, staff, body, created_at) VALUES (?, ?, 0, ?, ?)', id, userId, body, now);
  // Writing again reopens a closed conversation.
  run(db, "UPDATE support_tickets SET status = 'open', updated_at = ? WHERE id = ?", now, id);
  return getTicket(db, id, userId);
}

export const unreadReplies = (db: DB, userId: number) => Number(one(db, 'SELECT COUNT(*) AS n FROM support_tickets WHERE user_id = ? AND player_unread = 1', userId)!.n);

// ---------- Staff side ----------

export function inbox(db: DB, status: 'open' | 'answered' | 'closed' | 'all') {
  const rows = all(
    db,
    `SELECT t.*, u.phone, a.phone AS assignee,
            (SELECT body FROM support_messages m WHERE m.ticket_id = t.id ORDER BY m.id DESC LIMIT 1) AS last_body
       FROM support_tickets t JOIN users u ON u.id = t.user_id LEFT JOIN users a ON a.id = t.assigned_to
      ${status === 'all' ? '' : 'WHERE t.status = ?'} ORDER BY t.updated_at DESC LIMIT 100`,
    ...(status === 'all' ? [] : [status]),
  );
  const counts = Object.fromEntries(all(db, 'SELECT status, COUNT(*) AS n FROM support_tickets GROUP BY status').map((r) => [r.status, Number(r.n)]));
  return {
    tickets: rows.map((t) => ({ ...ticketDTO(t), userId: t.user_id as number, phone: localPhone(t.phone), assignee: t.assignee ? localPhone(t.assignee) : null, preview: String(t.last_body ?? '').slice(0, 140) })),
    counts: { open: counts.open ?? 0, answered: counts.answered ?? 0, closed: counts.closed ?? 0 },
  };
}

export function staffReply(db: DB, adminId: number, id: number, body: string, close: boolean, now = Date.now()) {
  const t = one(db, 'SELECT * FROM support_tickets WHERE id = ?', id);
  if (!t) throw notFound('Conversation not found');
  tx(db, () => {
    run(db, 'INSERT INTO support_messages (ticket_id, author_id, staff, body, created_at) VALUES (?, ?, 1, ?, ?)', id, adminId, body, now);
    run(db, 'UPDATE support_tickets SET status = ?, assigned_to = COALESCE(assigned_to, ?), player_unread = 1, updated_at = ? WHERE id = ?', close ? 'closed' : 'answered', adminId, now, id);
  });
  notify(db, t.user_id, { kind: 'system', title: 'Reply from EchoStake support', body: `${t.subject}: ${body.slice(0, 120)}`, link: `/account/support/${id}`, event: 'support_reply' }, now);
  return getTicket(db, id);
}

export function setTicketStatus(db: DB, id: number, status: 'open' | 'closed', now = Date.now()) {
  const t = one(db, 'SELECT status FROM support_tickets WHERE id = ?', id);
  if (!t) throw notFound('Conversation not found');
  if (t.status === status) throw conflict('NO_CHANGE', `Already ${status}`);
  run(db, 'UPDATE support_tickets SET status = ?, updated_at = ? WHERE id = ?', status, now, id);
  return getTicket(db, id);
}

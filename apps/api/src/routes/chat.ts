// Player chat routes, and the staff (CEO / Director) chat oversight routes.
import { createHmac, timingSafeEqual } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { config } from '../config.ts';
import { z } from 'zod';
import type { AppContext } from '../context.ts';
import { parse } from '../lib/validate.ts';
import { requireUser } from '../lib/http.ts';
import { badRequest } from '../lib/errors.ts';
import { presenceFor } from '../services/presence.ts';
import {
  deleteStatus, postStatus, reportStatus, replyToStatus, staffDismissStatusReport, staffRemoveStatus, staffStatusReports, statusFeed, statusImage, statusViewers, viewStatus,
} from '../services/status.ts';
import { currentGroupCall, joinGroupCall, leaveGroupCall, pingGroupCall, startGroupCall } from '../services/group-calls.ts';
import { answerCall, answerCallPermission, markCallVideo, currentCall, declineFromAlert, endCall, reportCall, requestCallPermission, startCall } from '../services/calls.ts';
import {
  acceptChatTerms, addMembers, setChatPrefs, setWallpaper, editMessage, reactToMessage, setChatPrivacy, staffCloseFlag, staffFlags, blockPlayer, chatStatus, conversation, createGroup, deleteMessage, findPlayers, joinByCode, leaveGroup,
  decideRequest, getMedia, groupPhoto, joinRequests, setGroupPhoto, updateGroupInfo, updateGroupSettings, listConversations, markRead, messages, sendMedia, staffMedia, myBlocks, newInviteCode, openDm, removeMember, reportMessage, sendMessage, setMemberRole,
  staffBan, staffCloseReport, staffConversations, staffDeleteMessage, staffReadConversation, staffReports, unblockPlayer, unreadTotal,
} from '../services/chat.ts';

const id = z.object({ id: z.coerce.number().int().positive() });
const member = z.object({ id: z.coerce.number().int().positive(), userId: z.coerce.number().int().positive() });
const usernames = z.array(z.string().trim().max(20)).max(50);
const limited = (max: number) => ({ config: { rateLimit: { max, timeWindow: '1 minute' } } });

export function chatRoutes(app: FastifyInstance, ctx: AppContext): void {
  const { db } = ctx;
  const me = (req: Parameters<typeof requireUser>[0]) => requireUser(req);

  // ---- Players ----
  app.get('/chat/status', async (req) => chatStatus(db, await me(req)));
  app.post('/chat/accept', async (req) => {
    const userId = await me(req);
    acceptChatTerms(db, userId, req.ip);
    return chatStatus(db, userId);
  });
  app.put('/chat/privacy', async (req) => {
    const userId = await me(req);
    setChatPrivacy(db, userId, parse(z.object({ findByPhone: z.boolean().optional(), readReceipts: z.boolean().optional(), showOnline: z.boolean().optional() }), req.body), req.ip);
    return chatStatus(db, userId);
  });
  // Online / "active 5 min ago" for players you know (chat members, recent pool opponents).
  app.get('/presence', limited(120), async (req) => {
    const { ids } = parse(z.object({ ids: z.string().max(1200) }), req.query);
    return { presence: presenceFor(db, await me(req), ids.split(',').map(Number)) };
  });
  // Your own choices for one chat: mute (8 hours, a week, always, off), pin, archive.
  app.put('/chat/:id/prefs', async (req) => {
    const userId = await me(req);
    const convId = parse(id, req.params).id;
    setChatPrefs(db, userId, convId, parse(z.object({ mute: z.enum(['8h', '1w', 'always', 'off']).optional(), pinned: z.boolean().optional(), archived: z.boolean().optional() }), req.body));
    return { conversation: conversation(db, userId, convId) };
  });
  // ---- Status: 24-hour posts for your private-chat contacts ----
  app.get('/status', async (req) => statusFeed(db, await me(req)));
  app.post('/status', { bodyLimit: 13_000_000, ...limited(10) }, async (req) => {
    const b = parse(z.object({
      kind: z.enum(['text', 'image', 'video']), body: z.string().max(400).optional(), bg: z.string().max(20).optional(),
      audience: z.enum(['contacts', 'everyone']).optional(),
      durationMs: z.number().int().min(0).max(31_000).optional(),
      data: z.string().max(12_800_000).optional(), width: z.number().int().positive().max(4096).optional(), height: z.number().int().positive().max(4096).optional(),
    }), req.body);
    return { status: postStatus(db, await me(req), b) };
  });
  app.get('/status/:id/image', async (req, reply) => {
    const f = statusImage(db, await me(req), parse(id, req.params).id);
    reply.header('cache-control', 'private, max-age=3600').header('x-content-type-options', 'nosniff').type(f.mime);
    return reply.send(Buffer.from(f.data));
  });
  app.post('/status/:id/view', async (req) => {
    viewStatus(db, await me(req), parse(id, req.params).id);
    return { ok: true };
  });
  app.get('/status/:id/viewers', async (req) => ({ viewers: statusViewers(db, await me(req), parse(id, req.params).id) }));
  app.post('/status/:id/reply', limited(20), async (req) => replyToStatus(db, await me(req), parse(id, req.params).id, parse(z.object({ body: z.string().trim().min(1).max(1000) }), req.body).body));
  app.delete('/status/:id', async (req) => {
    deleteStatus(db, await me(req), parse(id, req.params).id);
    return { ok: true };
  });
  app.post('/status/:id/report', limited(10), async (req) => {
    reportStatus(db, await me(req), parse(id, req.params).id, parse(z.object({ reason: z.string().max(300) }), req.body).reason, req.ip);
    return { ok: true };
  });

  // ---- Voice calls (private chats only) ----
  app.post('/chat/:id/call', limited(10), async (req) => {
    const b = parse(z.object({ video: z.boolean().optional() }), req.body ?? {});
    return startCall(db, await me(req), parse(id, req.params).id, Date.now(), !!b.video);
  });
  // Decline from the phone's call alert (no login; the alert carries the call's one-time secret).
  app.post('/calls/:id/decline-alert', limited(20), async (req) => {
    declineFromAlert(db, parse(id, req.params).id, parse(z.object({ token: z.string().min(16).max(64) }), req.body).token);
    return { ok: true };
  });
  // New accounts ask before calling; the other person allows it or says not now.
  app.post('/chat/:id/call-request', limited(10), async (req) => requestCallPermission(db, await me(req), parse(id, req.params).id));
  app.post('/chat/:id/call-request/answer', limited(20), async (req) =>
    answerCallPermission(db, await me(req), parse(id, req.params).id, parse(z.object({ allow: z.boolean() }), req.body).allow));
  app.get('/calls/current', async (req) => currentCall(db, await me(req)));
  // ---- Group voice calls (up to 8 people in a group chat) ----
  app.post('/chat/:id/group-call', limited(10), async (req) => startGroupCall(db, await me(req), parse(id, req.params).id));
  app.get('/gcalls/current', async (req) => currentGroupCall(db, await me(req)));
  app.post('/gcalls/:id/join', limited(20), async (req) => joinGroupCall(db, await me(req), parse(id, req.params).id));
  app.post('/gcalls/:id/leave', async (req) => leaveGroupCall(db, await me(req), parse(id, req.params).id));
  app.post('/gcalls/:id/ping', async (req) => pingGroupCall(db, await me(req), parse(id, req.params).id));
  app.post('/calls/:id/answer', async (req) => answerCall(db, await me(req), parse(id, req.params).id));
  app.post('/calls/:id/video', async (req) => markCallVideo(db, await me(req), parse(id, req.params).id));
  app.post('/calls/:id/end', async (req) => ({ call: endCall(db, await me(req), parse(id, req.params).id) }));
  app.post('/calls/:id/report', limited(10), async (req) => {
    reportCall(db, await me(req), parse(id, req.params).id, parse(z.object({ reason: z.string().max(300) }), req.body).reason, req.ip);
    return { ok: true };
  });
  app.put('/chat/wallpaper', async (req) => {
    const userId = await me(req);
    setWallpaper(db, userId, parse(z.object({ key: z.string().max(30) }), req.body).key);
    return chatStatus(db, userId);
  });
  app.get('/chat/unread', async (req) => ({ unread: unreadTotal(db, await me(req)) }));
  app.get('/chat/players', limited(60), async (req) => ({ players: findPlayers(db, await me(req), parse(z.object({ q: z.string().max(20) }), req.query).q) }));
  app.get('/chat', async (req) => ({ conversations: listConversations(db, await me(req)) }));
  app.post('/chat/dm', limited(20), async (req) => {
    const b = parse(z.object({ username: z.string().trim().min(1).max(20).optional(), userId: z.number().int().positive().optional() }).refine((x) => x.username || x.userId, 'Choose who to message'), req.body);
    return { id: openDm(db, await me(req), b) };
  });
  app.post('/chat/groups', limited(10), async (req) => {
    const b = parse(z.object({ name: z.string().max(60), usernames: usernames.default([]) }), req.body);
    return { id: createGroup(db, await me(req), b, req.ip) };
  });
  app.post('/chat/join', limited(20), async (req) => joinByCode(db, await me(req), parse(z.object({ code: z.string().trim().min(4).max(16) }), req.body).code));
  app.get('/chat/blocks', async (req) => ({ blocks: myBlocks(db, await me(req)) }));
  app.post('/chat/blocks/:id', async (req) => {
    blockPlayer(db, await me(req), parse(id, req.params).id, req.ip);
    return { ok: true };
  });
  app.delete('/chat/blocks/:id', async (req) => {
    unblockPlayer(db, await me(req), parse(id, req.params).id);
    return { ok: true };
  });
  app.patch('/chat/messages/:id', limited(30), async (req) => {
    editMessage(db, await me(req), parse(id, req.params).id, parse(z.object({ body: z.string().max(2000) }), req.body).body);
    return { ok: true };
  });
  app.post('/chat/messages/:id/react', limited(60), async (req) => ({
    reactions: reactToMessage(db, await me(req), parse(id, req.params).id, parse(z.object({ emoji: z.string().max(16).nullable() }), req.body).emoji),
  }));
  app.delete('/chat/messages/:id', async (req) => {
    deleteMessage(db, await me(req), parse(id, req.params).id);
    return { ok: true };
  });
  app.post('/chat/messages/:id/report', limited(10), async (req) => {
    reportMessage(db, await me(req), parse(id, req.params).id, parse(z.object({ reason: z.string().max(300) }), req.body).reason, req.ip);
    return { ok: true };
  });
  app.get('/chat/:id', async (req) => ({ conversation: conversation(db, await me(req), parse(id, req.params).id) }));
  app.get('/chat/:id/messages', async (req) => {
    const q = parse(z.object({ before: z.coerce.number().int().positive().optional() }), req.query);
    return messages(db, await me(req), parse(id, req.params).id, q.before);
  });
  app.post('/chat/:id/messages', limited(40), async (req) => {
    const b = parse(z.object({ body: z.string().max(2000), replyTo: z.number().int().positive().nullable().optional() }), req.body);
    return { message: sendMessage(db, await me(req), parse(id, req.params).id, b.body, Date.now(), b.replyTo) };
  });
  // Photos and voice notes: the file travels as base64 in JSON (resized / recorded small on the phone).
  app.post('/chat/:id/media', { bodyLimit: 13_000_000, config: { rateLimit: { max: 10, timeWindow: '1 minute' } } }, async (req) => {
    const b = parse(
      z.object({
        kind: z.enum(['image', 'audio', 'video']),
        data: z.string().min(16).max(12_800_000),
        caption: z.string().max(2000).optional(),
        replyTo: z.number().int().positive().nullable().optional(),
        durationMs: z.number().int().min(0).max(120_000).optional(),
        width: z.number().int().min(1).max(10_000).optional(),
        height: z.number().int().min(1).max(10_000).optional(),
      }),
      req.body,
    );
    return { message: sendMedia(db, await me(req), parse(id, req.params).id, b) };
  });
  // Videos travel as raw bytes (no base64: about a quarter less to upload); details in the query.
  app.addContentTypeParser('application/octet-stream', { parseAs: 'buffer', bodyLimit: 9_700_000 }, (_req, body, done) => done(null, body));
  app.post('/chat/:id/media/video', { bodyLimit: 9_700_000, config: { rateLimit: { max: 10, timeWindow: '1 minute' } } }, async (req) => {
    if (!Buffer.isBuffer(req.body)) throw badRequest('INVALID_FILE', 'Send the video file');
    const q = parse(
      z.object({
        caption: z.string().max(2000).optional(),
        replyTo: z.coerce.number().int().positive().optional(),
        durationMs: z.coerce.number().int().min(0).max(120_000).optional(),
        width: z.coerce.number().int().min(1).max(10_000).optional(),
        height: z.coerce.number().int().min(1).max(10_000).optional(),
      }),
      req.query,
    );
    return { message: sendMedia(db, await me(req), parse(id, req.params).id, { kind: 'video', data: req.body, ...q }) };
  });
  // Videos stream (play while downloading): a short-lived signed link, because a <video>
  // tag can't send the sign-in header. Membership and expiry are checked again on every request.
  const mediaSig = (mediaId: number, userId: number, exp: number) =>
    createHmac('sha256', `echostake-media:${config.jwtSecret}`).update(`${mediaId}.${userId}.${exp}`).digest('base64url');
  app.get('/chat/media/:id/link', async (req) => {
    const userId = await me(req);
    const mediaId = parse(id, req.params).id;
    getMedia(db, userId, mediaId);
    const exp = Date.now() + 6 * 3600_000;
    return { path: `/chat/media/${mediaId}/stream?u=${userId}&e=${exp}&s=${mediaSig(mediaId, userId, exp)}` };
  });
  app.get('/chat/media/:id/stream', async (req, reply) => {
    const mediaId = parse(id, req.params).id;
    const q = parse(z.object({ u: z.coerce.number().int().positive(), e: z.coerce.number().int(), s: z.string().max(100) }), req.query);
    const want = Buffer.from(mediaSig(mediaId, q.u, q.e));
    const got = Buffer.from(q.s);
    if (q.e < Date.now() || want.length !== got.length || !timingSafeEqual(want, got)) return reply.code(403).send({ error: { code: 'LINK', message: 'This link has expired' } });
    const f = getMedia(db, q.u, mediaId);
    const buf = Buffer.from(f.data);
    const total = buf.length;
    reply.header('accept-ranges', 'bytes').header('cache-control', 'private, max-age=3600').header('x-content-type-options', 'nosniff').type(f.mime);
    const m = /^bytes=(\d*)-(\d*)$/.exec(String(req.headers.range ?? ''));
    if (m && (m[1] || m[2])) {
      let start = m[1] ? Number(m[1]) : Math.max(0, total - Number(m[2]));
      const end = m[1] && m[2] ? Math.min(Number(m[2]), total - 1) : total - 1;
      if (start < 0) start = 0;
      if (start >= total || start > end) return reply.code(416).header('content-range', `bytes */${total}`).send();
      return reply.code(206).header('content-range', `bytes ${start}-${end}/${total}`).send(buf.subarray(start, end + 1));
    }
    return reply.send(buf);
  });
  app.get('/chat/media/:id', async (req, reply) => {
    const f = getMedia(db, await me(req), parse(id, req.params).id);
    reply.header('cache-control', 'private, max-age=86400').header('x-content-type-options', 'nosniff').type(f.mime);
    return reply.send(Buffer.from(f.data));
  });
  app.post('/chat/:id/read', async (req) => {
    markRead(db, await me(req), parse(id, req.params).id);
    return { ok: true };
  });
  app.post('/chat/:id/members', async (req) => addMembers(db, await me(req), parse(id, req.params).id, parse(z.object({ usernames }), req.body).usernames));
  app.delete('/chat/:id/members/:userId', async (req) => {
    const p = parse(member, req.params);
    removeMember(db, await me(req), p.id, p.userId);
    return { ok: true };
  });
  app.put('/chat/:id/members/:userId/role', async (req) => {
    const p = parse(member, req.params);
    setMemberRole(db, await me(req), p.id, p.userId, parse(z.object({ role: z.enum(['admin', 'member']) }), req.body).role);
    return { ok: true };
  });
  app.post('/chat/:id/leave', async (req) => {
    leaveGroup(db, await me(req), parse(id, req.params).id);
    return { ok: true };
  });
  // ---- Group profile and settings ----
  app.patch('/chat/:id/info', async (req) => {
    const b = parse(z.object({ name: z.string().max(80).optional(), description: z.string().max(600).nullable().optional() }), req.body);
    updateGroupInfo(db, await me(req), parse(id, req.params).id, b, req.ip);
    return { ok: true };
  });
  app.put('/chat/:id/photo', { bodyLimit: 500_000, config: { rateLimit: { max: 10, timeWindow: '1 minute' } } }, async (req) => {
    setGroupPhoto(db, await me(req), parse(id, req.params).id, parse(z.object({ data: z.string().min(16).max(450_000) }), req.body).data, req.ip);
    return { ok: true };
  });
  app.delete('/chat/:id/photo', async (req) => {
    setGroupPhoto(db, await me(req), parse(id, req.params).id, null, req.ip);
    return { ok: true };
  });
  app.get('/chat/:id/photo', async (req, reply) => {
    const f = groupPhoto(db, await me(req), parse(id, req.params).id);
    reply.header('cache-control', 'private, max-age=86400').header('x-content-type-options', 'nosniff').type(f.mime);
    return reply.send(Buffer.from(f.data));
  });
  app.put('/chat/:id/settings', async (req) => {
    const who = z.enum(['all', 'admins']);
    const b = parse(z.object({ editInfo: who.optional(), send: who.optional(), add: who.optional(), approve: z.boolean().optional() }), req.body);
    return { settings: updateGroupSettings(db, await me(req), parse(id, req.params).id, b, req.ip) };
  });
  app.get('/chat/:id/requests', async (req) => ({ requests: joinRequests(db, await me(req), parse(id, req.params).id) }));
  app.post('/chat/:id/requests/:userId', async (req) => {
    const p = parse(member, req.params);
    decideRequest(db, await me(req), p.id, p.userId, parse(z.object({ approve: z.boolean() }), req.body).approve);
    return { ok: true };
  });
  app.post('/chat/:id/invite-code', async (req) => ({ code: newInviteCode(db, await me(req), parse(id, req.params).id) }));

  // ---- Staff: CEO and Directors (the 'chat' permission, enforced for all /admin routes) ----
  // Status moderation (same 'chat' permission as all /admin/chat routes).
  app.get('/admin/chat/statuses', async (req) => ({ reports: staffStatusReports(db, parse(z.object({ status: z.enum(['open', 'closed']).default('open') }), req.query).status === 'open') }));
  app.get('/admin/chat/statuses/:id/image', async (req, reply) => {
    const f = statusImage(db, await me(req), parse(id, req.params).id, true);
    reply.header('cache-control', 'private, no-store').header('x-content-type-options', 'nosniff').type(f.mime);
    return reply.send(Buffer.from(f.data));
  });
  app.post('/admin/chat/statuses/:id/remove', async (req) => {
    staffRemoveStatus(db, await me(req), parse(id, req.params).id, req.ip);
    return { ok: true };
  });
  app.post('/admin/chat/status-reports/:id/dismiss', async (req) => {
    staffDismissStatusReport(db, await me(req), parse(id, req.params).id, req.ip);
    return { ok: true };
  });
  app.get('/admin/chat/reports', async (req) => ({ reports: staffReports(db, parse(z.object({ status: z.enum(['open', 'closed']).default('open') }), req.query).status) }));
  app.get('/admin/chat/flags', async (req) => ({ flags: staffFlags(db, parse(z.object({ status: z.enum(['open', 'closed']).default('open') }), req.query).status) }));
  app.post('/admin/chat/flags/:id/close', async (req) => {
    staffCloseFlag(db, await me(req), parse(id, req.params).id, parse(z.object({ outcome: z.string().trim().min(3).max(200) }), req.body).outcome, req.ip);
    return { ok: true };
  });
  app.get('/admin/chat/conversations', async (req) => {
    const q = parse(z.object({ q: z.string().max(40).optional(), page: z.coerce.number().int().min(1).default(1) }), req.query);
    return { conversations: staffConversations(db, q.q, q.page) };
  });
  app.get('/admin/chat/conversations/:id', async (req) => ({ conversation: staffReadConversation(db, await me(req), parse(id, req.params).id, req.ip) }));
  app.get('/admin/chat/media/:id', async (req, reply) => {
    const f = staffMedia(db, parse(id, req.params).id);
    reply.header('cache-control', 'private, no-store').header('x-content-type-options', 'nosniff').type(f.mime);
    return reply.send(Buffer.from(f.data));
  });
  app.post('/admin/chat/messages/:id/remove', async (req) => {
    staffDeleteMessage(db, await me(req), parse(id, req.params).id, req.ip);
    return { ok: true };
  });
  app.post('/admin/chat/users/:id/ban', async (req) => {
    const b = parse(z.object({ days: z.number().int().min(0).max(365), reason: z.string().trim().max(200) }), req.body);
    if (b.days > 0 && b.reason.length < 3) throw badRequest('REASON', 'Give a reason (3+ characters)');
    staffBan(db, await me(req), parse(id, req.params).id, b.days, b.reason, req.ip);
    return { ok: true };
  });
  app.post('/admin/chat/reports/:id/close', async (req) => {
    staffCloseReport(db, await me(req), parse(id, req.params).id, parse(z.object({ outcome: z.string().trim().min(3).max(200) }), req.body).outcome, req.ip);
    return { ok: true };
  });
}

// Admin team: roles (CEO, Director, Finance, Support, Trader), login history
// and "log out everywhere". Only the CEO appoints Directors; there is always
// at least one CEO.
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { AppContext } from '../context.ts';
import { all, one, run, tx } from '../db.ts';
import { parse } from '../lib/validate.ts';
import { badRequest, conflict, forbidden, notFound } from '../lib/errors.ts';
import { requireUser } from '../lib/http.ts';
import { adminRoleOf, audit, requireAdminUser } from '../services/users.ts';
import { revokeAll } from '../services/auth.ts';
import { localPhone, normalizeKenyanPhone } from '../../../../packages/shared/phone.ts';
import { ADMIN_ROLES, canManageRole, ROLE_NAMES, type AdminRole } from '../../../../packages/shared/roles.ts';

const idParam = z.object({ id: z.coerce.number().int().positive() });
const roleSchema = z.enum(ADMIN_ROLES);

export function adminTeamRoutes(app: FastifyInstance, ctx: AppContext): void {
  const { db } = ctx;
  const actor = async (req: Parameters<typeof requireUser>[0]) => {
    const id = await requireUser(req);
    const u = requireAdminUser(db, id);
    return { id, role: adminRoleOf(u) };
  };
  const ceoCount = () => Number(one(db, "SELECT COUNT(*) AS n FROM users WHERE role = 'admin' AND deleted_at IS NULL AND COALESCE(admin_role, 'ceo') = 'ceo'")!.n);
  const mustManage = (me: AdminRole, target: AdminRole) => {
    if (!canManageRole(me, target)) throw forbidden('NO_PERMISSION', target === 'director' || target === 'ceo' ? 'Only the CEO can appoint or remove Directors and the CEO.' : `A ${ROLE_NAMES[me]} can't change this admin.`);
  };

  app.get('/admin/team', async (req) => {
    await actor(req);
    const now = Date.now();
    const rows = all(db, "SELECT * FROM users WHERE role = 'admin' AND deleted_at IS NULL ORDER BY id");
    return {
      admins: rows.map((u) => {
        const last = one(db, "SELECT ip, detail, created_at FROM audit_log WHERE user_id = ? AND action = 'session_started' ORDER BY id DESC LIMIT 1", u.id);
        const sessions = Number(one(db, 'SELECT COUNT(*) AS n FROM refresh_tokens WHERE user_id = ? AND revoked = 0 AND expires_at > ?', u.id, now)!.n);
        return {
          id: u.id as number, phone: localPhone(u.phone), role: adminRoleOf(u), twoStep: !!u.totp_enabled_at, sessions,
          lastLogin: last ? { at: last.created_at as number, ip: last.ip as string | null, device: last.detail ? (JSON.parse(last.detail).device as string) : null } : null,
        };
      }),
    };
  });

  app.post('/admin/team', async (req) => {
    const me = await actor(req);
    const b = parse(z.object({ phone: z.string().trim().min(9).max(15), role: roleSchema }), req.body);
    mustManage(me.role, b.role);
    const phone = normalizeKenyanPhone(b.phone);
    if (!phone) throw badRequest('INVALID_PHONE', 'Enter a valid Kenyan mobile number');
    const u = one(db, 'SELECT * FROM users WHERE phone = ? AND deleted_at IS NULL', phone);
    if (!u) throw notFound('No account with that number. They must register on EchoStake first.');
    if (!u.verified) throw conflict('NOT_VERIFIED', 'That account has not verified its phone number yet');
    if (u.role === 'admin') throw conflict('ALREADY_ADMIN', `Already an admin (${ROLE_NAMES[adminRoleOf(u)]}). Change their role instead.`);
    run(db, "UPDATE users SET role = 'admin', admin_role = ? WHERE id = ?", b.role, u.id);
    audit(db, me.id, 'admin_added', { userId: u.id, role: b.role }, req.ip);
    return { ok: true };
  });

  app.patch('/admin/team/:id', async (req) => {
    const me = await actor(req);
    const { id } = parse(idParam, req.params);
    const b = parse(z.object({ role: roleSchema }), req.body);
    if (id === me.id) throw conflict('OWN_ROLE', "You can't change your own role. Ask the CEO.");
    tx(db, () => {
      const u = one(db, "SELECT * FROM users WHERE id = ? AND role = 'admin' AND deleted_at IS NULL", id);
      if (!u) throw notFound('Admin not found');
      const from = adminRoleOf(u);
      mustManage(me.role, from);
      mustManage(me.role, b.role);
      if (from === 'ceo' && b.role !== 'ceo' && ceoCount() <= 1) throw conflict('LAST_CEO', 'There must always be a CEO. Appoint another CEO first.');
      run(db, 'UPDATE users SET admin_role = ? WHERE id = ?', b.role, id);
      audit(db, me.id, 'admin_role_changed', { userId: id, from, to: b.role }, req.ip);
    });
    return { ok: true };
  });

  app.delete('/admin/team/:id', async (req) => {
    const me = await actor(req);
    const { id } = parse(idParam, req.params);
    if (id === me.id) throw conflict('SELF', "You can't remove yourself.");
    tx(db, () => {
      const u = one(db, "SELECT * FROM users WHERE id = ? AND role = 'admin' AND deleted_at IS NULL", id);
      if (!u) throw notFound('Admin not found');
      const from = adminRoleOf(u);
      mustManage(me.role, from);
      if (from === 'ceo' && ceoCount() <= 1) throw conflict('LAST_CEO', 'There must always be a CEO.');
      run(db, "UPDATE users SET role = 'user', admin_role = NULL WHERE id = ?", id);
      revokeAll(db, id);
      audit(db, me.id, 'admin_removed', { userId: id, role: from }, req.ip);
    });
    return { ok: true };
  });

  app.get('/admin/team/:id/logins', async (req) => {
    await actor(req);
    const { id } = parse(idParam, req.params);
    const rows = all(
      db,
      "SELECT action, ip, detail, created_at FROM audit_log WHERE user_id = ? AND action IN ('session_started', 'login_failed', 'mfa_failed', 'payout_denied') ORDER BY id DESC LIMIT 40",
      id,
    );
    return {
      logins: rows.map((r) => ({
        at: r.created_at as number, ip: r.ip as string | null,
        ok: r.action === 'session_started',
        what: r.action === 'session_started' ? 'Logged in' : r.action === 'login_failed' ? 'Wrong password' : r.action === 'mfa_failed' ? 'Wrong authenticator code' : 'Payout refused (wrong password or code)',
        device: r.detail ? ((JSON.parse(r.detail).device as string | undefined) ?? null) : null,
      })),
    };
  });

  app.post('/admin/team/:id/logout-everywhere', async (req) => {
    const me = await actor(req);
    const { id } = parse(idParam, req.params);
    const u = one(db, "SELECT * FROM users WHERE id = ? AND role = 'admin' AND deleted_at IS NULL", id);
    if (!u) throw notFound('Admin not found');
    if (id !== me.id) mustManage(me.role, adminRoleOf(u));
    revokeAll(db, id);
    audit(db, me.id, 'admin_logged_out_everywhere', { userId: id }, req.ip);
    return { ok: true };
  });
}

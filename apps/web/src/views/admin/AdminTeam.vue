<script setup lang="ts">
import { askConfirm } from '@/utils/dialog';
import { computed, onMounted, ref } from 'vue';
import AppIcon from '@/components/AppIcon.vue';
import { del, get, patch, post } from '@/api/client';
import { dateTime, timeAgo } from '@/utils/format';
import { useAuth } from '@/stores/auth';
import { useUi } from '@/stores/ui';
import { ADMIN_ROLES, canManageRole, ROLE_INFO, ROLE_NAMES, type AdminRole } from '@shared/roles';

interface Admin {
  id: number;
  phone: string;
  role: AdminRole;
  twoStep: boolean;
  sessions: number;
  lastLogin: { at: number; ip: string | null; device: string | null } | null;
}
interface Login {
  at: number;
  ip: string | null;
  ok: boolean;
  what: string;
  device: string | null;
}

const auth = useAuth();
const ui = useUi();
const admins = ref<Admin[]>([]);
const error = ref<string | null>(null);
const busy = ref(false);
const phone = ref('');
const role = ref<AdminRole>('support');
const open = ref<number | null>(null);
const logins = ref<Login[]>([]);

const me = computed(() => auth.user?.adminRole ?? 'ceo');
const givable = computed(() => ADMIN_ROLES.filter((r) => canManageRole(me.value, r)));
const msg = (e: unknown, f: string) => (e instanceof Error ? e.message : f);

/** "Chrome on Android" from a user-agent string. */
function deviceName(ua: string | null): string {
  if (!ua) return 'Unknown device';
  const os = /Android/.test(ua) ? 'Android' : /iPhone|iPad/.test(ua) ? 'iPhone' : /Windows/.test(ua) ? 'Windows' : /Mac OS/.test(ua) ? 'Mac' : /Linux/.test(ua) ? 'Linux' : '';
  const br = /Edg\//.test(ua) ? 'Edge' : /OPR\//.test(ua) ? 'Opera' : /Chrome\//.test(ua) ? 'Chrome' : /Firefox\//.test(ua) ? 'Firefox' : /Safari\//.test(ua) ? 'Safari' : '';
  return br && os ? `${br} on ${os}` : br || os || ua.slice(0, 40);
}

async function load() {
  try {
    admins.value = (await get<{ admins: Admin[] }>('/admin/team')).admins;
  } catch (e) {
    error.value = msg(e, 'Failed to load the team');
  }
}
async function act(fn: () => Promise<unknown>, done: string) {
  busy.value = true;
  error.value = null;
  try {
    await fn();
    ui.toast(done, 'success');
    await load();
  } catch (e) {
    error.value = msg(e, 'That did not work');
  } finally {
    busy.value = false;
  }
}
const add = () =>
  act(async () => {
    await post('/admin/team', { phone: phone.value, role: role.value });
    phone.value = '';
  }, `Added as ${ROLE_NAMES[role.value]}`);
const change = (a: Admin, r: AdminRole) => act(() => patch(`/admin/team/${a.id}`, { role: r }), `${a.phone} is now ${ROLE_NAMES[r]}`);
async function remove(a: Admin) {
  if (!await askConfirm(`Remove ${a.phone} from the admin team? They will be logged out everywhere.`)) return;
  void act(() => del(`/admin/team/${a.id}`), 'Removed from the team');
}
async function logoutAll(a: Admin) {
  const self = a.id === auth.user?.id;
  if (!await askConfirm(self ? 'Log yourself out on every device, including this one?' : `Log ${a.phone} out on every device?`)) return;
  void act(() => post(`/admin/team/${a.id}/logout-everywhere`), 'Logged out everywhere').then(() => {
    if (self) void auth.logout();
  });
}
async function history(a: Admin) {
  if (open.value === a.id) {
    open.value = null;
    return;
  }
  try {
    logins.value = (await get<{ logins: Login[] }>(`/admin/team/${a.id}/logins`)).logins;
    open.value = a.id;
  } catch (e) {
    error.value = msg(e, 'Failed to load login history');
  }
}
const manageable = (a: Admin) => a.id !== auth.user?.id && canManageRole(me.value, a.role);
onMounted(load);
</script>

<template>
  <div class="team">
    <div v-if="error" class="alert alert-error">{{ error }}</div>

    <section class="card card-pad">
      <h2><AppIcon name="users" :size="18" /> Admin team</h2>
      <p class="muted small">Each role sees only its part of the back office. Directors can add, change and remove any admin except the CEO. Only the CEO can appoint another CEO, and there is always at least one.</p>
      <ul class="roles">
        <li v-for="r in ADMIN_ROLES" :key="r"><strong>{{ ROLE_NAMES[r] }}</strong> <span class="muted">{{ ROLE_INFO[r] }}</span></li>
      </ul>
    </section>

    <section v-if="givable.length" class="card card-pad">
      <h3>Add an admin</h3>
      <p class="muted small">The person must already have a verified EchoStake account.</p>
      <form class="add" @submit.prevent="add">
        <div class="field"><label for="tm-phone">Phone number</label><input id="tm-phone" v-model="phone" class="input" inputmode="tel" placeholder="0712345678" required /></div>
        <div class="field">
          <label for="tm-role">Role</label>
          <select id="tm-role" v-model="role" class="input">
            <option v-for="r in givable" :key="r" :value="r">{{ ROLE_NAMES[r] }}</option>
          </select>
        </div>
        <button class="btn btn-primary" type="submit" :disabled="busy" :aria-busy="busy"><AppIcon name="plus" :size="16" /> Add</button>
      </form>
    </section>

    <section class="card card-pad">
      <div class="table-wrap">
        <table class="table">
          <thead><tr><th>Admin</th><th>Role</th><th>Two-step</th><th>Last login</th><th class="r">Devices</th><th></th></tr></thead>
          <tbody>
            <template v-for="a in admins" :key="a.id">
              <tr>
                <td class="num">{{ a.phone }}<span v-if="a.id === auth.user?.id" class="muted small"> (you)</span></td>
                <td>
                  <select v-if="manageable(a)" class="input sel" :value="a.role" :disabled="busy" :aria-label="`Role for ${a.phone}`" @change="change(a, ($event.target as HTMLSelectElement).value as AdminRole)">
                    <option v-for="r in givable" :key="r" :value="r">{{ ROLE_NAMES[r] }}</option>
                  </select>
                  <span v-else class="status-pill admin">{{ ROLE_NAMES[a.role] }}</span>
                </td>
                <td><span class="status-pill" :class="a.twoStep ? 'completed' : 'pending'">{{ a.twoStep ? 'On' : 'Off' }}</span></td>
                <td class="small">
                  <template v-if="a.lastLogin">{{ timeAgo(a.lastLogin.at) }} · {{ deviceName(a.lastLogin.device) }}<span v-if="a.lastLogin.ip" class="muted"> · {{ a.lastLogin.ip }}</span></template>
                  <span v-else class="muted">—</span>
                </td>
                <td class="r num">{{ a.sessions }}</td>
                <td class="acts">
                  <button class="btn btn-ghost btn-sm" @click="history(a)"><AppIcon name="history" :size="14" /> Logins</button>
                  <button v-if="manageable(a) || a.id === auth.user?.id" class="btn btn-ghost btn-sm" :disabled="busy || !a.sessions" @click="logoutAll(a)"><AppIcon name="logout" :size="14" /> Log out everywhere</button>
                  <button v-if="manageable(a)" class="btn btn-ghost btn-sm down" :disabled="busy" @click="remove(a)"><AppIcon name="trash" :size="14" /> Remove</button>
                </td>
              </tr>
              <tr v-if="open === a.id" class="hist">
                <td colspan="6">
                  <p v-if="!logins.length" class="muted small">No logins recorded yet.</p>
                  <ul v-else class="logins">
                    <li v-for="(l, i) in logins" :key="i" :class="{ bad: !l.ok }">
                      <AppIcon :name="l.ok ? 'check-circle' : 'shield'" :size="14" />
                      <strong>{{ l.what }}</strong>
                      <span class="muted">{{ dateTime(l.at) }}<template v-if="l.device"> · {{ deviceName(l.device) }}</template><template v-if="l.ip"> · {{ l.ip }}</template></span>
                    </li>
                  </ul>
                </td>
              </tr>
            </template>
          </tbody>
        </table>
      </div>
    </section>
  </div>
</template>

<style scoped>
.team {
  display: flex;
  flex-direction: column;
  gap: 14px;
}
h2 {
  display: flex;
  align-items: center;
  gap: 8px;
  margin: 0 0 4px;
}
h3 {
  margin: 0 0 4px;
}
.roles {
  list-style: none;
  padding: 0;
  margin: 10px 0 0;
  display: grid;
  gap: 6px;
  font-size: var(--fs-sm);
}
.add {
  display: flex;
  flex-wrap: wrap;
  gap: 10px;
  align-items: end;
  margin-top: 8px;
}
.add .field {
  margin: 0;
  min-width: 180px;
}
.sel {
  padding: 6px 8px;
  min-width: 120px;
}
.acts {
  display: flex;
  gap: 4px;
  flex-wrap: wrap;
  justify-content: flex-end;
}
.logins {
  list-style: none;
  padding: 0;
  margin: 0;
  display: grid;
  gap: 6px;
  font-size: var(--fs-sm);
}
.logins li {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
  color: var(--green, inherit);
}
.logins li.bad {
  color: var(--coral);
}
.logins li .muted {
  color: var(--muted);
}
.hist td {
  background: var(--surface-2, var(--surface));
}
</style>

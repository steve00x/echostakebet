<script setup lang="ts">
import { computed, reactive, ref, watch } from 'vue';
import AdminPager from './AdminPager.vue';
import { usePaged } from './usePaged';
import AppIcon from '@/components/AppIcon.vue';
import EmptyState from '@/components/ui/EmptyState.vue';
import { ApiError, get, patch, post, put } from '@/api/client';
import { useUi } from '@/stores/ui';
import { formatKES, kickoff } from '@/utils/format';

interface Row {
  id: number; sport: string; competition: string; home: string; away: string; startTime: number; status: string; minute: number;
  homeScore: number; awayScore: number; suspended: boolean; voided: boolean; selections: number; openStake: number; streamUrl: string | null;
}
interface CatalogComp { id: number; name: string; active: boolean }
interface CatalogSport { slug: string; name: string; competitions: CatalogComp[] }

const ui = useUi();
const status = ref<'live' | 'upcoming' | 'finished'>('live');
const q = ref('');
const applied = ref('');
const list = usePaged<Row>(() => `/admin/matches?status=${status.value}${applied.value ? `&q=${encodeURIComponent(applied.value)}` : ''}`, 'matches');
const voiding = ref<Row | null>(null);
const streaming = ref<Row | null>(null);
const streamInput = ref('');
function startStream(m: Row) {
  streaming.value = m;
  streamInput.value = m.streamUrl ?? '';
}
async function saveStream(clear = false) {
  const m = streaming.value;
  if (!m) return;
  const url = clear ? null : streamInput.value.trim() || null;
  if (await act(() => put(`/admin/matches/${m.id}/stream`, { url }), url ? 'Stream attached' : 'Stream removed')) streaming.value = null;
}
const reason = ref('');
const busy = ref(false);

// ---- New fixture ----
const showNew = ref(false);
const catalog = ref<CatalogSport[]>([]);
const teams = ref<{ id: number; name: string }[]>([]);
const nf = reactive({ competitionId: 0, home: '', away: '', start: '' });
const comps = computed(() => catalog.value.flatMap((s) => s.competitions.filter((c) => c.active).map((c) => ({ ...c, sport: s.name }))));

async function openNew() {
  showNew.value = !showNew.value;
  if (showNew.value && !catalog.value.length) catalog.value = (await get<{ sports: CatalogSport[] }>('/admin/catalog')).sports;
}
watch(() => nf.competitionId, async (id) => {
  nf.home = '';
  nf.away = '';
  teams.value = id ? (await get<{ teams: { id: number; name: string }[] }>(`/admin/competitions/${id}/teams`)).teams : [];
});

const toLocalInput = (ts: number) => {
  const d = new Date(ts - new Date().getTimezoneOffset() * 60_000);
  return d.toISOString().slice(0, 16);
};
nf.start = toLocalInput(Date.now() + 2 * 3600_000);

async function act(fn: () => Promise<unknown>, ok: string) {
  busy.value = true;
  try {
    await fn();
    ui.toast(ok, 'success');
    await list.reload();
    return true;
  } catch (e) {
    ui.toast(e instanceof ApiError ? e.message : 'Action failed', 'error');
    return false;
  } finally {
    busy.value = false;
  }
}

async function createFixture() {
  const ok = await act(
    () => post('/admin/fixtures', { competitionId: nf.competitionId, home: nf.home, away: nf.away, startTime: new Date(nf.start).getTime() }),
    `${nf.home} v ${nf.away} scheduled`,
  );
  if (ok) {
    showNew.value = false;
    status.value = 'upcoming';
  }
}

// ---- Reschedule ----
const rescheduling = ref<Row | null>(null);
const newStart = ref('');
function startReschedule(m: Row) {
  rescheduling.value = m;
  newStart.value = toLocalInput(m.startTime);
}
async function saveReschedule() {
  if (!rescheduling.value) return;
  const m = rescheduling.value;
  if (await act(() => patch(`/admin/fixtures/${m.id}`, { startTime: new Date(newStart.value).getTime() }), 'Fixture rescheduled')) rescheduling.value = null;
}

const toggleSuspend = (m: Row) => act(() => post(`/admin/matches/${m.id}/suspend`, { suspended: !m.suspended }), m.suspended ? 'Markets reopened' : 'Markets suspended');

async function confirmVoid() {
  if (!voiding.value) return;
  if (await act(() => post(`/admin/matches/${voiding.value!.id}/void`, { reason: reason.value }), 'Match voided and stakes refunded')) {
    voiding.value = null;
    reason.value = '';
  }
}
</script>

<template>
  <div class="fx">
    <section class="card">
      <div class="toolbar">
        <div class="seg" role="tablist" aria-label="Fixture status">
          <button v-for="s in (['live', 'upcoming', 'finished'] as const)" :key="s" role="tab" class="seg-btn" :class="{ active: status === s }" :aria-selected="status === s" @click="status = s">{{ s[0]!.toUpperCase() + s.slice(1) }}</button>
        </div>
        <form class="search" @submit.prevent="applied = q.trim()">
          <input v-model="q" class="input" placeholder="Team name" aria-label="Search fixtures" />
          <button class="btn btn-sm">Search</button>
        </form>
        <button class="btn btn-primary btn-sm" :aria-expanded="showNew" @click="openNew"><AppIcon name="plus" :size="16" /> New fixture</button>
      </div>

      <Transition name="fade">
        <form v-if="showNew" class="newfx" @submit.prevent="createFixture">
          <div class="field">
            <label for="nf-comp">Competition</label>
            <select id="nf-comp" v-model.number="nf.competitionId" class="input">
              <option :value="0">Choose…</option>
              <option v-for="c in comps" :key="c.id" :value="c.id">{{ c.sport }} · {{ c.name }}</option>
            </select>
          </div>
          <div class="field">
            <label for="nf-home">Home</label>
            <select id="nf-home" v-model="nf.home" class="input" :disabled="!teams.length">
              <option value="">Choose…</option>
              <option v-for="t in teams" :key="t.id" :value="t.name" :disabled="t.name === nf.away">{{ t.name }}</option>
            </select>
          </div>
          <div class="field">
            <label for="nf-away">Away</label>
            <select id="nf-away" v-model="nf.away" class="input" :disabled="!teams.length">
              <option value="">Choose…</option>
              <option v-for="t in teams" :key="t.id" :value="t.name" :disabled="t.name === nf.home">{{ t.name }}</option>
            </select>
          </div>
          <div class="field">
            <label for="nf-start">Kick-off (your local time)</label>
            <input id="nf-start" v-model="nf.start" class="input" type="datetime-local" />
          </div>
          <div class="nf-actions">
            <button type="button" class="btn btn-ghost btn-sm" @click="showNew = false">Cancel</button>
            <button class="btn btn-primary btn-sm" :aria-busy="busy" :disabled="busy || !nf.competitionId || !nf.home || !nf.away || !nf.start">Schedule fixture</button>
          </div>
          <p class="muted small hint">Odds are priced automatically from team ratings. A team can't play twice within 3 hours.</p>
        </form>
      </Transition>

      <div v-if="voiding" class="confirm alert alert-warn">
        <p><strong>Void {{ voiding.home }} v {{ voiding.away }}?</strong> All selections on this match become void (odds 1.00). Singles are refunded; multis continue without this leg. This cannot be undone.</p>
        <div class="row">
          <input v-model="reason" class="input" placeholder="Reason (e.g. fixture cancelled)" aria-label="Void reason" />
          <button class="btn btn-ghost btn-sm" @click="voiding = null">Cancel</button>
          <button class="btn btn-danger btn-sm" :aria-busy="busy" :disabled="busy || reason.trim().length < 3" @click="confirmVoid">Void match</button>
        </div>
      </div>

      <div v-if="streaming" class="confirm alert">
        <p><strong>Live stream for {{ streaming.home }} v {{ streaming.away }}</strong> · Paste the embed link from your licensed stream provider. Players with a funded account see it in a Watch tab.</p>
        <div class="row">
          <input v-model="streamInput" class="input" type="url" placeholder="https://player.provider.com/embed/…" aria-label="Stream embed link" />
          <button class="btn btn-ghost btn-sm" @click="streaming = null">Cancel</button>
          <button v-if="streaming.streamUrl" class="btn btn-ghost btn-sm" :disabled="busy" @click="saveStream(true)">Remove</button>
          <button class="btn btn-primary btn-sm" :aria-busy="busy" :disabled="busy || !streamInput.trim()" @click="saveStream()">Save</button>
        </div>
      </div>

      <div v-if="rescheduling" class="confirm alert">
        <p><strong>Reschedule {{ rescheduling.home }} v {{ rescheduling.away }}</strong></p>
        <div class="row">
          <input v-model="newStart" class="input" type="datetime-local" aria-label="New kick-off" />
          <button class="btn btn-ghost btn-sm" @click="rescheduling = null">Cancel</button>
          <button class="btn btn-primary btn-sm" :aria-busy="busy" :disabled="busy || !newStart" @click="saveReschedule">Save</button>
        </div>
      </div>

      <div class="table-wrap">
        <table class="table">
          <thead>
            <tr><th>Match</th><th>Competition</th><th>State</th><th class="r">Selections</th><th class="r">Open stake</th><th class="r">Actions</th></tr>
          </thead>
          <tbody>
            <tr v-for="m in list.items.value ?? []" :key="m.id">
              <td><RouterLink :to="`/m/${m.id}`"><strong>{{ m.home }} v {{ m.away }}</strong></RouterLink></td>
              <td class="muted">{{ m.sport }} · {{ m.competition }}</td>
              <td>
                <span v-if="m.voided" class="status-pill">Void</span>
                <span v-else-if="m.status === 'live'" class="live-tag"><span class="pulse" />{{ m.minute }}' · {{ m.homeScore }}-{{ m.awayScore }}</span>
                <span v-else-if="m.status === 'finished'" class="num">FT {{ m.homeScore }}-{{ m.awayScore }}</span>
                <span v-else class="muted">{{ kickoff(m.startTime) }}</span>
                <span v-if="m.suspended" class="status-pill suspended" style="margin-left: 6px">Paused</span>
              </td>
              <td class="r num">{{ m.selections }}</td>
              <td class="r num">{{ formatKES(m.openStake) }}</td>
              <td class="r">
                <template v-if="m.status !== 'finished'">
                  <button v-if="m.status === 'upcoming'" class="btn btn-ghost btn-sm" :disabled="busy" @click="startReschedule(m)">Reschedule</button>
                  <button class="btn btn-ghost btn-sm" :disabled="busy" :title="m.streamUrl ? 'Stream attached' : 'Attach a stream'" @click="startStream(m)">{{ m.streamUrl ? 'Stream ✓' : 'Stream' }}</button>
                  <button class="btn btn-ghost btn-sm" :disabled="busy" @click="toggleSuspend(m)">{{ m.suspended ? 'Resume' : 'Suspend' }}</button>
                  <button class="btn btn-ghost btn-sm danger" :disabled="busy" @click="voiding = m">Void</button>
                </template>
              </td>
            </tr>
          </tbody>
        </table>
        <EmptyState v-if="list.items.value && !list.items.value.length" compact icon="calendar" :title="`No ${status} fixtures`" />
      </div>
      <AdminPager :page="list.page.value" :pages="list.pages()" :total="list.total.value" @go="list.page.value = $event" />
    </section>
  </div>
</template>

<style scoped>
.toolbar {
  display: flex;
  justify-content: space-between;
  gap: 10px;
  flex-wrap: wrap;
  padding: 12px 14px;
  border-bottom: 1px solid var(--border);
}
.search {
  display: flex;
  gap: 8px;
  margin-left: auto;
}
.search .input,
.row .input {
  min-height: 36px;
}
.newfx {
  display: grid;
  grid-template-columns: 1.4fr 1fr 1fr 1fr;
  gap: 10px;
  padding: 14px;
  background: var(--surface-2);
  border-bottom: 1px solid var(--border);
}
.newfx .field {
  margin: 0;
}
.newfx .input {
  background: var(--surface);
}
.nf-actions {
  grid-column: 1 / -1;
  display: flex;
  justify-content: flex-end;
  gap: 8px;
}
.hint {
  grid-column: 1 / -1;
  margin: 0;
}
.confirm {
  margin: 12px 14px;
}
.row {
  display: flex;
  gap: 8px;
  flex-wrap: wrap;
}
.row .input {
  flex: 1;
  min-width: 200px;
}
.danger {
  color: var(--danger);
}
td .btn + .btn {
  margin-left: 6px;
}
@media (max-width: 900px) {
  .newfx {
    grid-template-columns: 1fr;
  }
}
</style>

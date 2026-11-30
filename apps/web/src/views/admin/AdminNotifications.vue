<script setup lang="ts">
import { computed, reactive, ref } from 'vue';
import AppIcon from '@/components/AppIcon.vue';
import EmptyState from '@/components/ui/EmptyState.vue';
import SkeletonBlock from '@/components/ui/SkeletonBlock.vue';
import { ApiError, get, post } from '@/api/client';
import { useAsync } from '@/composables/useAsync';
import { useUi } from '@/stores/ui';
import { dateTime } from '@/utils/format';

interface Broadcast { id: number; title: string; body: string; link: string | null; audience: string; sent: number; read: number; createdAt: number }

const ui = useUi();
const { data, loading, reload } = useAsync(() => get<{ broadcasts: Broadcast[] }>('/admin/broadcasts'));
const teams = ref<{ slug: string; name: string; competition: string }[]>([]);
const form = reactive({ title: '', body: '', link: '', audience: 'all' as 'all' | 'depositors' | 'bettors' | 'team_followers', teamSlug: '' });
const busy = ref(false);
const confirm = ref(false);
const teamIds = ref(new Map<string, number>());

async function loadTeams() {
  if (teams.value.length) return;
  teams.value = (await get<{ teams: typeof teams.value }>('/teams')).teams;
}

const AUDIENCES = [
  { value: 'all', label: 'All verified players' },
  { value: 'depositors', label: 'Players who have deposited' },
  { value: 'bettors', label: 'Players who have placed a bet' },
  { value: 'team_followers', label: 'Followers of a team' },
] as const;

const valid = computed(() => form.title.trim().length >= 3 && form.body.trim().length >= 3 && (form.audience !== 'team_followers' || !!form.teamSlug) && (!form.link || form.link.startsWith('/')));
const audienceLabel = (a: string) => (a.startsWith('team_followers') ? 'Team followers' : AUDIENCES.find((x) => x.value === a)?.label ?? a);

async function send() {
  busy.value = true;
  try {
    let teamId: number | null = null;
    if (form.audience === 'team_followers') {
      if (!teamIds.value.has(form.teamSlug)) {
        const t = await get<{ team: { id: number } }>(`/teams/${form.teamSlug}`);
        teamIds.value.set(form.teamSlug, t.team.id);
      }
      teamId = teamIds.value.get(form.teamSlug)!;
    }
    const r = await post<{ sent: number }>('/admin/broadcasts', {
      title: form.title.trim(), body: form.body.trim(), link: form.link.trim() || null, audience: form.audience, teamId,
    });
    ui.toast(`Sent to ${r.sent} player${r.sent === 1 ? '' : 's'}`, 'success');
    Object.assign(form, { title: '', body: '', link: '', audience: 'all', teamSlug: '' });
    confirm.value = false;
    reload();
  } catch (e) {
    ui.toast(e instanceof ApiError ? e.message : 'Failed to send', 'error');
  } finally {
    busy.value = false;
  }
}
</script>

<template>
  <div class="nt">
    <section class="card card-pad compose">
      <h2><AppIcon name="megaphone" :size="18" /> New notification</h2>
      <form @submit.prevent="confirm = true">
        <div class="grid">
          <div class="field"><label for="n-title">Title</label><input id="n-title" v-model="form.title" class="input" maxlength="80" required /></div>
          <div class="field">
            <label for="n-aud">Audience</label>
            <select id="n-aud" v-model="form.audience" class="input" @change="form.audience === 'team_followers' && loadTeams()">
              <option v-for="a in AUDIENCES" :key="a.value" :value="a.value">{{ a.label }}</option>
            </select>
          </div>
        </div>
        <div v-if="form.audience === 'team_followers'" class="field">
          <label for="n-team">Team</label>
          <select id="n-team" v-model="form.teamSlug" class="input">
            <option value="">Choose a team…</option>
            <option v-for="t in teams" :key="t.slug" :value="t.slug">{{ t.name }} · {{ t.competition }}</option>
          </select>
        </div>
        <div class="field"><label for="n-body">Message · {{ form.body.length }}/300</label><textarea id="n-body" v-model="form.body" class="input area" maxlength="300" rows="3" required /></div>
        <div class="field">
          <label for="n-link">Link (optional, internal path)</label>
          <input id="n-link" v-model="form.link" class="input" placeholder="/jackpots" :aria-invalid="!!form.link && !form.link.startsWith('/')" />
        </div>

        <div class="preview">
          <span class="muted small">Preview</span>
          <div class="pv"><span class="pv-ico"><AppIcon name="megaphone" :size="16" /></span><span><strong>{{ form.title || 'Title' }}</strong><span class="muted small">{{ form.body || 'Your message' }}</span></span></div>
        </div>

        <div v-if="confirm" class="alert alert-warn row">
          <span>Send to <strong>{{ AUDIENCES.find((a) => a.value === form.audience)?.label }}</strong>? This can't be undone.</span>
          <span class="btns">
            <button type="button" class="btn btn-ghost btn-sm" @click="confirm = false">Cancel</button>
            <button type="button" class="btn btn-primary btn-sm" :aria-busy="busy" :disabled="busy" @click="send">{{ busy ? 'Sending…' : 'Send now' }}</button>
          </span>
        </div>
        <button v-else class="btn btn-primary btn-sm" :disabled="!valid">Review &amp; send</button>
      </form>
    </section>

    <section class="card">
      <h2 class="sec">Sent notifications</h2>
      <SkeletonBlock v-if="loading" :rows="3" :height="40" :card="false" />
      <EmptyState v-else-if="!data?.broadcasts.length" compact icon="megaphone" title="Nothing sent yet" />
      <div v-else class="table-wrap">
        <table class="table">
          <thead><tr><th>Sent</th><th>Title</th><th>Audience</th><th class="r">Recipients</th><th class="r">Read</th></tr></thead>
          <tbody>
            <tr v-for="b in data.broadcasts" :key="b.id">
              <td class="muted">{{ dateTime(b.createdAt) }}</td>
              <td><strong>{{ b.title }}</strong><div class="muted small body">{{ b.body }}</div></td>
              <td>{{ audienceLabel(b.audience) }}</td>
              <td class="r num">{{ b.sent }}</td>
              <td class="r num">{{ b.sent ? Math.round((b.read / b.sent) * 100) : 0 }}%</td>
            </tr>
          </tbody>
        </table>
      </div>
    </section>
  </div>
</template>

<style scoped>
.nt {
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(0, 1.2fr);
  gap: 12px;
  align-items: start;
}
.compose h2 {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-bottom: 14px;
}
.grid {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 12px;
}
.area {
  min-height: 84px;
  padding: 10px 14px;
  resize: vertical;
}
.preview {
  margin-bottom: 14px;
}
.pv {
  display: flex;
  gap: 10px;
  margin-top: 6px;
  padding: 12px;
  border-radius: var(--r);
  background: var(--surface-2);
  border: 1px dashed var(--border);
}
.pv strong {
  display: block;
  font-size: var(--fs-sm);
}
.pv-ico {
  display: grid;
  place-items: center;
  width: 32px;
  height: 32px;
  flex: none;
  border-radius: 10px;
  background: color-mix(in srgb, var(--gold) 14%, transparent);
  color: var(--gold);
}
.row {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
}
.btns {
  display: flex;
  gap: 6px;
}
.sec {
  font-size: var(--fs-md);
  padding: 16px;
}
.body {
  max-width: 280px;
  white-space: normal;
}
@media (max-width: 1100px) {
  .nt {
    grid-template-columns: 1fr;
  }
}
</style>

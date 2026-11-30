<script setup lang="ts">
import { computed, reactive, ref } from 'vue';
import AppIcon from '@/components/AppIcon.vue';
import EmptyState from '@/components/ui/EmptyState.vue';
import SkeletonBlock from '@/components/ui/SkeletonBlock.vue';
import { ApiError, get, patch, post } from '@/api/client';
import { useAsync } from '@/composables/useAsync';
import { useUi } from '@/stores/ui';

interface Comp { id: number; slug: string; name: string; category: string; featured: boolean; active: boolean; teams: string[]; teamCount: number; upcoming: number; live: number }
interface Sport { id: number; slug: string; name: string; active: boolean; competitions: Comp[] }

const ui = useUi();
const { data, loading, error, reload } = useAsync(() => get<{ sports: Sport[] }>('/admin/catalog'));
const busy = ref(false);
const expanded = ref<number | null>(null);
const newTeam = ref('');
const editing = ref<number | null>(null);
const editName = ref('');
const showCreate = ref(false);
const form = reactive({ sport: 'soccer', category: '', name: '', featured: false, teams: '' });
const teamList = computed(() => form.teams.split('\n').map((t) => t.trim()).filter(Boolean));

async function act<T>(fn: () => Promise<T>, ok: string) {
  busy.value = true;
  try {
    await fn();
    ui.toast(ok, 'success');
    await reload();
    ui.loadSports();
  } catch (e) {
    ui.toast(e instanceof ApiError ? e.message : 'Action failed', 'error');
  } finally {
    busy.value = false;
  }
}

const toggleSport = (s: Sport) => act(() => patch(`/admin/sports/${s.id}`, { active: !s.active }), `${s.name} ${s.active ? 'hidden' : 'enabled'}`);
const toggleComp = (c: Comp, key: 'active' | 'featured') => act(() => patch(`/admin/competitions/${c.id}`, { [key]: !c[key] }), `${c.name} updated`);
const saveName = (c: Comp) =>
  act(() => patch(`/admin/competitions/${c.id}`, { name: editName.value.trim() }), 'Competition renamed').then(() => (editing.value = null));
const addTeam = (c: Comp) =>
  act(() => post(`/admin/competitions/${c.id}/teams`, { name: newTeam.value.trim() }), `${newTeam.value.trim()} added`).then(() => (newTeam.value = ''));

async function create() {
  await act(
    () => post('/admin/competitions', { sport: form.sport, category: form.category.trim(), name: form.name.trim(), featured: form.featured, teams: teamList.value }),
    `${form.name.trim()} created`,
  );
  Object.assign(form, { category: '', name: '', featured: false, teams: '' });
  showCreate.value = false;
}
</script>

<template>
  <div class="cat">
    <div class="bar">
      <p class="muted small">Enable or hide sports and leagues, feature leagues on the homepage, rename leagues and add teams. Hidden leagues stop receiving new fixtures.</p>
      <button class="btn btn-primary btn-sm" @click="showCreate = !showCreate"><AppIcon name="plus" :size="16" /> New league</button>
    </div>

    <Transition name="fade">
      <form v-if="showCreate" class="card card-pad create" @submit.prevent="create">
        <h2>Create league</h2>
        <div class="grid">
          <div class="field">
            <label for="c-sport">Sport</label>
            <select id="c-sport" v-model="form.sport" class="input">
              <option v-for="s in data?.sports ?? []" :key="s.slug" :value="s.slug">{{ s.name }}</option>
            </select>
          </div>
          <div class="field"><label for="c-cat">Region / category</label><input id="c-cat" v-model="form.category" class="input" placeholder="e.g. East Africa" required /></div>
          <div class="field"><label for="c-name">League name</label><input id="c-name" v-model="form.name" class="input" placeholder="e.g. Lakes Super League" required /></div>
        </div>
        <div class="field">
          <label for="c-teams">Teams (one per line, at least 4) · {{ teamList.length }} entered</label>
          <textarea id="c-teams" v-model="form.teams" class="input area" rows="5" placeholder="Team one&#10;Team two&#10;Team three&#10;Team four" />
        </div>
        <label class="check"><input v-model="form.featured" type="checkbox" /> Feature on homepage</label>
        <div class="row">
          <button type="button" class="btn btn-ghost btn-sm" @click="showCreate = false">Cancel</button>
          <button class="btn btn-primary btn-sm" :aria-busy="busy" :disabled="busy || teamList.length < 4 || !form.name.trim() || !form.category.trim()">Create league</button>
        </div>
      </form>
    </Transition>

    <SkeletonBlock v-if="loading" :rows="5" :height="48" />
    <div v-else-if="error" class="card"><EmptyState icon="layers" title="Couldn't load catalogue" :text="error" /></div>
    <section v-for="s in data?.sports ?? []" v-else :key="s.id" class="card sport" :class="{ off: !s.active }">
      <header class="sh">
        <span class="ico"><AppIcon :name="s.slug" :size="18" /></span>
        <h2>{{ s.name }}</h2>
        <span class="muted small">{{ s.competitions.length }} leagues</span>
        <label class="switch" :title="s.active ? 'Hide sport' : 'Enable sport'">
          <input type="checkbox" :checked="s.active" :disabled="busy" :aria-label="`${s.name} enabled`" @change="toggleSport(s)" />
          <span />
        </label>
      </header>
      <div class="table-wrap">
        <table class="table">
          <thead><tr><th>League</th><th>Region</th><th class="r">Teams</th><th class="r">Live / upcoming</th><th>Featured</th><th>Active</th><th /></tr></thead>
          <tbody>
            <template v-for="c in s.competitions" :key="c.id">
              <tr :class="{ off: !c.active }">
                <td>
                  <form v-if="editing === c.id" class="inline" @submit.prevent="saveName(c)">
                    <input v-model="editName" class="input sm" aria-label="League name" />
                    <button class="btn btn-primary btn-sm" :aria-busy="busy" :disabled="busy || editName.trim().length < 2">Save</button>
                    <button type="button" class="btn btn-ghost btn-sm" @click="editing = null">Cancel</button>
                  </form>
                  <span v-else class="nm">
                    <RouterLink :to="`/centre/league/${c.slug}`"><strong>{{ c.name }}</strong></RouterLink>
                    <button class="icon" :aria-label="`Rename ${c.name}`" @click="editing = c.id; editName = c.name"><AppIcon name="edit" :size="14" /></button>
                  </span>
                </td>
                <td class="muted">{{ c.category }}</td>
                <td class="r num">{{ c.teamCount }}</td>
                <td class="r num">{{ c.live }} / {{ c.upcoming }}</td>
                <td><label class="switch"><input type="checkbox" :checked="c.featured" :disabled="busy" :aria-label="`${c.name} featured`" @change="toggleComp(c, 'featured')" /><span /></label></td>
                <td><label class="switch"><input type="checkbox" :checked="c.active" :disabled="busy" :aria-label="`${c.name} active`" @change="toggleComp(c, 'active')" /><span /></label></td>
                <td class="r"><button class="btn btn-ghost btn-sm" :aria-expanded="expanded === c.id" @click="expanded = expanded === c.id ? null : c.id">Teams</button></td>
              </tr>
              <tr v-if="expanded === c.id" class="teams-row">
                <td colspan="7">
                  <div class="team-chips"><span v-for="t in c.teams" :key="t" class="chip">{{ t }}</span></div>
                  <form class="inline" @submit.prevent="addTeam(c)">
                    <input v-model="newTeam" class="input sm" placeholder="New team name" :aria-label="`Add team to ${c.name}`" />
                    <button class="btn btn-sm" :disabled="busy || newTeam.trim().length < 2"><AppIcon name="plus" :size="14" /> Add team</button>
                  </form>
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
.cat {
  display: flex;
  flex-direction: column;
  gap: 12px;
}
.bar {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 12px;
}
.bar p {
  margin: 0;
  max-width: 640px;
}
.create h2 {
  margin-bottom: 12px;
}
.grid {
  display: grid;
  grid-template-columns: 160px 1fr 1fr;
  gap: 12px;
}
.area {
  min-height: 120px;
  padding: 10px 14px;
  resize: vertical;
}
.row {
  display: flex;
  justify-content: flex-end;
  gap: 8px;
}
.sport {
  overflow: hidden;
}
.sport.off {
  opacity: 0.6;
}
.sh {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 14px;
  border-bottom: 1px solid var(--border);
}
.sh h2 {
  font-size: var(--fs-md);
}
.sh .switch {
  margin-left: auto;
}
.ico {
  display: grid;
  place-items: center;
  width: 32px;
  height: 32px;
  border-radius: 10px;
  background: var(--coral-soft);
  color: var(--coral);
}
tr.off td {
  opacity: 0.55;
}
.nm {
  display: inline-flex;
  align-items: center;
  gap: 6px;
}
.nm a:hover {
  color: var(--coral);
}
.icon {
  border: 0;
  background: none;
  color: var(--faint);
  display: grid;
  place-items: center;
}
.icon:hover {
  color: var(--coral);
}
.inline {
  display: flex;
  gap: 6px;
  align-items: center;
}
.input.sm {
  min-height: 34px;
  width: auto;
  min-width: 200px;
}
.teams-row td {
  background: var(--surface-2);
  white-space: normal;
}
.team-chips {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  margin-bottom: 10px;
}
@media (max-width: 800px) {
  .grid {
    grid-template-columns: 1fr;
  }
}
</style>

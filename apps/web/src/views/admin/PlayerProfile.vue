<script setup lang="ts">
// Staff view of one player: tags, notes, accounts on the same IP, and a timeline.
import { computed, onMounted, ref, watch } from 'vue';
import AppIcon from '@/components/AppIcon.vue';
import { ApiError, get, post, put } from '@/api/client';
import { dateTime, formatKES, timeAgo } from '@/utils/format';
import { useAuth } from '@/stores/auth';
import { useUi } from '@/stores/ui';

const props = defineProps<{ userId: number }>();
interface Profile {
  tags: string[];
  notes: { id: number; body: string; admin: string; createdAt: number }[];
  linked: { userId: number; phone: string; suspended: boolean; sharedIps: number; lastSeen: number }[];
  timeline: { at: number; kind: 'money' | 'payment' | 'login' | 'note' | 'support' | 'staff'; text: string; amount?: number }[];
  knownTags: { tag: string; count: number }[];
}
const auth = useAuth();
const ui = useUi();
const p = ref<Profile | null>(null);
const note = ref('');
const newTag = ref('');
const busy = ref(false);
const filter = ref<'all' | Profile['timeline'][number]['kind']>('all');
const canTag = computed(() => !!auth.user?.permissions?.includes('players.manage'));
const ICON: Record<string, string> = { money: 'wallet', payment: 'phone', login: 'lock', note: 'edit', support: 'chat', staff: 'shield' };

async function load() {
  try {
    p.value = await get<Profile>(`/admin/users/${props.userId}/profile`);
  } catch {
    p.value = null;
  }
}
async function addNote() {
  busy.value = true;
  try {
    await post(`/admin/users/${props.userId}/notes`, { body: note.value.trim() });
    note.value = '';
    await load();
  } catch (e) {
    ui.toast(e instanceof ApiError ? e.message : 'Could not save the note', 'error');
  } finally {
    busy.value = false;
  }
}
async function saveTags(tags: string[]) {
  try {
    const r = await put<{ tags: string[] }>(`/admin/users/${props.userId}/tags`, { tags });
    if (p.value) p.value.tags = r.tags;
  } catch (e) {
    ui.toast(e instanceof ApiError ? e.message : 'Could not save tags', 'error');
  }
}
function addTag(t = newTag.value) {
  if (!p.value || !t.trim()) return;
  void saveTags([...p.value.tags, t]);
  newTag.value = '';
}
const shown = computed(() => (p.value ? (filter.value === 'all' ? p.value.timeline : p.value.timeline.filter((i) => i.kind === filter.value)) : []));
const suggestions = computed(() => (p.value ? p.value.knownTags.filter((k) => !p.value!.tags.includes(k.tag)).slice(0, 6) : []));
watch(() => props.userId, load);
onMounted(load);
</script>

<template>
  <div v-if="p" class="grid2">
    <section class="card card-pad col">
      <div>
        <h2>Tags</h2>
        <div class="tags">
          <span v-for="t in p.tags" :key="t" class="tag">
            {{ t }}
            <button v-if="canTag" class="x" :aria-label="`Remove tag ${t}`" @click="saveTags(p.tags.filter((x) => x !== t))"><AppIcon name="close" :size="12" /></button>
          </span>
          <span v-if="!p.tags.length" class="muted small">No tags.</span>
        </div>
        <form v-if="canTag" class="row" @submit.prevent="addTag()">
          <input v-model="newTag" class="input" maxlength="24" placeholder="e.g. vip, watch, bonus-abuse" aria-label="New tag" />
          <button class="btn btn-sm" :disabled="!newTag.trim()">Add tag</button>
        </form>
        <div v-if="canTag && suggestions.length" class="sugg small">
          <span class="muted">Used before:</span>
          <button v-for="s in suggestions" :key="s.tag" class="chip-btn" @click="addTag(s.tag)">{{ s.tag }}</button>
        </div>
      </div>

      <div>
        <h2>Notes</h2>
        <form class="row" @submit.prevent="addNote">
          <input v-model="note" class="input" maxlength="1000" placeholder="e.g. Called about a late deposit, sorted" aria-label="New note" />
          <button class="btn btn-sm" :disabled="busy || !note.trim()">Save note</button>
        </form>
        <ul class="notes">
          <li v-for="n in p.notes" :key="n.id"><p>{{ n.body }}</p><span class="muted small">{{ n.admin }} · {{ dateTime(n.createdAt) }}</span></li>
        </ul>
      </div>

      <div>
        <h2>Same IP address <span class="muted small">(last 90 days)</span></h2>
        <p v-if="!p.linked.length" class="muted small">No other accounts seen on this player's IP addresses.</p>
        <ul v-else class="linked">
          <li v-for="l in p.linked" :key="l.userId">
            <RouterLink :to="`/admin/users/${l.userId}`" class="section-link num">{{ l.phone }}</RouterLink>
            <span class="small muted">{{ l.sharedIps }} shared IP{{ l.sharedIps === 1 ? '' : 's' }} · seen {{ timeAgo(l.lastSeen) }}</span>
            <span v-if="l.suspended" class="status-pill failed">Suspended</span>
          </li>
        </ul>
      </div>
    </section>

    <section class="card card-pad">
      <div class="th-row">
        <h2>Timeline</h2>
        <select v-model="filter" class="input sel" aria-label="Show">
          <option value="all">Everything</option>
          <option value="money">Money</option>
          <option value="payment">Payments not completed</option>
          <option value="login">Logins</option>
          <option value="staff">Staff actions</option>
          <option value="note">Notes</option>
          <option value="support">Support</option>
        </select>
      </div>
      <ol class="tl">
        <li v-for="(i, n) in shown" :key="n" :class="i.kind">
          <AppIcon :name="ICON[i.kind]" :size="14" />
          <span class="txt">{{ i.text }}</span>
          <strong v-if="i.amount != null" class="num" :class="i.amount < 0 ? 'down' : 'up'">{{ i.amount > 0 ? '+' : '' }}{{ formatKES(i.amount) }}</strong>
          <span class="muted small when">{{ dateTime(i.at) }}</span>
        </li>
      </ol>
      <p v-if="!shown.length" class="muted small">Nothing yet.</p>
    </section>
  </div>
</template>

<style scoped>
.grid2 {
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(0, 1.3fr);
  gap: 14px;
}
.col {
  display: flex;
  flex-direction: column;
  gap: 18px;
}
h2 {
  margin: 0 0 8px;
  font-size: var(--fs-lg);
}
.row {
  display: flex;
  gap: 8px;
  margin-top: 8px;
}
.tags {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}
.tag {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 3px 10px;
  border-radius: 999px;
  background: var(--violet-soft);
  color: var(--violet);
  font-weight: 700;
  font-size: var(--fs-sm);
}
.x {
  display: inline-flex;
  background: none;
  border: 0;
  color: inherit;
  cursor: pointer;
  padding: 0;
}
.sugg {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  align-items: center;
  margin-top: 6px;
}
.chip-btn {
  border: 1px solid var(--border);
  background: var(--surface);
  border-radius: 999px;
  padding: 2px 9px;
  cursor: pointer;
  color: var(--text);
}
.notes,
.linked,
.tl {
  list-style: none;
  margin: 8px 0 0;
  padding: 0;
  display: grid;
  gap: 8px;
}
.notes li {
  padding: 8px 10px;
  border-radius: 8px;
  background: var(--surface-2, var(--surface));
  border: 1px solid var(--border);
}
.notes p {
  margin: 0 0 2px;
}
.linked li {
  display: flex;
  gap: 8px;
  align-items: center;
  flex-wrap: wrap;
}
.th-row {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 8px;
}
.sel {
  width: auto;
  padding: 6px 8px;
}
.tl {
  max-height: 560px;
  overflow-y: auto;
}
.tl li {
  display: grid;
  grid-template-columns: auto 1fr auto;
  gap: 4px 8px;
  align-items: center;
  font-size: var(--fs-sm);
  padding-bottom: 8px;
  border-bottom: 1px solid var(--border);
}
.tl .when {
  grid-column: 2 / -1;
}
.tl li.staff,
.tl li.note {
  color: var(--violet);
}
@media (max-width: 900px) {
  .grid2 {
    grid-template-columns: 1fr;
  }
}
</style>

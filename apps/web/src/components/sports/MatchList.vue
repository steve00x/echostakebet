<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import MatchRow from './MatchRow.vue';
import AppIcon from '../AppIcon.vue';
import { get } from '@/api/client';
import type { MatchDTO } from '@/api/types';
import { useLive } from '@/stores/live';

const props = withDefaults(
  defineProps<{ sport?: string; competition?: string; tab: string; limit?: number; grouped?: boolean; emptyText?: string; sort?: 'time' | 'popular'; emptyLink?: { to: string; label: string }; emptyAction?: string }>(),
  { limit: 25, grouped: true, emptyText: 'No matches available right now.' },
);

const emit = defineEmits<{ emptyAction: [] }>();
const live = useLive();
const matches = ref<MatchDTO[]>([]);
const total = ref(0);
const page = ref(1);
const loading = ref(true);
const error = ref<string | null>(null);

const query = (p: number, limit = props.limit) => {
  const q = new URLSearchParams({ tab: props.tab, page: String(p), limit: String(limit) });
  if (props.sport) q.set('sport', props.sport);
  if (props.competition) q.set('competition', props.competition);
  if (props.sort) q.set('sort', props.sort);
  return `/matches?${q}`;
};

async function load(reset = true) {
  if (reset) {
    page.value = 1;
    loading.value = true;
  }
  error.value = null;
  try {
    const r = await get<{ matches: MatchDTO[]; total: number }>(query(page.value));
    matches.value = reset ? r.matches : [...matches.value, ...r.matches];
    total.value = r.total;
  } catch (e) {
    error.value = e instanceof Error ? e.message : 'Could not load matches';
  } finally {
    loading.value = false;
  }
}

async function more() {
  page.value++;
  await load(false);
}

/** Quietly refreshes the pages already shown so started / finished matches move along. */
async function refresh() {
  try {
    const r = await get<{ matches: MatchDTO[]; total: number }>(query(1, Math.min(100, props.limit * page.value)));
    matches.value = r.matches;
    total.value = r.total;
  } catch {
    /* keep current list */
  }
}

const visible = computed(() =>
  matches.value.filter((m) => {
    const status = live.matches.get(m.id)?.status ?? m.status;
    if (props.tab === 'results') return true;
    if (props.tab === 'live') return status === 'live';
    return status !== 'finished';
  }),
);

/** Groups by competition, keeping the order in which competitions first appear. */
const groups = computed(() => {
  if (!props.grouped) return [{ key: 'all', sport: '', slug: '', title: '', category: '', matches: visible.value }];
  const map = new Map<string, { key: string; sport: string; slug: string; title: string; category: string; matches: MatchDTO[] }>();
  for (const m of visible.value) {
    const key = `${m.sport}/${m.competition.slug}`;
    if (!map.has(key)) map.set(key, { key, sport: m.sport, slug: m.competition.slug, title: m.competition.name, category: m.competition.category, matches: [] });
    map.get(key)!.matches.push(m);
  }
  return [...map.values()];
});

let timer: ReturnType<typeof setInterval>;
onMounted(() => {
  load();
  timer = setInterval(refresh, props.tab === 'live' ? 15_000 : 45_000);
});
onBeforeUnmount(() => clearInterval(timer));
watch(() => [props.sport, props.competition, props.tab, props.sort], () => load());
</script>

<template>
  <div class="list">
    <div v-if="loading" class="card sk" aria-busy="true" :aria-label="$t('Loading matches')">
      <div v-for="i in Math.min(5, limit)" :key="i" class="sk-row">
        <div class="sk-teams"><span class="skeleton" /><span class="skeleton short" /></div>
        <div class="sk-odds"><span v-for="j in 3" :key="j" class="skeleton" /></div>
      </div>
    </div>
    <div v-else-if="error" class="card empty">
      <p>{{ error }}</p>
      <button class="btn btn-sm" @click="load()">{{ $t('Try again') }}</button>
    </div>
    <div v-else-if="!visible.length" class="card empty">
      <AppIcon :name="sport ?? 'calendar'" :size="28" class="empty-ico" />
      <p>{{ $t(emptyText) }}</p>
      <button v-if="emptyAction" class="btn btn-ghost btn-sm" @click="emit('emptyAction')">{{ $t(emptyAction) }}</button>
      <RouterLink v-else :to="emptyLink?.to ?? '/sports'" class="btn btn-ghost btn-sm">{{ $t(emptyLink?.label ?? 'Browse all sports') }}</RouterLink>
    </div>
    <template v-else>
      <section v-for="g in groups" :key="g.key" class="card group">
        <header v-if="grouped" class="ghead">
          <RouterLink :to="`/s/${g.sport}/${g.slug}`" class="gtitle">
            <span class="gico"><AppIcon :name="g.sport" :size="16" /></span>
            <span>
              <span class="gcat">{{ g.category }}</span>
              <strong>{{ $t(g.title) }}</strong>
            </span>
          </RouterLink>
          <span class="gcount num">{{ g.matches.length }}</span>
        </header>
        <MatchRow v-for="m in g.matches" :key="m.id" :match="m" :show-league="!grouped" />
      </section>
      <div v-if="matches.length < total" class="center">
        <button class="btn btn-ghost btn-sm" @click="more">Show more ({{ total - matches.length }})</button>
      </div>
    </template>
  </div>
</template>

<style scoped>
.list {
  display: flex;
  flex-direction: column;
  gap: 12px;
}
.group {
  overflow: hidden;
}
.ghead {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 12px 14px;
}
.gtitle {
  display: flex;
  align-items: center;
  gap: 10px;
}
.gtitle:hover strong {
  color: var(--coral);
}
.gico {
  display: grid;
  place-items: center;
  width: 30px;
  height: 30px;
  border-radius: 10px;
  background: var(--coral-soft);
  color: var(--coral);
}
.gcat {
  display: block;
  font-size: var(--fs-xs);
  color: var(--muted);
  font-weight: 700;
}
.gtitle strong {
  font-family: var(--display);
  font-size: 15px;
  transition: color 0.2s;
}
.gcount {
  font-size: var(--fs-sm);
  color: var(--faint);
}
.group :deep(.row:first-of-type) {
  border-top: 1px solid var(--border);
}
.center {
  text-align: center;
}
.empty {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 8px;
}
.empty p {
  margin: 0;
}
.empty-ico {
  color: var(--faint);
}
.sk-row {
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(0, 1.2fr);
  gap: 16px;
  align-items: center;
  padding: 12px 14px;
  border-bottom: 1px solid var(--border);
}
.sk-row:last-child {
  border-bottom: 0;
}
.sk-teams {
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.sk-teams .skeleton {
  height: 12px;
  width: 70%;
}
.sk-teams .short {
  width: 50%;
}
.sk-odds {
  display: grid;
  grid-template-columns: repeat(3, 1fr);
  gap: 6px;
}
.sk-odds .skeleton {
  height: 44px;
}
</style>

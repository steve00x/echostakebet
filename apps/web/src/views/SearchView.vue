<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import MatchRow from '@/components/sports/MatchRow.vue';
import TeamCrest from '@/components/sports/TeamCrest.vue';
import AppIcon from '@/components/AppIcon.vue';
import EmptyState from '@/components/ui/EmptyState.vue';
import SkeletonBlock from '@/components/ui/SkeletonBlock.vue';
import RecentlyViewed from '@/components/ui/RecentlyViewed.vue';
import { get } from '@/api/client';
import type { MatchDTO } from '@/api/types';

interface SearchResult {
  matches: MatchDTO[];
  teams: { slug: string; name: string; sport: string; sportName: string; competition: string }[];
  competitions: { slug: string; name: string; sport: string; category: string }[];
  players: { id: number; name: string; position: string; number: number; team: string; teamSlug: string }[];
}

const route = useRoute();
const router = useRouter();
const q = ref((route.query.q as string) ?? '');
const results = ref<SearchResult | null>(null);
const loading = ref(false);
const input = ref<HTMLInputElement | null>(null);
let debounce: ReturnType<typeof setTimeout> | undefined;
let seq = 0;

async function search(term: string) {
  if (term.trim().length < 2) {
    results.value = null;
    return;
  }
  const id = ++seq;
  loading.value = true;
  try {
    const r = await get<SearchResult>(`/search?q=${encodeURIComponent(term.trim())}`);
    if (id === seq) results.value = r;
  } catch {
    if (id === seq) results.value = { matches: [], teams: [], competitions: [], players: [] };
  } finally {
    if (id === seq) loading.value = false;
  }
}

watch(q, (term) => {
  clearTimeout(debounce);
  debounce = setTimeout(() => {
    router.replace({ query: term ? { q: term } : {} });
    search(term);
  }, 220);
});

onMounted(() => {
  input.value?.focus();
  if (q.value) search(q.value);
});

const empty = computed(() => results.value && !results.value.matches.length && !results.value.teams.length && !results.value.competitions.length && !results.value.players.length);
const suggestions = ['Rangers', 'Kilima', 'Premier', 'Hawks', 'Wolves'];
</script>

<template>
  <div class="page">
    <div class="search card">
      <AppIcon name="search" />
      <input ref="input" v-model="q" class="field-input" type="search" placeholder="Search teams, leagues, players or matches" aria-label="Search" maxlength="60" />
      <button v-if="q" class="clear" aria-label="Clear search" @click="q = ''"><AppIcon name="close" :size="16" /></button>
    </div>

    <SkeletonBlock v-if="loading && !results" :rows="4" :height="48" />
    <div v-else-if="empty" class="card"><EmptyState icon="search" :title="`No results for “${q}”`" text="Check the spelling or try a shorter search." /></div>
    <template v-else-if="results">
      <div class="grid">
        <section v-if="results.teams.length" class="card">
          <h2 class="sec">Teams</h2>
          <RouterLink v-for="t in results.teams" :key="t.slug" :to="`/centre/team/${t.slug}`" class="hit">
            <TeamCrest :name="t.name" :size="30" />
            <span><strong>{{ t.name }}</strong><span class="muted small">{{ t.sportName }} · {{ t.competition }}</span></span>
          </RouterLink>
        </section>
        <section v-if="results.competitions.length" class="card">
          <h2 class="sec">Leagues</h2>
          <RouterLink v-for="c in results.competitions" :key="c.slug" :to="`/centre/league/${c.slug}`" class="hit">
            <span class="ico"><AppIcon :name="c.sport" :size="16" /></span>
            <span><strong>{{ c.name }}</strong><span class="muted small">{{ c.category }}</span></span>
          </RouterLink>
        </section>
        <section v-if="results.players.length" class="card">
          <h2 class="sec">Players</h2>
          <RouterLink v-for="p in results.players" :key="p.id" :to="`/centre/player/${p.id}`" class="hit">
            <span class="shirt num">{{ p.number }}</span>
            <span><strong>{{ p.name }}</strong><span class="muted small">{{ p.position }} · {{ p.team }}</span></span>
          </RouterLink>
        </section>
      </div>
      <section v-if="results.matches.length" class="card list">
        <h2 class="sec">Matches</h2>
        <MatchRow v-for="m in results.matches" :key="m.id" :match="m" show-league />
      </section>
    </template>
    <template v-else>
      <div class="suggest">
        <span class="muted small">Try:</span>
        <button v-for="s in suggestions" :key="s" class="chip" @click="q = s">{{ s }}</button>
      </div>
      <RecentlyViewed />
    </template>
  </div>
</template>

<style scoped>
.search {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 0 16px;
  color: var(--muted);
}
.field-input {
  flex: 1;
  min-height: 54px;
  border: 0;
  background: none;
  font-size: var(--fs-lg);
  color: var(--text);
}
.field-input:focus {
  outline: none;
}
.clear {
  border: 0;
  background: var(--surface-2);
  border-radius: 50%;
  width: 30px;
  height: 30px;
  display: grid;
  place-items: center;
}
.grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(260px, 1fr));
  gap: 12px;
}
.sec {
  font-size: var(--fs-md);
  padding: 14px 14px 8px;
}
.hit {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 10px 14px;
  border-top: 1px solid var(--border);
}
.hit:hover {
  background: var(--surface-2);
}
.hit strong {
  display: block;
  font-size: var(--fs-sm);
}
.ico,
.shirt {
  display: grid;
  place-items: center;
  width: 30px;
  height: 30px;
  border-radius: 10px;
  background: var(--coral-soft);
  color: var(--coral);
  font-weight: 700;
  font-size: 12px;
}
.shirt {
  background: var(--violet-soft);
  color: var(--violet);
}
.list {
  overflow: hidden;
}
.suggest {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}
</style>

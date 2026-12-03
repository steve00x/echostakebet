<script setup lang="ts">
import { computed, ref } from 'vue';
import { useRoute } from 'vue-router';
import MatchList from '@/components/sports/MatchList.vue';
import SportChips from '@/components/sports/SportChips.vue';
import AppIcon from '@/components/AppIcon.vue';
import { useUi } from '@/stores/ui';

const route = useRoute();
const ui = useUi();
const sport = computed(() => route.params.sport as string);
const competition = computed(() => route.params.competition as string | undefined);
const node = computed(() => ui.sports.find((s) => s.slug === sport.value));
const comp = computed(() => {
  for (const cat of node.value?.categories ?? []) {
    const c = cat.competitions.find((x) => x.slug === competition.value);
    if (c) return { ...c, category: cat.name };
  }
  return null;
});
const tab = ref('upcoming');
const tabs = [
  { key: 'upcoming', label: 'Upcoming' },
  { key: 'live', label: 'Live' },
  { key: 'today', label: 'Today' },
  { key: 'results', label: 'Results' },
];
const known = computed(() => !ui.sports.length || !!node.value);
const allComps = computed(() => node.value?.categories.flatMap((c) => c.competitions) ?? []);
</script>

<template>
  <div class="page">
    <SportChips :active="sport" show-all />

    <header class="hero card">
      <span class="ico"><AppIcon :name="sport" :size="28" /></span>
      <div>
        <span class="eyebrow">
          <RouterLink to="/sports">{{ $t('Sports') }}</RouterLink>
          <template v-if="competition"> / <RouterLink :to="`/s/${sport}`">{{ node?.name ?? sport }}</RouterLink></template>
        </span>
        <h1>{{ competition ? comp?.name ?? competition : node?.name ?? sport }}</h1>
        <p v-if="node" class="muted small">
          <template v-if="comp">{{ comp.category }} · {{ comp.count }} open matches</template>
          <template v-else>{{ node.liveCount }} live · {{ node.upcomingCount }} upcoming · {{ allComps.length }} competitions</template>
        </p>
      </div>
    </header>

    <div v-if="!known" class="card empty">{{ $t('Unknown sport.') }} <RouterLink to="/sports" class="section-link">{{ $t('Browse sports') }}</RouterLink></div>
    <template v-else>
      <nav v-if="allComps.length > 1" class="leagues" :aria-label="$t('Competitions')">
        <RouterLink :to="`/s/${sport}`" class="chip" :class="{ active: !competition }">{{ $t('All leagues') }}</RouterLink>
        <RouterLink v-for="c in allComps" :key="c.slug" :to="`/s/${sport}/${c.slug}`" class="chip" :class="{ active: c.slug === competition }">
          {{ c.name }}
        </RouterLink>
      </nav>
      <div class="seg" role="tablist" :aria-label="$t('Match filter')">
        <button v-for="t in tabs" :key="t.key" role="tab" class="seg-btn" :class="{ active: tab === t.key }" :aria-selected="tab === t.key" @click="tab = t.key">
          <span v-if="t.key === 'live'" class="pulse" />{{ $t(t.label) }}
        </button>
      </div>
      <MatchList
        :sport="sport"
        :competition="competition"
        :tab="tab"
        :grouped="!competition"
        :empty-text="tab === 'live' ? 'Nothing live here right now.' : tab === 'today' ? 'No more matches here today.' : tab === 'results' ? 'No finished matches yet.' : 'No upcoming matches here yet.'"
        :empty-action="tab === 'upcoming' ? undefined : 'See upcoming matches'"
        @empty-action="tab = 'upcoming'"
      />
    </template>
  </div>
</template>

<style scoped>
.hero {
  display: flex;
  align-items: center;
  gap: 16px;
  padding: 20px;
  background:
    radial-gradient(70% 140% at 100% 0%, var(--coral-soft), transparent 60%),
    var(--surface);
}
.hero h1 {
  font-size: var(--fs-2xl);
  margin: 2px 0 4px;
}
.hero p {
  margin: 0;
}
.ico {
  display: grid;
  place-items: center;
  width: 58px;
  height: 58px;
  border-radius: 18px;
  color: #fff;
  background: linear-gradient(140deg, #ff7a45, #ff3d6e);
  flex: none;
}
.eyebrow a:hover {
  text-decoration: underline;
}
.leagues {
  display: flex;
  gap: 8px;
  overflow-x: auto;
  scrollbar-width: none;
}
.seg {
  align-self: flex-start;
}
</style>

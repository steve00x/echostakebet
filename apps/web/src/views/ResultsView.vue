<script setup lang="ts">
import { ref } from 'vue';
import MatchList from '@/components/sports/MatchList.vue';
import { useUi } from '@/stores/ui';

const ui = useUi();
const sport = ref<string | undefined>(undefined);
</script>

<template>
  <div class="page">
    <div class="page-title">
      <div>
        <span class="eyebrow">{{ $t('Final scores') }}</span>
        <h1>{{ $t('Results') }}</h1>
      </div>
    </div>
    <div class="seg" role="tablist" :aria-label="$t('Sport filter')">
      <button class="seg-btn" role="tab" :class="{ active: !sport }" :aria-selected="!sport" @click="sport = undefined">{{ $t('All') }}</button>
      <button v-for="s in ui.sports" :key="s.slug" role="tab" class="seg-btn" :class="{ active: sport === s.slug }" :aria-selected="sport === s.slug" @click="sport = s.slug">
        {{ s.name }}
      </button>
    </div>
    <MatchList :sport="sport" tab="results" :limit="30" empty-text="No finished matches yet." />
  </div>
</template>

<style scoped>
.seg {
  align-self: flex-start;
}
</style>

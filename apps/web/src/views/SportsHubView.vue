<script setup lang="ts">
import SportTiles from '@/components/home/SportTiles.vue';
import AppIcon from '@/components/AppIcon.vue';
import { useUi } from '@/stores/ui';

const ui = useUi();
</script>

<template>
  <div class="page">
    <div class="page-title">
      <div>
        <span class="eyebrow">{{ $t('Browse') }}</span>
        <h1>{{ $t('Sports') }}</h1>
      </div>
      <RouterLink to="/results" class="section-link">{{ $t('Results →') }}</RouterLink>
    </div>
    <SportTiles large />

    <section v-for="s in ui.sports" :key="s.slug" class="card league-block">
      <header class="lb-head">
        <span class="lb-ico"><AppIcon :name="s.slug" :size="18" /></span>
        <h2>{{ $t(s.name) }}</h2>
        <RouterLink :to="`/s/${s.slug}`" class="section-link">All {{ s.name.toLowerCase() }} →</RouterLink>
      </header>
      <div class="cats">
        <div v-for="cat in s.categories" :key="cat.name" class="cat">
          <span class="cat-name">{{ cat.name }}</span>
          <RouterLink v-for="c in cat.competitions" :key="c.slug" :to="`/s/${s.slug}/${c.slug}`" class="comp">
            <span>{{ c.name }}</span>
            <span class="num cnt">{{ c.count }}</span>
          </RouterLink>
        </div>
      </div>
    </section>
  </div>
</template>

<style scoped>
.league-block {
  padding: 16px;
}
.lb-head {
  display: flex;
  align-items: center;
  gap: 10px;
  margin-bottom: 12px;
}
.lb-head .section-link {
  margin-left: auto;
}
.lb-ico {
  display: grid;
  place-items: center;
  width: 32px;
  height: 32px;
  border-radius: 10px;
  background: var(--coral-soft);
  color: var(--coral);
}
.cats {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(240px, 1fr));
  gap: 12px;
}
.cat-name {
  display: block;
  font-size: var(--fs-xs);
  font-weight: 800;
  letter-spacing: 0.08em;
  text-transform: uppercase;
  color: var(--faint);
  margin-bottom: 6px;
}
.comp {
  display: flex;
  justify-content: space-between;
  gap: 10px;
  padding: 10px 12px;
  border-radius: var(--r);
  background: var(--surface-2);
  font-weight: 700;
  font-size: var(--fs-sm);
  margin-bottom: 6px;
  transition: background 0.2s, color 0.2s;
}
.comp:hover {
  background: var(--coral-soft);
  color: var(--coral);
}
.cnt {
  color: var(--muted);
}
</style>

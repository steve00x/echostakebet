<script setup lang="ts">
import { onMounted, ref } from 'vue';
import { get } from '@/api/client';
import type { Promotion } from '@/api/types';

const promos = ref<Promotion[] | null>(null);
onMounted(async () => {
  promos.value = (await get<{ promotions: Promotion[] }>('/promotions')).promotions;
});
</script>

<template>
  <div class="page">
    <div class="page-title"><h1>{{ $t('Promotions') }}</h1></div>
    <div v-if="!promos" class="grid"><div v-for="i in 4" :key="i" class="skeleton" style="height: 180px" /></div>
    <div v-else class="grid">
      <RouterLink v-for="p in promos" :key="p.slug" :to="`/promotions/${p.slug}`" class="promo card" :style="{ '--h': p.hue }">
        <div class="art" :class="{ pic: p.image }" :style="p.image ? { backgroundImage: `url(${p.image})` } : undefined" />
        <div class="body">
          <h2>{{ $t(p.title) }}</h2>
          <p class="muted small">{{ p.summary }}</p>
          <span class="more">{{ $t('Learn more →') }}</span>
        </div>
      </RouterLink>
    </div>
  </div>
</template>

<style scoped>
.grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(260px, 1fr));
  gap: 12px;
}
.promo {
  overflow: hidden;
  transition: transform 0.2s var(--ease), border-color 0.2s;
}
.promo:hover {
  transform: translateY(-2px);
  border-color: var(--coral);
}
.art {
  height: 96px;
  background:
    radial-gradient(circle at 80% 40%, hsl(calc(var(--h) * 1deg) 90% 62% / 0.8), transparent 45%),
    linear-gradient(120deg, hsl(calc(var(--h) * 1deg) 55% 18%), hsl(calc((var(--h) + 40) * 1deg) 60% 30%));
}
.art.pic {
  height: 130px;
  background-size: cover;
  background-position: center 40%;
}
.body {
  padding: 14px;
}
.body h2 {
  margin-bottom: 6px;
}
.more {
  color: var(--coral);
  font-weight: 700;
  font-size: var(--fs-sm);
}
</style>

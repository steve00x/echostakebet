<script setup lang="ts">
import { onMounted, ref } from 'vue';
import { get } from '@/api/client';
import type { Promotion } from '@/api/types';

const promos = ref<Promotion[]>([]);
onMounted(async () => {
  try {
    promos.value = (await get<{ promotions: Promotion[] }>('/promotions')).promotions;
  } catch {
    /* optional */
  }
});
</script>

<template>
  <section v-if="promos.length">
    <div class="section-head">
      <h2>{{ $t('Offers & features') }}</h2>
      <RouterLink to="/promotions" class="section-link">{{ $t('All offers →') }}</RouterLink>
    </div>
    <div class="strip">
      <RouterLink v-for="p in promos" :key="p.slug" :to="`/promotions/${p.slug}`" class="promo" :style="{ '--h': p.hue }">
        <span class="swatch" aria-hidden="true"><i /><i /><i /></span>
        <span>
          <strong>{{ $t(p.title) }}</strong>
          <span class="muted small">{{ p.summary }}</span>
        </span>
      </RouterLink>
    </div>
  </section>
</template>

<style scoped>
.strip {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 10px;
}
.promo {
  display: flex;
  gap: 12px;
  align-items: flex-start;
  padding: 14px;
  border-radius: var(--r-lg);
  background: var(--surface);
  border: 1px solid var(--border);
  transition: border-color 0.2s;
}
.promo:hover {
  border-color: hsl(calc(var(--h) * 1deg) 80% 60% / 0.7);
}
.promo strong {
  display: block;
  font-family: var(--display);
  margin-bottom: 2px;
}
.swatch {
  position: relative;
  flex: none;
  width: 42px;
  height: 42px;
  border-radius: 13px;
  background: hsl(calc(var(--h) * 1deg) 70% 45% / 0.2);
  overflow: hidden;
}
.swatch i {
  position: absolute;
  left: 50%;
  top: 50%;
  border-radius: 50%;
  border: 3px solid hsl(calc(var(--h) * 1deg) 85% 60%);
  transform: translate(-50%, -50%);
}
.swatch i:nth-child(1) {
  width: 10px;
  height: 10px;
  background: hsl(calc(var(--h) * 1deg) 85% 60%);
}
.swatch i:nth-child(2) {
  width: 24px;
  height: 24px;
  opacity: 0.6;
}
.swatch i:nth-child(3) {
  width: 38px;
  height: 38px;
  opacity: 0.3;
}
@media (max-width: 1180px) {
  .strip {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
}
@media (max-width: 560px) {
  .strip {
    grid-template-columns: 1fr;
  }
}
</style>

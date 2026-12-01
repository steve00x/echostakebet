<script setup lang="ts">
import { onMounted, ref } from 'vue';
import { useRoute } from 'vue-router';
import { get } from '@/api/client';
import type { Promotion } from '@/api/types';

const route = useRoute();
const promo = ref<Promotion | null>(null);
const missing = ref(false);
onMounted(async () => {
  try {
    promo.value = (await get<{ promotion: Promotion }>(`/promotions/${encodeURIComponent(route.params.slug as string)}`)).promotion;
    document.title = `${promo.value.title} | EchoStake`;
  } catch {
    missing.value = true;
  }
});
</script>

<template>
  <div class="page narrow">
    <RouterLink to="/promotions" class="muted small">← All promotions</RouterLink>
    <div v-if="missing" class="card empty">Promotion not found.</div>
    <div v-else-if="!promo" class="skeleton" style="height: 260px" />
    <article v-else class="card">
      <div class="banner" :class="{ pic: promo.image }" :style="promo.image ? { '--h': promo.hue, '--img': `url(${promo.image})` } : { '--h': promo.hue }">
        <h1>{{ promo.title }}</h1>
        <p>{{ promo.summary }}</p>
      </div>
      <div class="card-pad">
        <p>{{ promo.body }}</p>
        <RouterLink :to="promo.ctaLink" class="btn btn-primary">{{ promo.ctaLabel }}</RouterLink>
        <p class="muted small terms">18+ only. Terms apply. Play responsibly.</p>
      </div>
    </article>
  </div>
</template>

<style scoped>
.narrow {
  max-width: 720px;
  margin: 0 auto;
}
article {
  overflow: hidden;
}
.banner {
  padding: 34px 22px;
  color: #fff;
  background:
    radial-gradient(circle at 85% 30%, hsl(calc(var(--h) * 1deg) 90% 60% / 0.6), transparent 50%),
    linear-gradient(120deg, hsl(calc(var(--h) * 1deg) 55% 18%), hsl(calc((var(--h) + 40) * 1deg) 60% 28%));
}
/* Artwork banners: darkened on the text side so the title stays readable. */
.banner.pic {
  padding: 64px 22px 28px;
  background:
    linear-gradient(90deg, rgb(12 8 22 / 0.88) 0%, rgb(12 8 22 / 0.55) 55%, rgb(12 8 22 / 0.15) 100%),
    var(--img) center / cover;
}
.banner.pic p {
  max-width: 420px;
}
.banner h1 {
  font-size: var(--fs-2xl);
  margin-bottom: 6px;
}
.terms {
  margin-top: 16px;
}
</style>

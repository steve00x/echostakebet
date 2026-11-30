<script setup lang="ts">
import { useRoute } from 'vue-router';
import AppIcon from '@/components/AppIcon.vue';

const route = useRoute();
const product = (route.meta.product as string) ?? 'This section';
</script>

<template>
  <section class="card soon">
    <AppIcon :name="product === 'Casino' ? 'cards' : 'gamepad'" :size="44" />
    <h1>{{ product }} is coming soon</h1>
    <p class="muted">
      Third-party {{ product.toLowerCase() }} games need licensed game providers, and will arrive once our provider partnerships are live.
      In the meantime, try our original crash game.
    </p>
    <div class="btns">
      <RouterLink to="/crash" class="btn btn-primary"><AppIcon name="rocket" :size="18" /> Play Crash</RouterLink>
      <RouterLink to="/" class="btn btn-ghost">Back to sports</RouterLink>
    </div>
  </section>
</template>

<style scoped>
.soon {
  padding: 48px 20px;
  text-align: center;
  color: var(--coral);
}
.soon h1 {
  margin: 14px 0 8px;
  color: var(--text);
}
.soon p {
  max-width: 460px;
  margin: 0 auto 20px;
}
.btns {
  display: flex;
  gap: 10px;
  justify-content: center;
  flex-wrap: wrap;
}
</style>

<script setup lang="ts">
import AppIcon from '../AppIcon.vue';

defineProps<{ eyebrow?: string; title: string; subtitle?: string; icon?: string }>();
</script>

<template>
  <header class="ph rise">
    <span v-if="icon" class="ph-icon"><AppIcon :name="icon" :size="26" /></span>
    <div class="ph-text">
      <span v-if="eyebrow" class="eyebrow"><slot name="eyebrow">{{ eyebrow }}</slot></span>
      <h1>{{ title }}<slot name="title-extra" /></h1>
      <p v-if="subtitle || $slots.subtitle" class="muted small"><slot name="subtitle">{{ subtitle }}</slot></p>
    </div>
    <div v-if="$slots.actions" class="ph-actions"><slot name="actions" /></div>
  </header>
</template>

<style scoped>
.ph {
  display: flex;
  align-items: center;
  gap: 16px;
  flex-wrap: wrap;
}
.ph-icon {
  display: grid;
  place-items: center;
  width: 56px;
  height: 56px;
  border-radius: 18px;
  color: #fff;
  background: linear-gradient(140deg, #ff7a45, #ff3d6e);
  flex: none;
}
.ph-text {
  flex: 1;
  min-width: 0;
}
h1 {
  font-size: var(--fs-2xl);
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
}
p {
  margin: 4px 0 0;
}
.ph-actions {
  display: flex;
  gap: 8px;
  flex-wrap: wrap;
}
@media (max-width: 560px) {
  h1 {
    font-size: 24px;
  }
  .ph-icon {
    width: 46px;
    height: 46px;
    border-radius: 14px;
  }
}
</style>

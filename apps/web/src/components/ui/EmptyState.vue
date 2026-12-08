<script setup lang="ts">
import AppIcon from '../AppIcon.vue';

withDefaults(defineProps<{ icon?: string; title: string; text?: string; compact?: boolean }>(), { icon: 'info', compact: false });
</script>

<template>
  <div class="es" :class="{ compact }" role="status">
    <span class="es-icon" aria-hidden="true">
      <i /><i />
      <AppIcon :name="icon" :size="compact ? 20 : 26" />
    </span>
    <strong>{{ title }}</strong>
    <p v-if="text" class="muted small">{{ text }}</p>
    <div v-if="$slots.default" class="es-actions"><slot /></div>
  </div>
</template>

<style scoped>
.es {
  animation: es-in 0.35s var(--ease) both;
  display: flex;
  flex-direction: column;
  align-items: center;
  text-align: center;
  gap: 6px;
  padding: 40px 18px;
}
.es.compact {
  padding: 22px 14px;
}
.es-icon {
  position: relative;
  display: grid;
  place-items: center;
  width: 64px;
  height: 64px;
  margin-bottom: 8px;
  border-radius: 50%;
  color: var(--coral);
  background: var(--coral-soft);
}
.es-icon :deep(svg) {
  animation: es-float 3.2s ease-in-out infinite;
}
@keyframes es-in {
  from {
    opacity: 0;
    transform: translateY(6px);
  }
}
@keyframes es-float {
  50% {
    transform: translateY(-3px);
  }
}
.compact .es-icon {
  width: 46px;
  height: 46px;
}
.es-icon i {
  position: absolute;
  inset: -8px;
  border-radius: 50%;
  border: 1px solid color-mix(in srgb, var(--coral) 25%, transparent);
}
.es-icon i + i {
  inset: -18px;
  opacity: 0.5;
}
.compact .es-icon i {
  display: none;
}
strong {
  font-family: var(--display);
  font-size: var(--fs-lg);
}
p {
  max-width: 360px;
  margin: 0;
}
.es-actions {
  display: flex;
  gap: 8px;
  margin-top: 10px;
  flex-wrap: wrap;
  justify-content: center;
}
</style>

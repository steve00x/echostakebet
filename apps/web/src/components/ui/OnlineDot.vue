<script setup lang="ts">
// The green "online" dot on a player's avatar (put both in a `.avw` wrapper).
// Recently active players get a faint grey ring; others show nothing.
import { computed } from 'vue';
import { presenceLabel, usePresence } from '@/stores/presence';

const props = withDefaults(defineProps<{ userId: number | null | undefined; size?: number }>(), { size: 12 });
const store = usePresence();
const p = computed(() => store.of(props.userId));
const recent = computed(() => !!p.value && !p.value.online && !!p.value.lastSeen && Date.now() - p.value.lastSeen < 15 * 60_000);
const label = computed(() => presenceLabel(p.value));
</script>

<template>
  <span
    v-if="p?.online || recent"
    class="odot"
    :class="{ on: p?.online, recent }"
    :style="{ width: `${size}px`, height: `${size}px` }"
    role="img"
    :aria-label="label"
    :title="label"
  />
</template>

<style scoped>
.odot {
  position: absolute;
  right: -1px;
  bottom: -1px;
  border-radius: 50%;
  border: 2px solid var(--surface, #15111f);
  pointer-events: none;
  z-index: 1;
}
.odot.on {
  background: #22c55e;
  box-shadow: 0 0 0 0 rgba(34, 197, 94, 0.55);
  animation: odot-pulse 2.4s ease-out infinite;
}
.odot.recent {
  background: #9ca3af;
}
@keyframes odot-pulse {
  0% {
    box-shadow: 0 0 0 0 rgba(34, 197, 94, 0.5);
  }
  70% {
    box-shadow: 0 0 0 6px rgba(34, 197, 94, 0);
  }
  100% {
    box-shadow: 0 0 0 0 rgba(34, 197, 94, 0);
  }
}
@media (prefers-reduced-motion: reduce) {
  .odot.on {
    animation: none;
  }
}
</style>

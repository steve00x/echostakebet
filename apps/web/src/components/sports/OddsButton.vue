<script setup lang="ts">
import { ref, watch } from 'vue';
import AppIcon from '../AppIcon.vue';
import { flyToSlip } from '@/utils/flyToSlip';

const props = defineProps<{ odds: number; status: string; selected: boolean; label?: string }>();
const emit = defineEmits<{ select: [] }>();
const btn = ref<HTMLButtonElement | null>(null);
function pick() {
  if (!props.selected && btn.value) flyToSlip(btn.value);
  emit('select');
}

const flash = ref<'up' | 'down' | null>(null);
let timer: ReturnType<typeof setTimeout> | undefined;
watch(
  () => props.odds,
  (n, o) => {
    if (o === undefined || n === o) return;
    flash.value = n > o ? 'up' : 'down';
    clearTimeout(timer);
    timer = setTimeout(() => (flash.value = null), 4000);
  },
);
</script>

<template>
  <button
    ref="btn"
    class="odds"
    :class="[{ selected, locked: status !== 'active' }, flash && `flash-${flash}`]"
    :disabled="status !== 'active'"
    :aria-pressed="selected"
    :aria-label="`${label ?? ''} odds ${odds.toFixed(2)}${status !== 'active' ? ' suspended' : ''}`"
    @click.stop="pick"
  >
    <span v-if="label" class="label">{{ label }}</span>
    <AppIcon v-if="status !== 'active'" name="lock" :size="14" />
    <span v-else class="value num">
      <span v-if="flash" class="arrow" :class="flash" aria-hidden="true">{{ flash === 'up' ? '▲' : '▼' }}</span>
      <span class="roll">
        <Transition :name="flash === 'down' ? 'roll-down' : 'roll-up'">
          <span :key="odds" class="rv">{{ odds.toFixed(2) }}</span>
        </Transition>
      </span>
    </span>
  </button>
</template>

<style scoped>
.odds {
  position: relative;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  min-height: 44px;
  width: 100%;
  padding: 0 12px;
  border-radius: var(--r);
  border: 1px solid color-mix(in srgb, var(--border) 70%, #d6b46a);
  background: linear-gradient(180deg, color-mix(in srgb, var(--odds-bg) 85%, #ffffff), var(--odds-bg));
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.05);
  font-size: 14px;
  transition: background 0.15s, color 0.15s, transform 0.1s, border-color 0.15s;
}
.odds:hover:not(:disabled) {
  background: var(--odds-hover);
  border-color: color-mix(in srgb, var(--coral) 40%, transparent);
}
.odds:active:not(:disabled) {
  transform: scale(0.96);
}
.odds.selected {
  animation: pick-pop 0.28s var(--ease);
  background: var(--gold-grad);
  color: var(--coral-ink);
  border-color: transparent;
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.4), 0 4px 14px rgba(214, 180, 106, 0.3);
}
.odds.selected .label {
  color: var(--coral-ink);
}
.odds.locked {
  justify-content: center;
  color: var(--faint);
  cursor: not-allowed;
}
.odds.locked .label {
  display: none;
}
.label {
  font-weight: 700;
  color: var(--muted);
  font-size: var(--fs-sm);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.selected .label {
  color: inherit;
  opacity: 0.75;
}
.value {
  font-weight: 700;
  margin-left: auto;
}
.flash-up {
  animation: flash-up 1.2s var(--ease);
}
.flash-down {
  animation: flash-down 1.2s var(--ease);
}
/* Corner marker: green top-right when the price rises, red bottom-right when it falls. */
.flash-up::after,
.flash-down::after {
  content: '';
  position: absolute;
  right: 3px;
  width: 0;
  height: 0;
  border-left: 7px solid transparent;
}
.flash-up::after {
  top: 3px;
  border-top: 7px solid var(--success);
}
.flash-down::after {
  bottom: 3px;
  border-bottom: 7px solid var(--danger);
}
.flash-up {
  border-color: color-mix(in srgb, var(--success) 45%, transparent);
}
.flash-down {
  border-color: color-mix(in srgb, var(--danger) 45%, transparent);
}
.arrow {
  font-size: 9px;
  margin-right: 4px;
  vertical-align: 1px;
}
/* The new price rolls in from below (rise) or above (drop). */
.roll {
  position: relative;
  display: inline-block;
  overflow: hidden;
  vertical-align: bottom;
}
.rv {
  display: inline-block;
}
.roll-up-enter-active,
.roll-up-leave-active,
.roll-down-enter-active,
.roll-down-leave-active {
  transition: transform 0.35s var(--ease), opacity 0.35s;
}
.roll-up-leave-active,
.roll-down-leave-active {
  position: absolute;
  left: 0;
}
.roll-up-enter-from,
.roll-down-leave-to {
  transform: translateY(100%);
  opacity: 0;
}
.roll-up-leave-to,
.roll-down-enter-from {
  transform: translateY(-100%);
  opacity: 0;
}
@keyframes pick-pop {
  0% {
    transform: scale(0.94);
  }
  60% {
    transform: scale(1.05);
  }
  100% {
    transform: scale(1);
  }
}
@media (prefers-reduced-motion: reduce) {
  .odds.selected,
  .flash-up,
  .flash-down {
    animation: none;
  }
  .roll-up-enter-active,
  .roll-up-leave-active,
  .roll-down-enter-active,
  .roll-down-leave-active {
    transition: none;
  }
}
.arrow.up {
  color: var(--success);
}
.arrow.down {
  color: var(--danger);
}
.selected .arrow {
  color: inherit;
}
</style>

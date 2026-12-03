<script setup lang="ts">
import { ref, watch } from 'vue';
import AppIcon from '../AppIcon.vue';
import { useBetslip } from '@/stores/betslip';
import { useUi } from '@/stores/ui';
import { formatKES, odds } from '@/utils/format';

// Phones only: a bar above the bottom menu with the picks, total odds and possible win.
// Tapping it opens the slip as a sheet, so players never leave the match list.
const slip = useBetslip();
const ui = useUi();

const bump = ref(false);
watch(
  () => slip.count,
  (n, o) => {
    if (n <= o) return;
    bump.value = false;
    requestAnimationFrame(() => (bump.value = true));
  },
);
</script>

<template>
  <Transition name="bar">
    <button v-if="slip.count && !ui.slipOpen" class="slipbar" :class="{ bump, warn: slip.hasChanges || slip.hasUnavailable }" :aria-label="$t('Open betslip')" @click="ui.slipOpen = true" @animationend="bump = false">
      <span class="count num">{{ slip.count }}</span>
      <span class="mid">
        <span class="top">
          <template v-if="slip.hasUnavailable">{{ $t('A pick is no longer available') }}</template>
          <template v-else-if="slip.hasChanges">{{ $t('Odds changed - tap to review') }}</template>
          <template v-else>{{ slip.count === 1 ? $t('1 pick') : $t('{n} picks', { n: slip.count }) }} · {{ $t('Odds') }} <strong class="num">{{ odds(slip.totalOdds) }}</strong></template>
        </span>
        <span class="win">{{ $t('Possible win') }} <strong class="num">{{ formatKES(slip.breakdown.payout) }}</strong></span>
      </span>
      <span class="go">{{ $t('Bet now') }}<AppIcon name="chevron-right" :size="16" /></span>
    </button>
  </Transition>
</template>

<style scoped>
.slipbar {
  display: none;
}
@media (max-width: 1022px) {
  .slipbar {
    position: fixed;
    left: 10px;
    right: 10px;
    bottom: calc(var(--bottom-nav-h) + env(safe-area-inset-bottom) + 30px);
    z-index: 34;
    display: flex;
    align-items: center;
    gap: 12px;
    min-height: 56px;
    padding: 8px 10px 8px 8px;
    border: 0;
    border-radius: 16px;
    background: linear-gradient(135deg, #ff7a45, #ff3d6e);
    color: #fff;
    text-align: left;
    box-shadow: 0 10px 26px rgba(255, 61, 110, 0.38);
  }
}
.slipbar.warn {
  background: linear-gradient(135deg, #f0a020, #e07a10);
  box-shadow: 0 10px 26px rgba(224, 122, 16, 0.38);
}
.slipbar.bump {
  animation: bump 0.35s var(--ease);
}
.count {
  display: grid;
  place-items: center;
  min-width: 38px;
  height: 38px;
  padding: 0 8px;
  border-radius: 12px;
  background: rgba(0, 0, 0, 0.22);
  font-weight: 800;
  font-size: 17px;
}
.mid {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  line-height: 1.25;
}
.top {
  font-size: 13px;
  font-weight: 600;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.win {
  font-size: 12px;
  opacity: 0.92;
}
.win strong {
  font-size: 15px;
}
.go {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  height: 40px;
  padding: 0 10px 0 14px;
  border-radius: 12px;
  background: #fff;
  color: #e0345a;
  font-weight: 800;
  font-size: 14px;
  white-space: nowrap;
}
.warn .go {
  color: #b85d00;
}
@keyframes bump {
  40% {
    transform: scale(1.04);
  }
}
.bar-enter-active,
.bar-leave-active {
  transition: transform 0.25s var(--ease), opacity 0.25s;
}
.bar-enter-from,
.bar-leave-to {
  transform: translateY(20px);
  opacity: 0;
}
</style>

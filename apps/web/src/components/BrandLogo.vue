<script setup lang="ts">
// EchoStake mark: three stacked bars forming an "E" (the short middle bar
// is the "echo"), with a fading pulse ring - set in a Signal Coral tile.
import { useId } from 'vue';

withDefaults(defineProps<{ compact?: boolean; size?: number; link?: boolean }>(), { compact: false, size: 34, link: true });
// Unique per instance: a shared id would resolve to a gradient inside a hidden logo.
const gid = `es-tile-${useId()}`;
</script>

<template>
  <component :is="link ? 'RouterLink' : 'span'" :to="link ? '/' : undefined" class="logo" aria-label="EchoStake home">
    <svg :width="size" :height="size" viewBox="0 0 40 40" aria-hidden="true">
      <defs>
        <linearGradient :id="gid" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stop-color="#ff7a45" />
          <stop offset="1" stop-color="#ff3d6e" />
        </linearGradient>
      </defs>
      <rect width="40" height="40" rx="11" :fill="`url(#${gid})`" />
      <rect x="9" y="10" width="16" height="4.2" rx="2.1" fill="#fff" />
      <rect x="9" y="17.9" width="10" height="4.2" rx="2.1" fill="#fff" />
      <rect x="9" y="25.8" width="16" height="4.2" rx="2.1" fill="#fff" />
      <circle cx="26" cy="20" r="2.4" fill="#fff" />
      <path d="M29.5 14.2a8 8 0 0 1 0 11.6" fill="none" stroke="#fff" stroke-width="2.2" stroke-linecap="round" opacity=".75" />
    </svg>
    <span v-if="!compact" class="word">echo<b>stake</b></span>
  </component>
</template>

<style scoped>
.logo {
  display: inline-flex;
  align-items: center;
  gap: 10px;
  font-family: var(--display);
  font-size: 21px;
  font-weight: 600;
  letter-spacing: -0.04em;
  color: var(--text);
  line-height: 1;
}
.word b {
  font-weight: 700;
  color: var(--coral);
}
</style>

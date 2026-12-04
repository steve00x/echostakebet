<script setup lang="ts">
// EchoStake mark: three stacked bars forming an "E" (the short middle bar
// is the "echo"), with a fading pulse ring - champagne gold on a deep emerald
// tile with a fine gold edge (EchoStake 2.0).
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
          <stop offset="0" stop-color="#0f4a33" />
          <stop offset="1" stop-color="#06140e" />
        </linearGradient>
        <linearGradient :id="`${gid}-g`" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stop-color="#fbeec6" />
          <stop offset=".5" stop-color="#d6b46a" />
          <stop offset="1" stop-color="#a8823a" />
        </linearGradient>
      </defs>
      <rect width="40" height="40" rx="11" :fill="`url(#${gid})`" />
      <rect x=".75" y=".75" width="38.5" height="38.5" rx="10.4" fill="none" :stroke="`url(#${gid}-g)`" stroke-width="1.2" opacity=".85" />
      <rect x="9" y="10" width="16" height="4.2" rx="2.1" :fill="`url(#${gid}-g)`" />
      <rect x="9" y="17.9" width="10" height="4.2" rx="2.1" :fill="`url(#${gid}-g)`" />
      <rect x="9" y="25.8" width="16" height="4.2" rx="2.1" :fill="`url(#${gid}-g)`" />
      <circle cx="26" cy="20" r="2.4" fill="#39dda0" />
      <path d="M29.5 14.2a8 8 0 0 1 0 11.6" fill="none" stroke="#39dda0" stroke-width="2.2" stroke-linecap="round" opacity=".8" />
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
  background: var(--gold-grad);
  -webkit-background-clip: text;
  background-clip: text;
  color: transparent;
}
</style>

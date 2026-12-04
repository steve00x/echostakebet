<script setup lang="ts">
// The badges after a player's name: blue tick (verified) and gold crown (VIP).
import { computed, useId, watch } from 'vue';
import { useBadges } from '@/stores/badges';
import { t } from '@/i18n';

const props = withDefaults(defineProps<{ userId: number | null | undefined; size?: number }>(), { size: 15 });
const store = useBadges();
watch(() => props.userId, (id) => id && store.want([id]), { immediate: true });
const b = computed(() => store.of(props.userId));
const gid = `ub-${useId()}`;
</script>

<template>
  <span v-if="b && (b.verified || b.vip)" class="ub">
    <svg v-if="b.verified" class="tick" :width="size" :height="size" viewBox="0 0 24 24" role="img" :aria-label="t('Verified')">
      <title>{{ t('Verified') }}</title>
      <path d="M12 1.8l2.4 1.9 3-.3 1 2.9 2.7 1.4-.6 3 1.7 2.5-1.9 2.4.3 3-2.9 1-1.4 2.7-3-.6L12 22.2l-2.4-1.9-3 .3-1-2.9-2.7-1.4.6-3-1.7-2.5 1.9-2.4-.3-3 2.9-1 1.4-2.7 3 .6z" fill="#1d9bf0" />
      <path d="M7.6 12.3l3 3 5.8-6.2" fill="none" stroke="#fff" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" />
    </svg>
    <svg v-if="b.vip" class="crown" :width="size + 2" :height="size" viewBox="0 0 26 22" role="img" :aria-label="t('VIP member')">
      <title>{{ t('VIP member') }}</title>
      <defs>
        <linearGradient :id="gid" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stop-color="#fbeec6" /><stop offset=".55" stop-color="#d6b46a" /><stop offset="1" stop-color="#a8823a" />
        </linearGradient>
      </defs>
      <path d="M2 7l5.5 4.5L13 3l5.5 8.5L24 7l-2.4 11.5H4.4z" :fill="`url(#${gid})`" stroke="#6b5220" stroke-width=".8" stroke-linejoin="round" />
      <rect x="4.4" y="18" width="17.2" height="2.6" rx="1" :fill="`url(#${gid})`" />
      <circle cx="13" cy="3" r="1.6" fill="#fbeec6" /><circle cx="2" cy="7" r="1.3" fill="#fbeec6" /><circle cx="24" cy="7" r="1.3" fill="#fbeec6" />
    </svg>
  </span>
</template>

<style scoped>
.ub {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  margin-left: 4px;
  vertical-align: -2px;
  flex: none;
}
.crown {
  filter: drop-shadow(0 0 4px rgba(214, 180, 106, 0.45));
}
</style>

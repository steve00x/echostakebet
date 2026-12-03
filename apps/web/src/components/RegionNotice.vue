<script setup lang="ts">
// Shown to accounts outside Kenya, where EchoStake isn't licensed for betting:
// what they can't do, and what they can.
import AppIcon from './AppIcon.vue';
import { useAuth } from '@/stores/auth';

withDefaults(defineProps<{ compact?: boolean }>(), { compact: false });
const auth = useAuth();
</script>

<template>
  <div class="region" :class="{ compact }" role="status">
    <AppIcon name="info" :size="compact ? 16 : 20" />
    <div>
      <strong>{{ $t('Betting and payments are only available in Kenya') }}</strong>
      <span v-if="!compact" class="small">
        {{ auth.user?.country?.name ? $t('Your account uses a {c} number.', { c: auth.user.country.name }) + ' ' : '' }}{{ $t('You can still follow live scores and stats, and chat with other players.') }}
      </span>
      <span v-if="!compact" class="links small">
        <RouterLink to="/live">{{ $t('Live scores') }}</RouterLink>
        <RouterLink to="/centre">{{ $t('Match centre') }}</RouterLink>
        <RouterLink to="/chat">{{ $t('Chat') }}</RouterLink>
      </span>
    </div>
  </div>
</template>

<style scoped>
.region {
  display: flex;
  gap: 10px;
  align-items: flex-start;
  padding: 14px 16px;
  border-radius: var(--r);
  background: color-mix(in srgb, var(--violet) 12%, var(--surface));
  border: 1px solid color-mix(in srgb, var(--violet) 35%, transparent);
}
.region.compact {
  padding: 10px 12px;
  align-items: center;
}
.region > :deep(svg) {
  color: var(--violet);
  flex: none;
  margin-top: 2px;
}
.region div {
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.links {
  display: flex;
  gap: 14px;
  flex-wrap: wrap;
}
.links a {
  color: var(--coral);
  font-weight: 700;
}
</style>

<script setup lang="ts">
import { computed } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import AppIcon from '../AppIcon.vue';
import { useAuth } from '@/stores/auth';
import { useFavorites, type FavoriteKind } from '@/stores/favorites';

const props = withDefaults(defineProps<{ kind: FavoriteKind; id: number; label: string; compact?: boolean }>(), { compact: false });
const auth = useAuth();
const fav = useFavorites();
const router = useRouter();
const route = useRoute();
const on = computed(() => fav.has(props.kind, props.id));

function toggle() {
  if (!auth.loggedIn) return router.push({ name: 'login', query: { redirect: route.fullPath } });
  fav.toggle(props.kind, props.id, props.label);
}
</script>

<template>
  <button
    class="fav"
    :class="{ on, compact }"
    :aria-pressed="on"
    :aria-label="on ? `Unfollow ${label}` : `Follow ${label}`"
    :disabled="fav.isBusy(kind, id)"
    @click.stop.prevent="toggle"
  >
    <AppIcon name="star" :size="compact ? 16 : 18" :filled="on" />
    <span v-if="!compact">{{ on ? 'Following' : 'Follow' }}</span>
  </button>
</template>

<style scoped>
.fav {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  height: 36px;
  padding: 0 14px;
  border-radius: var(--pill);
  border: 1px solid var(--border);
  background: var(--surface);
  color: var(--muted);
  font-weight: 700;
  font-size: var(--fs-sm);
  transition: color 0.2s, border-color 0.2s, background 0.2s, transform 0.15s;
}
.fav:hover {
  color: var(--gold);
  border-color: var(--gold);
}
.fav.on {
  color: var(--gold);
  border-color: color-mix(in srgb, var(--gold) 50%, transparent);
  background: color-mix(in srgb, var(--gold) 10%, var(--surface));
}
.fav.on :deep(svg) {
  animation: pop 0.35s var(--ease);
}
.fav.compact {
  width: 32px;
  height: 32px;
  padding: 0;
  justify-content: center;
}
</style>

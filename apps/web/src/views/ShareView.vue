<script setup lang="ts">
import { onMounted, ref } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { useBetslip } from '@/stores/betslip';
import { useUi } from '@/stores/ui';
import SkeletonBlock from '@/components/ui/SkeletonBlock.vue';

const route = useRoute();
const router = useRouter();
const slip = useBetslip();
const ui = useUi();
const status = ref<'loading' | 'error'>('loading');

onMounted(async () => {
  try {
    const n = await slip.loadShared(route.params.code as string);
    ui.toast(n ? `Loaded ${n} shared selection${n > 1 ? 's' : ''}` : 'The shared selections are no longer available', n ? 'success' : 'error');
    if (n) ui.slipOpen = window.matchMedia('(max-width: 1022px)').matches;
    router.replace('/');
  } catch {
    status.value = 'error';
  }
});
</script>

<template>
  <div class="card empty">
    <template v-if="status === 'loading'"><SkeletonBlock :rows="3" :height="56" /><span class="sr-only">Loading shared betslip</span></template>
    <template v-else>
      <p>This share link is invalid or has expired.</p>
      <RouterLink to="/" class="btn btn-sm">Go to home</RouterLink>
    </template>
  </div>
</template>

<script setup lang="ts">
import EmptyState from '@/components/ui/EmptyState.vue';
</script>

<template>
  <section class="card">
    <EmptyState icon="search" :title="$t('Page not found')" :text="$t('We couldn\'t find that page.')">
      <RouterLink to="/" class="btn btn-primary btn-sm">{{ $t('Back to home') }}</RouterLink>
      <RouterLink to="/sports" class="btn btn-ghost btn-sm">{{ $t('Sports') }}</RouterLink>
    </EmptyState>
  </section>
</template>

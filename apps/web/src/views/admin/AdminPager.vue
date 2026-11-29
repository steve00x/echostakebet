<script setup lang="ts">
defineProps<{ page: number; pages: number; total: number }>();
defineEmits<{ go: [number] }>();
</script>

<template>
  <div class="pager">
    <span class="muted small num">{{ total.toLocaleString() }} total</span>
    <div class="btns">
      <button class="btn btn-ghost btn-sm" :disabled="page <= 1" @click="$emit('go', page - 1)">Previous</button>
      <span class="small num">Page {{ page }} / {{ pages }}</span>
      <button class="btn btn-ghost btn-sm" :disabled="page >= pages" @click="$emit('go', page + 1)">Next</button>
    </div>
  </div>
</template>

<style scoped>
.pager {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 10px;
  padding: 10px 14px;
  border-top: 1px solid var(--border);
}
.btns {
  display: flex;
  align-items: center;
  gap: 10px;
}
</style>

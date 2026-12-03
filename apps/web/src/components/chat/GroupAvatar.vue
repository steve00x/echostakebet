<script setup lang="ts">
// A group's photo, or a coloured icon when it has none. The photo needs the
// login token, so it is fetched once and shown from memory; `photoAt` changes
// when the photo does, so a new one shows straight away.
import { ref, watch } from 'vue';
import AppIcon from '../AppIcon.vue';
import { mediaUrl } from '@/utils/chatMedia';

const props = withDefaults(defineProps<{ id: number; photoAt?: number | null; size?: number }>(), { photoAt: null, size: 46 });
const url = ref<string | null>(null);
watch(
  () => [props.id, props.photoAt] as const,
  async ([id, at]) => {
    url.value = at ? await mediaUrl(`/chat/${id}/photo?v=${at}`) : null;
  },
  { immediate: true },
);
</script>

<template>
  <span class="ga" :style="{ width: `${size}px`, height: `${size}px` }" aria-hidden="true">
    <img v-if="url" :src="url" alt="" />
    <AppIcon v-else name="users" :size="Math.round(size * 0.46)" />
  </span>
</template>

<style scoped>
.ga {
  display: grid;
  place-items: center;
  flex: none;
  border-radius: 50%;
  overflow: hidden;
  background: linear-gradient(135deg, #8b5cf6, #ff3d6e);
  color: #fff;
}
.ga img {
  width: 100%;
  height: 100%;
  object-fit: cover;
}
</style>

<script setup lang="ts">
import { onBeforeUnmount, watch } from 'vue';
import AppIcon from './AppIcon.vue';

const props = defineProps<{ open: boolean; title: string }>();
const emit = defineEmits<{ 'update:open': [boolean] }>();

const close = () => emit('update:open', false);
const onKey = (e: KeyboardEvent) => {
  if (e.key === 'Escape' && props.open) close();
};

watch(
  () => props.open,
  (o) => {
    document.body.style.overflow = o ? 'hidden' : '';
    if (o) window.addEventListener('keydown', onKey);
    else window.removeEventListener('keydown', onKey);
  },
);
onBeforeUnmount(() => {
  document.body.style.overflow = '';
  window.removeEventListener('keydown', onKey);
});
</script>

<template>
  <Teleport to="body">
    <Transition name="fade">
      <div v-if="open" class="backdrop" @click="close" />
    </Transition>
    <Transition name="slide-up">
      <div v-if="open" class="sheet" role="dialog" aria-modal="true" :aria-label="title">
        <div class="grab" />
        <div class="head">
          <h2>{{ title }}</h2>
          <button class="close" aria-label="Close" @click="close"><AppIcon name="close" /></button>
        </div>
        <div class="body"><slot /></div>
      </div>
    </Transition>
  </Teleport>
</template>

<style scoped>
.backdrop {
  position: fixed;
  inset: 0;
  z-index: 60;
  background: rgba(3, 8, 14, 0.6);
}
.sheet {
  position: fixed;
  left: 0;
  right: 0;
  bottom: 0;
  z-index: 61;
  max-height: 88vh;
  display: flex;
  flex-direction: column;
  background: var(--surface);
  border-radius: 16px 16px 0 0;
  box-shadow: var(--shadow);
  padding-bottom: env(safe-area-inset-bottom);
}
@media (min-width: 1023px) {
  .sheet {
    left: 50%;
    right: auto;
    width: 420px;
    transform: translateX(-50%);
    bottom: 24px;
    border-radius: 16px;
  }
  .slide-up-enter-from.sheet,
  .slide-up-leave-to.sheet {
    transform: translate(-50%, 40px);
  }
}
.grab {
  width: 40px;
  height: 4px;
  border-radius: 4px;
  background: var(--surface-3);
  margin: 8px auto 0;
}
.head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 8px 16px 10px;
  border-bottom: 1px solid var(--border);
}
.close {
  border: 0;
  background: var(--surface-2);
  border-radius: 50%;
  width: 34px;
  height: 34px;
  display: grid;
  place-items: center;
}
.body {
  overflow-y: auto;
  overscroll-behavior: contain;
}
</style>

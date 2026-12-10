<script setup lang="ts">
// Chat in one place. On a computer: the list of chats on the left and the
// open chat on the right, like a desktop messenger. On a phone: one screen at a
// time (the list, or the chat you opened), as before.
import { computed, ref } from 'vue';
import { useRoute } from 'vue-router';
import AppIcon from '@/components/AppIcon.vue';
import ChatListView from './ChatListView.vue';
import ChatView from './ChatView.vue';
import JarvisChat from '@/components/chat/JarvisChat.vue';

const route = useRoute();
const id = computed(() => (route.params.id ? Number(route.params.id) : null));
const jarvis = computed(() => route.name === 'chat-jarvis');
// Until the player has a username and has accepted the notice, the list pane
// shows those steps, full width.
const ready = ref(false);
</script>

<template>
  <div class="page cshell" :class="{ open: !!id || jarvis, ready }">
    <div class="pane plist">
      <ChatListView embedded :active-id="id" :jarvis-active="jarvis" @ready="ready = $event" />
    </div>
    <div v-if="ready || id || jarvis" class="pane proom">
      <JarvisChat v-if="jarvis" />
      <ChatView v-else-if="id" :key="id" embedded />
      <div v-else class="pick">
        <AppIcon name="chat" :size="40" />
        <p>{{ $t('Choose a chat on the left, or start a new one.') }}</p>
      </div>
    </div>
  </div>
</template>

<style scoped>
.cshell {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 14px;
}
.pane {
  min-width: 0;
}
/* Phones: one pane at a time. */
.cshell.open .plist {
  display: none;
}
.cshell:not(.open) .proom {
  display: none;
}
@media (min-width: 1023px) {
  .cshell.ready {
    grid-template-columns: minmax(300px, 360px) minmax(0, 1fr);
    height: calc(100dvh - var(--topbar-h) - 40px);
    align-items: stretch;
  }
  .cshell.ready .plist,
  .cshell.ready .proom {
    display: block;
    height: 100%;
    overflow: hidden;
  }
  .cshell.ready .plist {
    overflow-y: auto;
    padding-right: 2px;
  }
}
.pick {
  height: 100%;
  min-height: 300px;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 10px;
  border: 1px dashed var(--border);
  border-radius: var(--r-lg);
  color: var(--muted);
  text-align: center;
  padding: 20px;
}
.pick :deep(svg) {
  color: var(--faint);
}
.pick p {
  margin: 0;
  max-width: 260px;
}
</style>

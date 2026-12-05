<script setup lang="ts">
// The status row at the top of Chat: "My status" (tap to add or view), then your
// contacts' statuses (gold ring = something new; grey = all seen).
import { onMounted, ref } from 'vue';
import PlayerAvatar from '@/components/ui/PlayerAvatar.vue';
import AppIcon from '@/components/AppIcon.vue';
import StatusViewer from './StatusViewer.vue';
import StatusComposer from './StatusComposer.vue';
import { useAuth } from '@/stores/auth';
import { useStatus, type StatusGroup } from '@/stores/status';

const auth = useAuth();
const status = useStatus();
const composeOpen = ref(false);
const viewing = ref<{ group: StatusGroup | null; mine: boolean; start: number } | null>(null);
onMounted(() => void status.load());

function openMine() {
  if (!status.mine.length) composeOpen.value = true;
  else viewing.value = { group: null, mine: true, start: 0 };
}
function openGroup(g: StatusGroup) {
  const firstUnseen = g.statuses.findIndex((s) => !s.seen);
  viewing.value = { group: g, mine: false, start: firstUnseen < 0 ? 0 : firstUnseen };
}
</script>

<template>
  <section class="srow" :aria-label="$t('Status')">
    <div class="track">
      <div class="st">
        <button class="ring" :class="{ has: status.mine.length }" :aria-label="$t('My status')" @click="openMine">
          <PlayerAvatar :avatar="auth.user?.avatar ?? 'a01'" :photo="auth.photo" :size="54" />
        </button>
        <button class="add" :aria-label="$t('Add a status')" @click="composeOpen = true">+</button>
        <span class="lbl">{{ $t('My status') }}</span>
      </div>
      <div v-for="g in status.contacts" :key="g.user.id" class="st">
        <button class="ring" :class="{ unseen: !g.allSeen, has: g.allSeen }" :aria-label="$t('Status from {name}', { name: g.user.username })" @click="openGroup(g)">
          <PlayerAvatar :avatar="g.user.avatar" :size="54" />
        </button>
        <span class="lbl">{{ g.user.username }}</span>
      </div>
      <!-- Public statuses from people you don't chat with yet. -->
      <div v-for="g in status.everyone" :key="'p' + g.user.id" class="st">
        <button class="ring" :class="{ unseen: !g.allSeen, has: g.allSeen }" :aria-label="$t('Public status from {name}', { name: g.user.username })" @click="openGroup(g)">
          <PlayerAvatar :avatar="g.user.avatar" :size="54" />
        </button>
        <span class="pub" aria-hidden="true"><AppIcon name="globe" :size="12" /></span>
        <span class="lbl">{{ g.user.username }}</span>
      </div>
    </div>
    <StatusComposer v-model:open="composeOpen" />
    <StatusViewer
      v-if="viewing"
      :person="viewing.mine ? { id: auth.user?.id ?? 0, username: auth.user?.username ?? '', avatar: auth.user?.avatar ?? 'a01' } : viewing.group!.user"
      :items="viewing.mine ? status.mine : viewing.group!.statuses"
      :mine="viewing.mine"
      :start="viewing.start"
      @close="viewing = null"
    />
  </section>
</template>

<style scoped>
.srow {
  margin-bottom: 10px;
}
.track {
  display: flex;
  gap: 14px;
  overflow-x: auto;
  scrollbar-width: none;
  padding: 4px 2px 6px;
}
.track::-webkit-scrollbar {
  display: none;
}
.st {
  position: relative;
  flex: none;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 5px;
  width: 66px;
}
.ring {
  display: grid;
  place-items: center;
  padding: 3px;
  border: 0;
  border-radius: 50%;
  background: transparent;
  box-shadow: 0 0 0 2px var(--border);
  cursor: pointer;
}
.pub {
  position: absolute;
  top: 42px;
  right: 4px;
  display: grid;
  place-items: center;
  width: 20px;
  height: 20px;
  border-radius: 50%;
  background: var(--surface-3);
  border: 2px solid var(--bg);
  color: var(--gold);
}
.ring.unseen {
  box-shadow: 0 0 0 2.5px #d6b46a, 0 0 12px rgba(214, 180, 106, 0.45);
}
.ring.has {
  box-shadow: 0 0 0 2px rgba(167, 180, 173, 0.6);
}
.add {
  position: absolute;
  top: 40px;
  right: 2px;
  width: 22px;
  height: 22px;
  display: grid;
  place-items: center;
  border: 2px solid var(--bg);
  border-radius: 50%;
  background: var(--gold-grad);
  color: #15110a;
  font-weight: 900;
  line-height: 1;
  cursor: pointer;
}
.lbl {
  max-width: 66px;
  font-size: 11.5px;
  font-weight: 700;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
</style>

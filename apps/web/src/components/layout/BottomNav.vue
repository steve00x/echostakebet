<script setup lang="ts">
import { useRoute } from 'vue-router';
import AppIcon from '../AppIcon.vue';
import PlayerAvatar from '../ui/PlayerAvatar.vue';
import { useUi } from '@/stores/ui';
import { useAuth } from '@/stores/auth';
import { useBetslip } from '@/stores/betslip';

const ui = useUi();
const auth = useAuth();
const slip = useBetslip();
const route = useRoute();
const on = (prefix: string) => (prefix === '/' ? route.path === '/' : route.path.startsWith(prefix));
</script>

<template>
  <nav class="bottom" :aria-label="$t('Primary')">
    <RouterLink to="/" class="item" :class="{ on: on('/') }"><AppIcon name="home" /><span>{{ $t('Home') }}</span></RouterLink>
    <RouterLink v-if="ui.sportsbook" to="/sports" class="item" :class="{ on: on('/sports') || on('/s/') }"><AppIcon name="soccer" /><span>{{ $t('Sports') }}</span></RouterLink>
    <RouterLink v-else to="/centre" class="item" :class="{ on: on('/centre') }"><AppIcon name="scoreboard" /><span>{{ $t('Centre') }}</span></RouterLink>
    <RouterLink v-if="!ui.sportsbook && ui.config.features.bot !== false" to="/bot" class="item" :class="{ on: on('/bot') }"><AppIcon name="bolt" /><span>{{ $t('Bot') }}</span></RouterLink>
    <div v-if="ui.sportsbook" class="fab-slot">
      <button class="fab" data-slip-target :class="{ has: slip.count }" :aria-label="$t('Open betslip')" @click="ui.slipOpen = true">
        <AppIcon name="ticket" :size="24" />
        <span v-if="slip.count" :key="slip.count" class="count num">{{ slip.count }}</span>
      </button>
      <span class="fab-label" :class="{ has: slip.count }">{{ $t('Slip') }}</span>
    </div>
    <RouterLink to="/games" class="item" :class="{ on: on('/games') || on('/crash') || on('/virtuals') || on('/casino') || on('/ludo') || on('/pool') }"><AppIcon name="gamepad" /><span>{{ $t('Games') }}</span></RouterLink>
    <RouterLink :to="auth.loggedIn ? '/account' : '/login'" class="item" :class="{ on: on('/account') || on('/mybets') }">
      <PlayerAvatar v-if="auth.user" :avatar="auth.user.avatar" :photo="auth.photo" :size="24" class="me-av" /><AppIcon v-else name="user" /><span>{{ auth.loggedIn ? $t('Me') : $t('Log in') }}</span>
    </RouterLink>
  </nav>
</template>

<style scoped>
.bottom {
  display: none;
}
@media (max-width: 1022px) {
  .bottom {
    position: fixed;
    left: 0;
    right: 0;
    bottom: 0;
    z-index: 35;
    display: grid;
    grid-template-columns: 1fr 1fr 92px 1fr 1fr;
    height: calc(var(--bottom-nav-h) + env(safe-area-inset-bottom));
    padding-bottom: env(safe-area-inset-bottom);
    background: color-mix(in srgb, var(--surface) 92%, transparent);
    backdrop-filter: blur(14px);
    -webkit-backdrop-filter: blur(14px);
    border-top: 1px solid var(--border);
  }
}
.item {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 3px;
  color: var(--faint);
  font-size: 11px;
  font-weight: 700;
  transition: color 0.2s;
}
.item.on {
  color: var(--coral);
}
.item.on .me-av {
  box-shadow: 0 0 0 2px var(--coral);
}
.fab-slot {
  position: relative;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: flex-end;
  padding-bottom: 7px;
}
.fab {
  position: absolute;
  top: -22px;
  width: 58px;
  height: 58px;
  border-radius: 20px;
  border: 4px solid var(--bg);
  display: grid;
  place-items: center;
  background: var(--surface-3);
  color: var(--text);
  transform: rotate(0);
  transition: background 0.25s, transform 0.25s var(--ease), box-shadow 0.25s;
}
.fab.has {
  background: linear-gradient(135deg, #ff7a45, #ff3d6e);
  color: #fff;
  box-shadow: 0 8px 22px rgba(255, 82, 60, 0.45);
}
.count {
  position: absolute;
  top: -8px;
  right: -8px;
  min-width: 22px;
  height: 22px;
  padding: 0 6px;
  border-radius: 11px;
  background: var(--text);
  color: var(--bg);
  font-size: 12px;
  font-weight: 700;
  line-height: 22px;
  animation: pop 0.35s var(--ease);
}
.fab-label {
  font-size: 11px;
  font-weight: 700;
  color: var(--faint);
}
.fab-label.has {
  color: var(--coral);
}
</style>

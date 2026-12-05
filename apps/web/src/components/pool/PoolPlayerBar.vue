<script setup lang="ts">
import AppIcon from '@/components/AppIcon.vue';
// A player in a match: avatar, name, level, their group's balls, and the turn clock.
import { computed, onBeforeUnmount, onMounted, ref } from 'vue';
import PlayerAvatar from '@/components/ui/PlayerAvatar.vue';
import OnlineDot from '@/components/ui/OnlineDot.vue';
import UserBadges from '@/components/ui/UserBadges.vue';
import { useBadges } from '@/stores/badges';
import { usePresenceOf } from '@/stores/presence';
import PoolBall from './PoolBall.vue';
import type { PoolPlayer } from '@/stores/pool';
import type { Ball, Group } from '@shared/pool';

const props = withDefaults(defineProps<{ player: PoolPlayer | null; group: Group | null; balls: Ball[]; active: boolean; turnEndsAt?: number | null; turnSeconds?: number; you?: boolean; emote?: string | null; side?: 'top' | 'bottom' }>(), { turnEndsAt: null, turnSeconds: 40, you: false, emote: null, side: 'top' });
usePresenceOf(() => [props.you || props.player?.bot ? null : props.player?.userId]);
const now = ref(Date.now());
let t: ReturnType<typeof setInterval>;
onMounted(() => (t = setInterval(() => (now.value = Date.now()), 250)));
onBeforeUnmount(() => clearInterval(t));
const left = computed(() => (props.active && props.turnEndsAt ? Math.max(0, Math.ceil((props.turnEndsAt - now.value) / 1000)) : null));
const ring = computed(() => (left.value === null ? 1 : Math.min(1, left.value / props.turnSeconds)));
const nums = computed(() => (props.group === 'solids' ? [1, 2, 3, 4, 5, 6, 7] : props.group === 'stripes' ? [9, 10, 11, 12, 13, 14, 15] : []));
const isOn = (n: number) => props.balls.some((b) => b.n === n && b.on);
const cleared = computed(() => props.group !== null && nums.value.every((n) => !isOn(n)));
// VIP members get a gold name and a crown frame.
const badgeStore = useBadges();
const vipOf = (id: number | null | undefined) => !!badgeStore.of(id)?.vip;
</script>

<template>
  <div class="pbar" :class="[{ active, you }, side]">
    <span class="av" :class="{ 'vip-frame': !player?.bot && vipOf(player?.userId) }">
      <svg v-if="active" class="clock" viewBox="0 0 44 44" aria-hidden="true">
        <circle cx="22" cy="22" r="20" class="track" />
        <circle cx="22" cy="22" r="20" class="run" :class="{ low: (left ?? 99) <= 10 }" :style="{ strokeDashoffset: `${125.66 * (1 - ring)}` }" />
      </svg>
      <PlayerAvatar :avatar="player?.avatar ?? 'a01'" :size="38" />
      <OnlineDot v-if="!you && !player?.bot" :user-id="player?.userId" :size="11" />
      <transition name="emo"><span v-if="emote" class="emo">{{ emote }}</span></transition>
    </span>
    <span class="who">
      <strong><span :class="{ 'vip-name': !player?.bot && vipOf(player?.userId) }">{{ player?.name ?? '…' }}</span><UserBadges v-if="!player?.bot" :user-id="player?.userId" :size="13" /><span v-if="player?.bot" class="bot">{{ $t('Computer') }}</span></strong>
      <span class="meta small">
        <span class="lvl">{{ $t('Lv {n}', { n: player?.level ?? 1 }) }}</span>
        <span v-if="player?.streak && player.streak >= 2" class="streak"><AppIcon name="fire" :size="12" class="ei" /> {{ player.streak }}</span>
        <span v-if="active && left !== null" class="num tleft" :class="{ low: left <= 10 }">{{ left }}s</span>
        <span v-else-if="active" class="turn">{{ you ? $t('Your turn') : $t('Their turn') }}</span>
      </span>
    </span>
    <span class="grp">
      <template v-if="group">
        <PoolBall v-for="n in nums" :key="n" :n="n" :size="16" :dim="!isOn(n)" />
        <PoolBall v-if="cleared" :n="8" :size="16" />
      </template>
      <span v-else class="small muted open">{{ $t('Open table') }}</span>
    </span>
  </div>
</template>

<style scoped>
.pbar {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 8px 12px;
  border-radius: 16px;
  background: linear-gradient(135deg, rgba(16, 20, 18, 0.92), rgba(7, 91, 60, 0.28));
  border: 1px solid rgba(214, 180, 106, 0.18);
  color: #f5f1e7;
  transition: border-color 0.25s, box-shadow 0.25s;
}
.pbar.active {
  border-color: rgba(57, 221, 160, 0.6);
  box-shadow: 0 0 0 1px rgba(57, 221, 160, 0.25), 0 0 24px rgba(57, 221, 160, 0.18);
}
.av {
  position: relative;
  display: grid;
  place-items: center;
  width: 44px;
  height: 44px;
  flex: none;
}
.clock {
  position: absolute;
  inset: 0;
  transform: rotate(-90deg);
}
.clock circle {
  fill: none;
  stroke-width: 3;
}
.track {
  stroke: rgba(245, 241, 231, 0.12);
}
.run {
  stroke: #39dda0;
  stroke-dasharray: 125.66;
  stroke-linecap: round;
  transition: stroke-dashoffset 0.25s linear, stroke 0.3s;
}
.run.low {
  stroke: #e0533a;
}
.emo {
  position: absolute;
  top: -14px;
  right: -14px;
  padding: 3px 8px;
  border-radius: 12px;
  background: #f5f1e7;
  color: #101412;
  font-size: 13px;
  font-weight: 700;
  white-space: nowrap;
  box-shadow: 0 4px 12px rgba(0, 0, 0, 0.35);
  z-index: 2;
}
.emo-enter-active,
.emo-leave-active {
  transition: transform 0.25s, opacity 0.25s;
}
.emo-enter-from,
.emo-leave-to {
  transform: translateY(6px) scale(0.85);
  opacity: 0;
}
.who {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.who strong {
  font-size: 15px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.bot {
  margin-left: 6px;
  padding: 1px 6px;
  border-radius: 6px;
  background: rgba(57, 221, 160, 0.16);
  color: #39dda0;
  font-size: 10px;
  font-weight: 800;
  text-transform: uppercase;
  vertical-align: middle;
}
.meta {
  display: flex;
  gap: 8px;
  align-items: center;
  color: rgba(245, 241, 231, 0.7);
}
.lvl {
  color: #d6b46a;
  font-weight: 800;
}
.tleft {
  color: #39dda0;
  font-weight: 800;
}
.tleft.low {
  color: #e0533a;
}
.turn {
  color: #39dda0;
  font-weight: 700;
}
.grp {
  display: flex;
  flex-wrap: wrap;
  gap: 3px;
  justify-content: flex-end;
  max-width: 46%;
}
.open {
  color: rgba(245, 241, 231, 0.5);
}
</style>

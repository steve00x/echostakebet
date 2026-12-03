import { defineStore } from 'pinia';
import { ref } from 'vue';
import { get } from '@/api/client';
import { useLive } from './live';
import type { PoolState, Shot } from '@shared/pool';
import type { ShotOutcome } from '@shared/pool';

export interface PoolPlayer { userId: number | null; name: string; avatar: string; level: number; rating: number | null; bot: boolean; streak: number; equipped?: { cue: string; cloth: string; balls: string } }
export interface PoolMatch {
  id: number; mode: 'quick' | 'friends' | 'tournament'; status: 'waiting' | 'playing' | 'finished' | 'cancelled';
  code: string | null; players: [PoolPlayer | null, PoolPlayer | null]; you: 0 | 1 | null; state: PoolState | null; seq: number;
  turnEndsAt: number | null; winner: 0 | 1 | null; endReason: string | null; tournamentId: number | null; round: number | null; createdAt: number;
}
export interface PoolProfile {
  userId: number; name: string; avatar: string; xp: number; level: number; coins: number; rating: number; wins: number; losses: number;
  streak: number; bestStreak: number; accuracy: number | null; practice: { shots: number; pots: number };
  owned: string[]; equipped: { cue: string; cloth: string; balls: string }; achievements: string[];
}
export interface ShotEvent { matchId: number; seq: number; by: 0 | 1; shot: Shot; outcome: ShotOutcome; before: PoolState; state: PoolState; turnEndsAt: number }
export interface FinishedEvent { matchId: number; winner: 0 | 1; reason: string; rewards: Record<number, { xp: number; coins: number; rating: number; achievements: string[] }>; unrated?: boolean }

interface Handlers {
  update?: (d: { matchId: number; reason?: string }) => void;
  shot?: (d: ShotEvent) => void;
  finished?: (d: FinishedEvent) => void;
  emote?: (d: { matchId: number; by: 0 | 1; key: string }) => void;
}

export const usePool = defineStore('pool', () => {
  const profile = ref<PoolProfile | null>(null);
  const current = ref<PoolMatch | null>(null);
  const subs = new Set<Handlers>();
  let wired = false;

  async function loadMe() {
    const r = await get<{ profile: PoolProfile; current: PoolMatch | null }>('/pool/me');
    profile.value = r.profile;
    current.value = r.current;
    return r;
  }

  function wire() {
    if (wired) return;
    wired = true;
    const s = useLive().connect();
    s.on('pool:update', (d) => subs.forEach((h) => h.update?.(d)));
    s.on('pool:shot', (d) => subs.forEach((h) => h.shot?.(d)));
    s.on('pool:finished', (d) => subs.forEach((h) => h.finished?.(d)));
    s.on('pool:emote', (d) => subs.forEach((h) => h.emote?.(d)));
  }
  function on(h: Handlers) {
    wire();
    subs.add(h);
    return () => subs.delete(h);
  }
  return { profile, current, loadMe, on };
});

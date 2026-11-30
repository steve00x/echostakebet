<script setup lang="ts">
import { computed } from 'vue';
import TeamCrest from '../sports/TeamCrest.vue';
import { useLive } from '@/stores/live';
import type { MatchDTO } from '@/api/types';

// Compact livescore row: time / status · home · score · away.
const props = defineProps<{ match: MatchDTO }>();
const live = useLive();
const m = computed(() => live.match(props.match));
const time = computed(() => new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit', timeZone: 'Africa/Nairobi' }).format(props.match.startTime));
const winner = computed(() => (m.value.status === 'finished' ? (m.value.homeScore > m.value.awayScore ? 'home' : m.value.homeScore < m.value.awayScore ? 'away' : null) : null));
</script>

<template>
  <RouterLink :to="`/m/${match.id}`" class="sr" :class="m.status">
    <span class="st">
      <span v-if="m.status === 'live'" class="live-tag"><span class="pulse" />{{ match.real ? 'LIVE' : `${m.minute}'` }}</span>
      <span v-else-if="m.status === 'finished'" class="ft">{{ match.voided ? 'Void' : 'FT' }}</span>
      <span v-else class="num">{{ time }}</span>
    </span>
    <span class="team home" :class="{ win: winner === 'home' }"><span class="nm">{{ match.home }}</span><TeamCrest :name="match.home" :size="22" /></span>
    <span class="score num">
      <template v-if="m.status === 'upcoming'">–</template>
      <template v-else>{{ m.homeScore }}<i>:</i>{{ m.awayScore }}</template>
    </span>
    <span class="team away" :class="{ win: winner === 'away' }"><TeamCrest :name="match.away" :size="22" /><span class="nm">{{ match.away }}</span></span>
  </RouterLink>
</template>

<style scoped>
.sr {
  display: grid;
  grid-template-columns: 64px minmax(0, 1fr) 64px minmax(0, 1fr);
  align-items: center;
  gap: 10px;
  padding: 10px 14px;
  border-top: 1px solid var(--border);
  transition: background 0.15s;
}
.sr:hover {
  background: color-mix(in srgb, var(--surface-2) 60%, transparent);
}
.st {
  font-size: var(--fs-sm);
  font-weight: 700;
  color: var(--muted);
}
.ft {
  font-family: var(--display);
}
.team {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
  font-weight: 600;
  font-size: 14px;
}
.team.home {
  justify-content: flex-end;
  text-align: right;
}
.team.win {
  font-weight: 800;
}
.finished .team:not(.win) {
  color: var(--muted);
}
.nm {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.score {
  justify-self: center;
  min-width: 56px;
  text-align: center;
  padding: 4px 8px;
  border-radius: 8px;
  background: var(--surface-2);
  font-weight: 700;
  font-size: 15px;
}
.score i {
  font-style: normal;
  color: var(--faint);
  margin: 0 3px;
}
.live .score {
  background: var(--violet-soft);
  color: var(--violet);
}
@media (max-width: 480px) {
  .sr {
    grid-template-columns: 44px minmax(0, 1fr) 52px minmax(0, 1fr);
    gap: 6px;
    padding: 10px;
  }
  .team :deep(.crest) {
    display: none;
  }
  .team {
    font-size: 13px;
  }
}
</style>

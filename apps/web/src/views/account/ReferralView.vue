<script setup lang="ts">
import { computed } from 'vue';
import AppIcon from '@/components/AppIcon.vue';
import SkeletonBlock from '@/components/ui/SkeletonBlock.vue';
import { get } from '@/api/client';
import { useAsync } from '@/composables/useAsync';
import { useUi } from '@/stores/ui';
import { formatKES, timeAgo } from '@/utils/format';
import { t } from '@/i18n';

interface Summary {
  code: string; enabled: boolean; rewardKes: number; minDepositKes: number; invited: number; qualified: number; earned: number;
  friends: { phone: string; joinedAt: number; deposited: boolean }[];
}

const ui = useUi();
const { data, loading } = useAsync(() => get<Summary>('/referrals'));
const link = computed(() => (data.value ? `${location.origin}/register?ref=${data.value.code}` : ''));
const message = computed(() =>
  data.value ? t('Join me on EchoStake for live odds, jackpots and instant M-Pesa. Sign up here: {link}', { link: link.value }) : '',
);
const wa = computed(() => `https://wa.me/?text=${encodeURIComponent(message.value)}`);

async function copy() {
  try {
    await navigator.clipboard.writeText(link.value);
    ui.toast(t('Link copied'), 'success');
  } catch {
    ui.toast(t('Could not copy. Press and hold the link to copy it.'), 'error');
  }
}
async function share() {
  if (navigator.share) await navigator.share({ title: 'EchoStake', text: message.value, url: link.value }).catch(() => undefined);
  else copy();
}
</script>

<template>
  <div class="page narrow ref">
    <div class="page-title"><h1>{{ $t('Refer a friend') }}</h1></div>
    <SkeletonBlock v-if="loading" :rows="3" :height="70" />
    <template v-else-if="data">
      <section class="hero card">
        <span class="badge"><AppIcon name="gift" :size="22" /></span>
        <h2>{{ $t('Get {reward} for every friend', { reward: formatKES(data.rewardKes * 100) }) }}</h2>
        <p class="muted">{{ $t('Share your link. When a friend joins and makes a first deposit of {min} or more, you get a {reward} free bet.', { min: formatKES(data.minDepositKes * 100), reward: formatKES(data.rewardKes * 100) }) }}</p>
        <p v-if="!data.enabled" class="alert small">{{ $t('Referral rewards are paused at the moment. Friends can still join with your link.') }}</p>
        <div class="linkbox">
          <code class="num">{{ link }}</code>
          <button class="btn btn-sm" @click="copy"><AppIcon name="layers" :size="15" /> {{ $t('Copy') }}</button>
        </div>
        <div class="acts">
          <a :href="wa" target="_blank" rel="noopener" class="btn wa"><AppIcon name="chat" :size="18" /> {{ $t('Share on WhatsApp') }}</a>
          <button class="btn btn-ghost" @click="share"><AppIcon name="share" :size="18" /> {{ $t('More ways to share') }}</button>
        </div>
        <p class="small muted">{{ $t('Your code') }}: <strong class="num">{{ data.code }}</strong></p>
      </section>

      <section class="stats">
        <div class="stat"><span class="stat-label">{{ $t('Friends joined') }}</span><span class="stat-value num">{{ data.invited }}</span></div>
        <div class="stat"><span class="stat-label">{{ $t('Made a deposit') }}</span><span class="stat-value num">{{ data.qualified }}</span></div>
        <div class="stat"><span class="stat-label">{{ $t('Free bets earned') }}</span><span class="stat-value num up">{{ formatKES(data.earned) }}</span></div>
      </section>

      <section v-if="data.friends.length" class="card">
        <div v-for="(f, i) in data.friends" :key="i" class="frow">
          <span class="num">{{ f.phone }}</span>
          <span class="small muted">{{ $t('joined') }} {{ timeAgo(f.joinedAt) }}</span>
          <span class="status-pill" :class="f.deposited ? 'won' : 'open'">{{ f.deposited ? $t('Reward earned') : $t('Waiting for deposit') }}</span>
        </div>
      </section>
      <p class="small muted">{{ $t('Rewards are for genuine new players aged 18 or over. Accounts created to claim rewards will be closed.') }}</p>
    </template>
  </div>
</template>

<style scoped>
.ref {
  display: flex;
  flex-direction: column;
  gap: 14px;
}
.hero {
  padding: 22px;
  text-align: center;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 10px;
  background: radial-gradient(120% 90% at 50% 0%, var(--coral-soft), transparent 70%), var(--surface);
}
.hero h2 {
  font-family: var(--display);
  font-size: var(--fs-xl);
  margin: 0;
}
.hero p {
  margin: 0;
  max-width: 520px;
}
.badge {
  display: inline-grid;
  place-items: center;
  width: 52px;
  height: 52px;
  border-radius: 16px;
  background: var(--coral);
  color: var(--coral-ink);
}
.linkbox {
  display: flex;
  align-items: center;
  gap: 8px;
  width: 100%;
  max-width: 520px;
  padding: 6px 6px 6px 14px;
  border-radius: var(--pill);
  background: var(--surface-2);
  border: 1px solid var(--border);
}
.linkbox code {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  text-align: left;
  font-size: var(--fs-sm);
}
.acts {
  display: flex;
  flex-wrap: wrap;
  justify-content: center;
  gap: 8px;
}
.acts .btn {
  gap: 8px;
}
.wa {
  background: #25d366;
  color: #06290f;
}
.wa:hover {
  background: #25d366 !important;
  filter: brightness(1.06);
}
.stats {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 10px;
}
.up {
  color: var(--success);
}
.frow {
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto auto;
  align-items: center;
  gap: 10px;
  padding: 10px 14px;
  border-bottom: 1px solid var(--border);
}
@media (max-width: 520px) {
  .stats {
    grid-template-columns: 1fr;
  }
  .frow {
    grid-template-columns: 1fr auto;
  }
  .frow .muted {
    display: none;
  }
}
</style>

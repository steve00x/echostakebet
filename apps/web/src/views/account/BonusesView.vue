<script setup lang="ts">
import { computed } from 'vue';
import AppIcon from '@/components/AppIcon.vue';
import EmptyState from '@/components/ui/EmptyState.vue';
import SkeletonBlock from '@/components/ui/SkeletonBlock.vue';
import { get } from '@/api/client';
import type { FreeBet } from '@/api/types';
import { useAsync } from '@/composables/useAsync';
import { useUi } from '@/stores/ui';
import { dateTime, formatKES } from '@/utils/format';
import { t } from '@/i18n';

const ui = useUi();
const { data, loading } = useAsync(() => get<{ active: FreeBet[]; history: FreeBet[] }>('/bonuses'));
const b = computed(() => ui.config.bonuses);
const kes = (v: number) => formatKES(v * 100);

const offers = computed(() => {
  const c = b.value;
  if (!c) return [];
  const list: { icon: string; title: string; text: string; to?: string; cta?: string }[] = [];
  if (c.welcome.enabled) {
    list.push({
      icon: 'wallet',
      title: t('Welcome bonus'),
      text: t('Make your first deposit of {min} or more and get a free bet worth {pct}% of it, up to {max}.', { min: kes(c.welcome.minDepositKes), pct: Math.round(c.welcome.pct * 100), max: kes(c.welcome.maxKes) }),
      to: '/account/deposit', cta: t('Deposit'),
    });
  }
  if (c.firstBetRefund.enabled) {
    list.push({ icon: 'shield', title: t('First bet refund'), text: t('If your first sports bet loses, we give your stake back as a free bet, up to {max}.', { max: kes(c.firstBetRefund.maxKes) }) });
  }
  if (c.referral.enabled) {
    list.push({ icon: 'users', title: t('Refer a friend'), text: t('Get a {reward} free bet for every friend who joins with your link and deposits {min} or more.', { reward: kes(c.referral.rewardKes), min: kes(c.referral.minDepositKes) }), to: '/account/referrals', cta: t('Invite friends') });
  }
  return list;
});

const statusLabel = (s: FreeBet['status']) => ({ used: t('Used'), expired: t('Expired'), revoked: t('Removed'), active: t('Active') })[s];
</script>

<template>
  <div class="page narrow bonuses">
    <div class="page-title"><h1>{{ $t('Bonuses & free bets') }}</h1></div>

    <SkeletonBlock v-if="loading" :rows="2" :height="80" />
    <template v-else>
      <section v-if="data?.active.length" class="wallet">
        <article v-for="f in data.active" :key="f.id" class="ticket">
          <div class="amt">
            <span class="small">{{ $t('Free bet') }}</span>
            <strong class="num">{{ formatKES(f.amount) }}</strong>
          </div>
          <div class="info">
            <span>{{ f.reason }}</span>
            <span class="small">{{ $t('Min odds') }} {{ f.minOdds.toFixed(2) }} · {{ $t('Use by') }} {{ dateTime(f.expiresAt) }}</span>
          </div>
          <RouterLink to="/" class="btn btn-sm use">{{ $t('Use it') }}</RouterLink>
        </article>
        <p class="small muted how">{{ $t('Add selections to your betslip, then choose the free bet instead of a stake. Free bets pay the winnings only, not the stake.') }}</p>
      </section>
      <div v-else class="card">
        <EmptyState compact icon="gift" :title="$t('No free bets right now')" :text="$t('Free bets you earn from the offers below appear here.')" />
      </div>
    </template>

    <section v-if="offers.length">
      <h2 class="sec">{{ $t('Ways to earn free bets') }}</h2>
      <div class="offers">
        <article v-for="o in offers" :key="o.title" class="card card-pad offer">
          <span class="oi"><AppIcon :name="o.icon" :size="20" /></span>
          <div>
            <strong>{{ o.title }}</strong>
            <p class="small muted">{{ o.text }}</p>
            <RouterLink v-if="o.to" :to="o.to" class="small link">{{ o.cta }} →</RouterLink>
          </div>
        </article>
      </div>
    </section>

    <section v-if="data?.history.length" class="card">
      <h2 class="sec pad">{{ $t('History') }}</h2>
      <div v-for="f in data.history" :key="f.id" class="hrow">
        <div>
          <strong class="num">{{ formatKES(f.amount) }}</strong>
          <span class="small muted"> · {{ f.reason }}</span>
        </div>
        <RouterLink v-if="f.usedBetId" :to="`/mybets/${f.usedBetId}`" class="status-pill">{{ statusLabel(f.status) }} · #{{ f.usedBetId }}</RouterLink>
        <span v-else class="status-pill" :class="f.status === 'expired' ? 'lost' : ''">{{ statusLabel(f.status) }}</span>
      </div>
    </section>

    <p class="small muted terms">{{ $t('Free bets cannot be withdrawn or cashed out and expire on the date shown. One welcome bonus and one first-bet refund per person. Full terms apply.') }}</p>
  </div>
</template>

<style scoped>
.bonuses {
  display: flex;
  flex-direction: column;
  gap: 16px;
}
.wallet {
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.ticket {
  position: relative;
  display: grid;
  grid-template-columns: auto minmax(0, 1fr) auto;
  align-items: center;
  gap: 14px;
  padding: 14px 16px;
  border-radius: var(--r-lg);
  color: #1d1300;
  background: radial-gradient(90% 140% at 100% 0%, #ffe08a, transparent 60%), linear-gradient(120deg, #e0a526, #ffc24b);
  overflow: hidden;
}
.ticket::before,
.ticket::after {
  content: '';
  position: absolute;
  left: 118px;
  width: 16px;
  height: 16px;
  border-radius: 50%;
  background: var(--bg);
}
.ticket::before {
  top: -8px;
}
.ticket::after {
  bottom: -8px;
}
.amt {
  display: flex;
  flex-direction: column;
  width: 100px;
  padding-right: 14px;
  border-right: 2px dashed rgb(0 0 0 / 0.25);
}
.amt strong {
  font-family: var(--display);
  font-size: 22px;
}
.info {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
  font-weight: 700;
}
.info .small {
  font-weight: 600;
  opacity: 0.8;
}
.use {
  background: #1d1300;
  color: #ffe08a;
}
.use:hover {
  background: #1d1300 !important;
}
.how {
  margin: 0;
}
.sec {
  font-size: var(--fs-md);
  margin-bottom: 8px;
}
.sec.pad {
  padding: 12px 14px 0;
}
.offers {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(240px, 1fr));
  gap: 10px;
}
.offer {
  display: flex;
  gap: 12px;
}
.offer p {
  margin: 4px 0 6px;
}
.oi {
  flex: none;
  display: inline-grid;
  place-items: center;
  width: 38px;
  height: 38px;
  border-radius: 12px;
  background: var(--coral-soft);
  color: var(--coral);
}
.link {
  color: var(--coral);
  font-weight: 700;
}
.hrow {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 10px;
  padding: 10px 14px;
  border-top: 1px solid var(--border);
}
.terms {
  margin: 0;
}
@media (max-width: 480px) {
  .ticket {
    grid-template-columns: auto minmax(0, 1fr);
  }
  .use {
    grid-column: 1 / -1;
  }
  .ticket::before,
  .ticket::after {
    display: none;
  }
}
</style>

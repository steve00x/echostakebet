<script setup lang="ts">
import { askConfirm } from '@/utils/dialog';
// EchoStake VIP: a gold crown next to your name, paid monthly from your wallet
// (no automatic renewal). The blue tick is for staff and people the CEO verifies.
// The CEO also manages everyone's badges here.
import { computed, onMounted, ref } from 'vue';
import AppIcon from '@/components/AppIcon.vue';
import UserBadges from '@/components/ui/UserBadges.vue';
import { ApiError, get, post, put } from '@/api/client';
import { useAuth } from '@/stores/auth';
import { useUi } from '@/stores/ui';
import { useBadges } from '@/stores/badges';
import { formatKESExact } from '@/utils/format';
import { t } from '@/i18n';

interface Status { enabled: boolean; price: number; days: number; until: number | null; verified: boolean }
interface Holder { id: number; username: string | null; phone: string; staff: boolean; vipUntil: number | null; verified: boolean }

const auth = useAuth();
const ui = useUi();
const badges = useBadges();
const st = ref<Status | null>(null);
const busy = ref(false);
const isCeo = computed(() => auth.user?.role === 'admin' && (auth.user.adminRole ?? 'ceo') === 'ceo');
const date = (ts: number) => new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'Africa/Nairobi' }).format(ts);
const daysLeft = computed(() => (st.value?.until ? Math.max(0, Math.ceil((st.value.until - Date.now()) / 86_400_000)) : 0));

async function load() {
  try {
    st.value = await get<Status>('/vip');
  } catch {
    /* shown as empty */
  }
}
async function subscribe() {
  if (!st.value) return;
  const msg = st.value.until
    ? t('Add {d} more days of VIP for {p}? It is paid from your wallet.', { d: st.value.days, p: formatKESExact(st.value.price) })
    : t('Join VIP for {d} days for {p}? It is paid from your wallet and does not renew by itself.', { d: st.value.days, p: formatKESExact(st.value.price) });
  if (!await askConfirm(msg)) return;
  busy.value = true;
  try {
    const r = await post<{ until: number; balance: number }>('/vip/subscribe');
    auth.setBalance(r.balance);
    if (auth.user) badges.forget(auth.user.id);
    ui.toast(t('You are VIP until {d} 👑', { d: date(r.until) }), 'success');
    await load();
  } catch (e) {
    ui.toast(e instanceof ApiError ? e.message : t('Could not complete that'), 'error');
  } finally {
    busy.value = false;
  }
}

// ---- CEO: give and remove badges ----
const holders = ref<Holder[]>([]);
const q = ref('');
const found = ref<Holder[]>([]);
async function loadHolders() {
  try {
    holders.value = (await get<{ holders: Holder[] }>('/admin/badges')).holders;
  } catch {
    /* not the CEO */
  }
}
let searchTimer: ReturnType<typeof setTimeout> | undefined;
function search() {
  clearTimeout(searchTimer);
  searchTimer = setTimeout(async () => {
    if (q.value.trim().length < 3) return (found.value = []);
    try {
      found.value = (await get<{ players: Holder[] }>(`/admin/badges/find?q=${encodeURIComponent(q.value.trim())}`)).players;
    } catch {
      found.value = [];
    }
  }, 300);
}
async function setBadge(h: Holder, p: { vipDays?: number; verified?: boolean }) {
  try {
    await put(`/admin/badges/${h.id}`, p);
    badges.forget(h.id);
    ui.toast(t('Badges updated'), 'success');
    await loadHolders();
    if (q.value) search();
  } catch (e) {
    ui.toast(e instanceof ApiError ? e.message : t('Could not save'), 'error');
  }
}
const nameOf = (h: Holder) => h.username ?? h.phone;

onMounted(() => {
  void load();
  if (isCeo.value) void loadHolders();
});
</script>

<template>
  <div class="page vip">
    <section class="hero card">
      <div class="crown-big" aria-hidden="true"><AppIcon name="crown" :size="72" filled class="ei-gold crown-svg" /></div>
      <h1>{{ $t('EchoStake VIP') }}</h1>
      <p class="muted">{{ $t('A gold crown next to your name in chat, pool and friends lists.') }}</p>
      <div v-if="st" class="price">
        <strong class="num">{{ formatKESExact(st.price) }}</strong><span class="muted"> / {{ $t('{d} days', { d: st.days }) }}</span>
      </div>
      <div v-if="st?.until" class="status ok">
        <AppIcon name="check" :size="16" /> {{ $t('VIP until {d}', { d: date(st.until) }) }} · {{ $t('{n} days left', { n: daysLeft }) }}
      </div>
      <button v-if="st?.enabled" class="btn btn-primary btn-lg" :disabled="busy" @click="subscribe">
        {{ st.until ? $t('Add {d} more days', { d: st.days }) : $t('Become VIP') }}
      </button>
      <p v-else-if="st" class="muted small">{{ $t('VIP membership is not available right now.') }}</p>
      <ul class="perks">
        <li><AppIcon name="crown" :size="16" filled class="ei ei-gold" /> {{ $t('Gold crown next to your name') }}</li>
        <li><AppIcon name="sparkle" :size="16" class="ei ei-gold" /> {{ $t('Your name in gold in chats and pool') }}</li>
        <li><AppIcon name="gem" :size="16" class="ei ei-gold" /> {{ $t('A gold ring and crown on your avatar') }}</li>
        <li><AppIcon name="pool" :size="16" class="ei ei-gold" /> {{ $t('The VIP Crown cue and VIP Royal Emerald cloth in Pool') }}</li>
      </ul>
      <ul class="small muted terms">
        <li>{{ $t('Paid from your EchoStake wallet. Top up with M-Pesa first if needed.') }}</li>
        <li>{{ $t('It does not renew by itself: you choose when to extend it.') }}</li>
        <li>{{ $t('VIP is a badge only. It does not change odds, bets or payouts.') }}</li>
      </ul>
    </section>

    <section class="card card-pad legend">
      <h2>{{ $t('Badges') }}</h2>
      <p class="row"><span class="ic gold"><AppIcon name="crown" :size="18" filled class="ei ei-gold" /></span> <span><strong>{{ $t('VIP member') }}</strong> · <span class="muted">{{ $t('players who joined VIP') }}</span></span></p>
      <p class="row"><span class="ic blue"><AppIcon name="check" :size="14" /></span> <span><strong>{{ $t('Verified') }}</strong> · <span class="muted">{{ $t('EchoStake staff and accounts verified by the CEO') }}</span></span></p>
      <p v-if="st?.verified" class="small ok">{{ $t('Your account has the blue tick.') }}</p>
    </section>

    <!-- CEO only -->
    <section v-if="isCeo" class="card card-pad ceo">
      <h2>{{ $t('Manage badges') }} <span class="small muted">· {{ $t('CEO only') }}</span></h2>
      <input v-model="q" class="input" :placeholder="$t('Find a player by username or phone')" @input="search" />
      <div v-for="h in found" :key="`f${h.id}`" class="hrow">
        <span class="hn"><strong>{{ nameOf(h) }}</strong><UserBadges :user-id="h.id" /></span>
        <span class="acts">
          <button class="btn btn-ghost btn-sm" @click="setBadge(h, { vipDays: 30 })"><AppIcon name="crown" :size="14" filled class="ei ei-gold" /> +30 {{ $t('days') }}</button>
          <button v-if="!h.staff" class="btn btn-ghost btn-sm" @click="setBadge(h, { verified: !h.verified })">{{ h.verified ? $t('Remove tick') : $t('Give blue tick') }}</button>
        </span>
      </div>
      <h3 class="small muted">{{ $t('Badge holders') }}</h3>
      <div v-for="h in holders" :key="h.id" class="hrow">
        <span class="hn">
          <strong>{{ nameOf(h) }}</strong><UserBadges :user-id="h.id" />
          <span class="small muted">{{ h.staff ? $t('Staff') : '' }}{{ h.vipUntil ? ` · VIP ${date(h.vipUntil)}` : '' }}</span>
        </span>
        <span class="acts">
          <button v-if="h.vipUntil" class="btn btn-ghost btn-sm" @click="setBadge(h, { vipDays: 0 })">{{ $t('Remove VIP') }}</button>
          <button v-if="h.verified && !h.staff" class="btn btn-ghost btn-sm" @click="setBadge(h, { verified: false })">{{ $t('Remove tick') }}</button>
        </span>
      </div>
    </section>
  </div>
</template>

<style scoped>
.vip {
  max-width: 640px;
  margin: 0 auto;
  display: flex;
  flex-direction: column;
  gap: 16px;
}
.hero {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 10px;
  padding: 28px 20px;
  text-align: center;
  background: radial-gradient(120% 90% at 50% 0%, rgba(214, 180, 106, 0.22), transparent 60%), var(--emerald-grad);
  border-color: rgba(214, 180, 106, 0.45);
}
.crown-big {
  font-size: 54px;
  filter: drop-shadow(0 0 18px rgba(214, 180, 106, 0.6));
}
.hero h1 {
  margin: 0;
  font-family: var(--display);
  letter-spacing: 0.08em;
  background: var(--gold-grad);
  -webkit-background-clip: text;
  background-clip: text;
  color: transparent;
}
.hero p {
  margin: 0;
  max-width: 420px;
}
.price strong {
  font-size: 30px;
  color: #fff;
}
.status {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 6px 12px;
  border-radius: var(--pill);
  background: rgba(57, 221, 160, 0.12);
  color: #39dda0;
  font-weight: 700;
}
.perks {
  margin: 4px 0 0;
  padding: 0;
  list-style: none;
  display: grid;
  gap: 6px;
  text-align: left;
  font-weight: 700;
}
.terms {
  margin: 6px 0 0;
  padding: 0;
  list-style: none;
  display: flex;
  flex-direction: column;
  gap: 3px;
}
.legend h2,
.ceo h2 {
  margin: 0 0 10px;
}
.row {
  display: flex;
  align-items: center;
  gap: 10px;
  margin: 6px 0;
}
.sample {
  display: none;
}
.ic {
  display: grid;
  place-items: center;
  width: 28px;
  height: 28px;
  border-radius: 50%;
  font-size: 15px;
}
.ic.gold {
  background: rgba(214, 180, 106, 0.15);
}
.ic.blue {
  background: #1d9bf0;
  color: #fff;
  font-weight: 900;
}
.ok {
  color: #39dda0;
}
.ceo .input {
  width: 100%;
  margin-bottom: 8px;
}
.hrow {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 8px 0;
  border-bottom: 1px solid var(--border);
}
.hn {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}
.acts {
  display: flex;
  gap: 6px;
}
</style>

<script setup lang="ts">
import LangSwitch from './LangSwitch.vue';
import { computed } from 'vue';
import BrandLogo from '../BrandLogo.vue';
import AppIcon from '../AppIcon.vue';
import { useUi } from '@/stores/ui';
import { usePwaInstall } from '@/composables/usePwaInstall';

const ui = useUi();
const company = computed(() => ui.brand.company || 'EchoStake');
const year = new Date().getFullYear();
const pwa = usePwaInstall();
</script>

<template>
  <footer class="footer">
    <div class="top">
      <div class="about">
        <BrandLogo :size="30" />
        <p class="muted small">
          {{ $t('Sports betting with live odds, jackpots and instant M-Pesa deposits and withdrawals.') }}
        </p>
        <p v-if="ui.brand.supportPhone || ui.brand.supportEmail" class="contact small">
          <a v-if="ui.brand.supportPhone" :href="`tel:${ui.brand.supportPhone.replace(/\s/g, '')}`"><AppIcon name="phone" :size="14" /> {{ ui.brand.supportPhone }}</a>
          <a v-if="ui.brand.supportEmail" :href="`mailto:${ui.brand.supportEmail}`"><AppIcon name="info" :size="14" /> {{ ui.brand.supportEmail }}</a>
        </p>
        <button v-if="pwa.canInstall.value" class="btn btn-ghost btn-sm install" @click="pwa.install()"><AppIcon name="download" :size="16" /> {{ $t('Install the app') }}</button>
      </div>
      <nav class="cols" :aria-label="$t('Footer')">
        <div>
          <strong>{{ $t('Bet') }}</strong>
          <RouterLink to="/sports">{{ $t('Sports') }}</RouterLink>
          <RouterLink to="/live">{{ $t('Live') }}</RouterLink>
          <RouterLink to="/jackpots">{{ $t('Jackpot') }}</RouterLink>
          <RouterLink to="/centre">{{ $t('Scores & stats') }}</RouterLink>
        </div>
        <div>
          <strong>{{ $t('Help') }}</strong>
          <RouterLink to="/help">{{ $t('Help & FAQ') }}</RouterLink>
          <RouterLink to="/legal/rules">{{ $t('Betting rules') }}</RouterLink>
          <RouterLink to="/legal/responsible-gaming">{{ $t('Responsible gaming') }}</RouterLink>
          <RouterLink to="/promotions">{{ $t('Promotions') }}</RouterLink>
        </div>
        <div>
          <strong>{{ $t('Legal') }}</strong>
          <RouterLink to="/legal/terms">{{ $t('Terms & conditions') }}</RouterLink>
          <RouterLink to="/legal/privacy">{{ $t('Privacy policy') }}</RouterLink>
        </div>
      </nav>
    </div>

    <div class="rg">
      <span class="age">18+</span>
      <p class="small">
        {{ $t('Gambling can be addictive. Only bet what you can afford to lose. Set deposit limits or take a break any time from') }}
        <RouterLink to="/account/responsible-gaming">{{ $t('Responsible gaming') }}</RouterLink>.
      </p>
    </div>

    <ul class="trust" :aria-label="$t('Our commitments')">
      <li><span class="tb age-mini">18+</span><span>{{ $t('Adults only') }}</span></li>
      <li><AppIcon name="shield" :size="18" /><span>{{ $t('Responsible gaming tools') }}</span></li>
      <li><span class="tb mpesa">M</span><span>{{ $t('M-Pesa deposits & withdrawals') }}</span></li>
      <li><AppIcon name="lock" :size="18" /><span>{{ $t('Encrypted & secure') }}</span></li>
      <li><AppIcon name="check-circle" :size="18" /><span>{{ $t('Provably fair crash') }}</span></li>
      <li v-if="ui.brand.licence"><AppIcon name="flag" :size="18" /><span>BCLB licence {{ ui.brand.licence }}</span></li>
    </ul>

    <p v-if="ui.testPayments" class="test small" role="note">
      <AppIcon name="info" :size="14" />
      <span>{{ $t('Deposits and withdrawals are simulated, so no real money is moved.') }}</span>
    </p>

    <div class="lang-row"><span class="small muted">Language / Lugha</span><LangSwitch full /></div>

    <p class="legal muted small">
      © {{ year }} {{ company }}<template v-if="ui.brand.licence"> · Licensed by the Betting Control and Licensing Board of Kenya, licence no. {{ ui.brand.licence }}</template><template v-if="ui.brand.address"> · {{ ui.brand.address }}</template>
    </p>
  </footer>
</template>

<style scoped>
.lang-row {
  display: flex;
  align-items: center;
  gap: 12px;
}
.footer {
  margin-top: 36px;
  padding: 24px 4px 12px;
  border-top: 1px solid var(--border);
  display: flex;
  flex-direction: column;
  gap: 18px;
}
.top {
  display: grid;
  grid-template-columns: minmax(0, 1.2fr) minmax(0, 2fr);
  gap: 24px;
}
.about p {
  margin: 10px 0 0;
  max-width: 340px;
}
.contact {
  display: flex;
  flex-wrap: wrap;
  gap: 6px 16px;
}
.contact a {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  color: var(--text);
  font-weight: 600;
}
.install {
  margin-top: 12px;
}
.cols {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 16px;
}
.cols div {
  display: flex;
  flex-direction: column;
  gap: 8px;
  font-size: var(--fs-sm);
}
.cols strong {
  font-size: var(--fs-xs);
  letter-spacing: 0.08em;
  text-transform: uppercase;
  color: var(--faint);
}
.cols a {
  color: var(--muted);
  font-weight: 600;
}
.cols a:hover {
  color: var(--coral);
}
.rg {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 12px 14px;
  border-radius: var(--r);
  background: var(--surface);
  border: 1px solid var(--border);
}
.rg p {
  margin: 0;
  color: var(--muted);
}
.rg a {
  color: var(--coral);
  font-weight: 700;
}
.age {
  display: inline-grid;
  place-items: center;
  flex: none;
  width: 38px;
  height: 38px;
  border-radius: 50%;
  border: 2px solid var(--danger);
  color: var(--danger);
  font-family: var(--display);
  font-weight: 700;
}
.test {
  display: flex;
  align-items: center;
  gap: 8px;
  margin: 0;
  padding: 10px 14px;
  border-radius: var(--r);
  background: color-mix(in srgb, var(--warn) 10%, var(--surface));
  border: 1px solid color-mix(in srgb, var(--warn) 35%, transparent);
}
.legal {
  margin: 0;
}
.trust {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}
.trust li {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  padding: 7px 12px 7px 8px;
  border-radius: var(--pill);
  border: 1px solid var(--border);
  background: var(--surface);
  color: var(--muted);
  font-size: var(--fs-xs);
  font-weight: 700;
}
.trust li > :first-child {
  color: var(--text);
}
.tb {
  display: inline-grid;
  place-items: center;
  width: 22px;
  height: 22px;
  border-radius: 50%;
  font-size: 9px;
  font-weight: 800;
  font-family: var(--display);
}
.trust .age-mini {
  border: 1.5px solid var(--danger);
  color: var(--danger);
}
.trust .mpesa {
  background: #4caf50;
  color: #fff;
  font-size: 12px;
}
@media (max-width: 760px) {
  .top {
    grid-template-columns: 1fr;
  }
}
@media (max-width: 420px) {
  .cols {
    grid-template-columns: 1fr 1fr;
  }
}
</style>

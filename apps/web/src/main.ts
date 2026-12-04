import { createApp } from 'vue';
import { createPinia } from 'pinia';
import '@fontsource/manrope/400.css';
import '@fontsource/manrope/500.css';
import '@fontsource/manrope/600.css';
import '@fontsource/manrope/700.css';
import '@fontsource/manrope/800.css';
import '@fontsource/space-grotesk/500.css';
import '@fontsource/space-grotesk/600.css';
import '@fontsource/space-grotesk/700.css';
import './styles/main.css';
import App from './App.vue';
import { router } from './router';
import { useAuth } from './stores/auth';
import { registerServiceWorker } from './composables/usePwaInstall';
import { t } from './i18n';

const pinia = createPinia();
const app = createApp(App).use(pinia);
// Restore the session straight away (in parallel with loading the first page).
void useAuth(pinia).init();
app.use(router);
app.config.globalProperties.$t = t;
app.mount('#app');

// Installed app: keep the opening screen up briefly so it doesn't flash, then fade it out.
const splash = document.getElementById('splash');
if (splash) {
  const wait = Math.max(0, 900 - performance.now());
  setTimeout(() => {
    splash.classList.add('gone');
    setTimeout(() => splash.remove(), 400);
  }, wait);
}
registerServiceWorker();

// After a new release, a page left open still runs the old code and can't load
// files that no longer exist. Reload once to pick up the new version.
function reloadForNewVersion() {
  try {
    const last = Number(sessionStorage.getItem('es.reloaded') ?? 0);
    if (Date.now() - last < 30_000) return; // never loop
    sessionStorage.setItem('es.reloaded', String(Date.now()));
  } catch {
    /* storage blocked: reload anyway */
  }
  location.reload();
}
window.addEventListener('vite:preloadError', (e) => {
  e.preventDefault();
  reloadForNewVersion();
});
router.onError((err) => {
  if (/dynamically imported module|Importing a module script failed|Failed to fetch/i.test(String((err as Error)?.message ?? err))) reloadForNewVersion();
});
// Check for a new version when the app comes back to the foreground.
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible') navigator.serviceWorker?.getRegistration().then((r) => r?.update()).catch(() => {});
});

// Tabs open instantly: once the app is up and idle, fetch the main screens'
// code in the background, one at a time so the player's own taps go first.
// Skipped when the phone asks to save data.
const WARM = ['sports', 'sport', 'live', 'match', 'betslip', 'mybets', 'games', 'crash', 'casino', 'account', 'deposit', 'withdraw', 'virtuals', 'search'];
function warmTabs() {
  const conn = (navigator as Navigator & { connection?: { saveData?: boolean } }).connection;
  if (conn?.saveData) return;
  const loaders = WARM.map((n) => router.getRoutes().find((r) => r.name === n)?.components?.default)
    .filter((c): c is () => Promise<unknown> => typeof c === 'function');
  const next = () => {
    const load = loaders.shift();
    if (!load) return;
    load().catch(() => undefined).finally(() => setTimeout(next, 150));
  };
  next();
}
const idle = (window as Window & { requestIdleCallback?: (cb: () => void, o?: { timeout: number }) => void }).requestIdleCallback;
router.isReady().then(() => setTimeout(() => (idle ? idle(warmTabs, { timeout: 4000 }) : warmTabs()), 2500));

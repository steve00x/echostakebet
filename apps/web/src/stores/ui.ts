import { defineStore } from 'pinia';
import { computed, ref } from 'vue';
import { get } from '@/api/client';
import type { PublicConfig, SportNode } from '@/api/types';
import { save } from '@/utils/storage';

export type ThemePref = 'dark' | 'light' | 'auto';

export interface Toast {
  id: number;
  kind: 'info' | 'success' | 'error';
  message: string;
}

const DEFAULT_CONFIG: PublicConfig = {
  tax: { excise: 0.125, wht: 0.2 },
  stake: { min: 10, max: 100_000, maxSelections: 30, maxPayout: 100_000_000 },
  payments: { depositMinKes: 10, depositMaxKes: 250_000, withdrawMinKes: 50, withdrawMaxKes: 150_000, simulated: true },
  crash: { minStakeKes: 10, maxStakeKes: 20_000, minAuto: 1.01, maxAuto: 1000 },
  features: { sportsbook: false, betting: true, crash: true, registrations: true },
  announcement: null,
  testMode: { payments: true, sms: true },
  brand: { company: '', licence: '', supportPhone: '', supportEmail: '', whatsapp: '', address: '' },
};

export const useUi = defineStore('ui', () => {
  // theme-init.js has already applied the saved theme to <html> before paint.
  // themePref is what the player chose; "auto" follows the phone's light / dark setting.
  const savedPref = typeof localStorage !== 'undefined' ? (() => { try { return localStorage.getItem('echostake-theme'); } catch { return null; } })() : null;
  const themePref = ref<ThemePref>(savedPref === 'auto' || savedPref === 'light' || savedPref === 'dark' ? savedPref : 'dark');
  const theme = ref<'dark' | 'light'>(
    typeof document !== 'undefined' && document.documentElement.dataset.theme === 'light' ? 'light' : 'dark',
  );
  const systemLight = typeof window !== 'undefined' && window.matchMedia ? window.matchMedia('(prefers-color-scheme: light)') : null;
  systemLight?.addEventListener?.('change', () => {
    if (themePref.value === 'auto') setTheme('auto', false);
  });
  const walletOpen = ref(false);
  const toasts = ref<Toast[]>([]);
  const menuOpen = ref(false);
  const slipOpen = ref(false);
  const chatOpen = ref(false);
  const config = ref<PublicConfig>(DEFAULT_CONFIG);
  const sports = ref<SportNode[]>([]);
  let toastId = 0;

  function applyTheme() {
    document.documentElement.dataset.theme = theme.value;
    document.querySelector('meta[name="theme-color"]')?.setAttribute('content', theme.value === 'dark' ? '#0f0c17' : '#f6f4fa');
  }

  function setTheme(pref: ThemePref, persist = true) {
    themePref.value = pref;
    theme.value = pref === 'auto' ? (systemLight?.matches ? 'light' : 'dark') : pref;
    if (persist) save('echostake-theme', pref);
    applyTheme();
  }

  /** Dark, then light, then follow the phone. */
  function toggleTheme() {
    setTheme(themePref.value === 'dark' ? 'light' : themePref.value === 'light' ? 'auto' : 'dark');
  }

  function toast(message: string, kind: Toast['kind'] = 'info', ms = 3500) {
    const id = ++toastId;
    toasts.value.push({ id, kind, message });
    setTimeout(() => dismiss(id), ms);
  }

  function dismiss(id: number) {
    toasts.value = toasts.value.filter((t) => t.id !== id);
  }

  let configLoad: Promise<void> | null = null;
  async function loadConfig() {
    configLoad = (async () => {
      try {
        config.value = await get<PublicConfig>('/config');
      } catch {
        /* keep defaults */
      }
    })();
    return configLoad;
  }
  /** Waits for the first /config (the router needs it to know whether the sportsbook is on). */
  const whenConfig = () => configLoad ?? loadConfig();
  /** The betting part of the site, switched by an admin. */
  const sportsbook = computed(() => config.value.features.sportsbook === true);

  async function loadSports() {
    try {
      sports.value = (await get<{ sports: SportNode[] }>('/sports')).sports;
    } catch {
      /* retried on next interval */
    }
  }

  /** True while money movements are simulated: the UI must say so (honest labelling). */
  // Until /config loads, assume nothing: no "simulated" note flashes on a real setup.
  const testPayments = computed(() => config.value.testMode?.payments ?? false);
  const realData = computed(() => config.value.dataSource === 'oddsapi');
  const brand = computed(() => config.value.brand ?? DEFAULT_CONFIG.brand!);

  return { theme, themePref, walletOpen, setTheme, toasts, menuOpen, slipOpen, chatOpen, config, sports, testPayments, realData, brand, applyTheme, toggleTheme, toast, dismiss, loadConfig, whenConfig, sportsbook, loadSports };
});

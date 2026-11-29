import { defineStore } from 'pinia';
import { ref } from 'vue';
import { get } from '@/api/client';
import type { PublicConfig, SportNode } from '@/api/types';
import { save } from '@/utils/storage';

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
  features: { betting: true, crash: true, registrations: true },
  announcement: null,
};

export const useUi = defineStore('ui', () => {
  // theme-init.js has already applied the saved theme to <html> before paint.
  const theme = ref<'dark' | 'light'>(
    typeof document !== 'undefined' && document.documentElement.dataset.theme === 'light' ? 'light' : 'dark',
  );
  const toasts = ref<Toast[]>([]);
  const menuOpen = ref(false);
  const slipOpen = ref(false);
  const config = ref<PublicConfig>(DEFAULT_CONFIG);
  const sports = ref<SportNode[]>([]);
  let toastId = 0;

  function applyTheme() {
    document.documentElement.dataset.theme = theme.value;
    document.querySelector('meta[name="theme-color"]')?.setAttribute('content', theme.value === 'dark' ? '#0f0c17' : '#f6f4fa');
  }

  function toggleTheme() {
    theme.value = theme.value === 'dark' ? 'light' : 'dark';
    save('echostake-theme', theme.value);
    applyTheme();
  }

  function toast(message: string, kind: Toast['kind'] = 'info', ms = 3500) {
    const id = ++toastId;
    toasts.value.push({ id, kind, message });
    setTimeout(() => dismiss(id), ms);
  }

  function dismiss(id: number) {
    toasts.value = toasts.value.filter((t) => t.id !== id);
  }

  async function loadConfig() {
    try {
      config.value = await get<PublicConfig>('/config');
    } catch {
      /* keep defaults */
    }
  }

  async function loadSports() {
    try {
      sports.value = (await get<{ sports: SportNode[] }>('/sports')).sports;
    } catch {
      /* retried on next interval */
    }
  }

  return { theme, toasts, menuOpen, slipOpen, config, sports, applyTheme, toggleTheme, toast, dismiss, loadConfig, loadSports };
});

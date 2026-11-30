// Install-as-app support. Chrome/Android fire `beforeinstallprompt`; we keep
// the event so an "Install app" button can show the native prompt later.
import { computed, ref } from 'vue';

interface InstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>;
}

const deferred = ref<InstallPromptEvent | null>(null);
const installed = ref(
  typeof window !== 'undefined' && (window.matchMedia?.('(display-mode: standalone)').matches || (navigator as { standalone?: boolean }).standalone === true),
);

if (typeof window !== 'undefined') {
  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    deferred.value = e as InstallPromptEvent;
  });
  window.addEventListener('appinstalled', () => {
    installed.value = true;
    deferred.value = null;
  });
}

export function registerServiceWorker() {
  if (!import.meta.env.PROD || typeof navigator === 'undefined' || !('serviceWorker' in navigator)) return;
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('/sw.js').catch(() => {
      /* the site works without it */
    });
  });
}

export function usePwaInstall() {
  const canInstall = computed(() => !!deferred.value && !installed.value);
  const isIos = typeof navigator !== 'undefined' && /iphone|ipad|ipod/i.test(navigator.userAgent);
  async function install() {
    const e = deferred.value;
    if (!e) return false;
    await e.prompt();
    const { outcome } = await e.userChoice;
    deferred.value = null;
    return outcome === 'accepted';
  }
  return { canInstall, installed, isIos, install };
}

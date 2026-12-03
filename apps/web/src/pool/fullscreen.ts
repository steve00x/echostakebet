// Full screen for pool games. The game view already covers the whole app; this
// also hides the phone's status bar and the browser's address bar using the
// Fullscreen API. Browsers only allow that after a tap, so the first tap in the
// game turns it on (unless the player switched it off with the button).
import { onBeforeUnmount, onMounted, ref } from 'vue';
import { load, save } from '@/utils/storage';

export function useGameFullscreen() {
  const root = document.documentElement;
  const supported = typeof root.requestFullscreen === 'function';
  const active = ref(!!document.fullscreenElement);
  /** The player's choice (remembered). */
  const want = ref<boolean>(load<boolean>('es.pool.fullscreen', true));
  /** Left full screen with the back button / Esc: don't force it back in this game. */
  let dismissed = false;
  let leaving = false;

  async function enter() {
    if (!supported || document.fullscreenElement) return;
    try {
      await root.requestFullscreen({ navigationUI: 'hide' });
    } catch {
      /* not allowed here (e.g. iPhone Safari): the game still fills the page */
    }
  }
  async function exit() {
    if (!document.fullscreenElement) return;
    leaving = true;
    try {
      await document.exitFullscreen();
    } catch {
      /* already out */
    }
  }
  function toggle() {
    if (active.value) {
      want.value = false;
      void exit();
    } else {
      want.value = true;
      dismissed = false;
      void enter();
    }
    save('es.pool.fullscreen', want.value);
  }

  const onChange = () => {
    const now = !!document.fullscreenElement;
    if (active.value && !now && !leaving) dismissed = true;
    leaving = false;
    active.value = now;
  };
  const onTap = () => {
    if (want.value && !dismissed && !document.fullscreenElement) void enter();
  };

  onMounted(() => {
    document.addEventListener('fullscreenchange', onChange);
    window.addEventListener('pointerdown', onTap, { capture: true });
  });
  onBeforeUnmount(() => {
    document.removeEventListener('fullscreenchange', onChange);
    window.removeEventListener('pointerdown', onTap, { capture: true });
    void exit();
  });

  return { supported, active, toggle };
}

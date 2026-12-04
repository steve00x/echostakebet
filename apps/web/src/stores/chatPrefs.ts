// Your chat look (wallpaper) and VIP status, from the chat status. Shared by every chat screen.
import { defineStore } from 'pinia';
import { ref } from 'vue';
import { ApiError, get, put } from '@/api/client';
import { useUi } from './ui';
import { t } from '@/i18n';
import { DEFAULT_WALLPAPER } from '@shared/wallpapers';

export const useChatPrefs = defineStore('chatPrefs', () => {
  const wallpaper = ref(DEFAULT_WALLPAPER);
  const vip = ref(false);
  let loaded = false;
  async function load(force = false) {
    if (loaded && !force) return;
    try {
      const s = await get<{ wallpaper: string; vip: boolean }>('/chat/status');
      wallpaper.value = s.wallpaper;
      vip.value = s.vip;
      loaded = true;
    } catch {
      /* keep the default */
    }
  }
  async function setWallpaper(key: string) {
    const before = wallpaper.value;
    wallpaper.value = key;
    try {
      const s = await put<{ wallpaper: string; vip: boolean }>('/chat/wallpaper', { key });
      wallpaper.value = s.wallpaper;
      vip.value = s.vip;
    } catch (e) {
      wallpaper.value = before;
      useUi().toast(e instanceof ApiError ? e.message : t('Could not save'), 'error');
    }
  }
  return { wallpaper, vip, load, setWallpaper };
});

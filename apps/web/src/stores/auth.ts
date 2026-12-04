import { defineStore } from 'pinia';
import { computed, ref, watch } from 'vue';
import { blobUrl, get, onSessionExpired, post, refreshSession, setAccessToken, takeRefreshedUser } from '@/api/client';
import type { User } from '@/api/types';

interface SessionResponse {
  accessToken: string;
  user: User;
}

export const useAuth = defineStore('auth', () => {
  const user = ref<User | null>(null);
  /** The player's own uploaded photo as a local image URL (only ever shown to them). */
  const photo = ref<string | null>(null);
  watch(
    () => (user.value?.photoAt ? `${user.value.id}:${user.value.photoAt}` : null),
    async (k) => {
      const old = photo.value;
      photo.value = k ? await blobUrl('/me/photo') : null;
      if (old) URL.revokeObjectURL(old);
    },
  );
  const ready = ref(false);
  const loggedIn = computed(() => user.value !== null);

  onSessionExpired(() => {
    user.value = null;
  });

  function startSession(s: SessionResponse) {
    setAccessToken(s.accessToken);
    user.value = s.user;
  }

  // Restoring the session on start-up: one request (the refresh answer includes the
  // account), shared by everyone who asks while it's running.
  let starting: Promise<void> | null = null;
  function init() {
    starting ??= (async () => {
      if (await refreshSession()) {
        const u = takeRefreshedUser<User>();
        try {
          user.value = u ?? (await get<{ user: User }>('/me')).user;
        } catch {
          user.value = null;
        }
      }
      ready.value = true;
    })();
    return starting;
  }

  /** Returns an mfaToken when the account uses two-step login; the code goes to completeMfa(). */
  async function login(phone: string, password: string, remember = true): Promise<string | null> {
    const r = await post<SessionResponse | { mfaRequired: true; mfaToken: string }>('/auth/login', { phone, password, remember });
    if ('mfaToken' in r) return r.mfaToken;
    startSession(r);
    return null;
  }

  async function completeMfa(mfaToken: string, code: string) {
    startSession(await post<SessionResponse>('/auth/mfa', { mfaToken, code }));
  }

  async function register(phone: string, password: string, ref?: string | null) {
    return post<{ phone: string; devCode?: string }>('/auth/register', { phone, password, acceptTerms: true, confirmAge: true, ...(ref ? { ref } : {}) });
  }

  async function verify(phone: string, code: string) {
    startSession(await post<SessionResponse>('/auth/verify', { phone, code }));
  }

  async function logout() {
    try {
      await post('/auth/logout');
    } finally {
      setAccessToken(null);
      user.value = null;
    }
  }

  async function refreshMe() {
    if (!user.value) return;
    try {
      user.value = (await get<{ user: User }>('/me')).user;
    } catch {
      /* handled by session expiry */
    }
  }

  function setBalance(cents: number) {
    if (user.value) user.value = { ...user.value, balance: cents };
  }

  function setUser(u: User) {
    user.value = u;
  }

  return { user, photo, ready, loggedIn, init, login, completeMfa, register, verify, logout, refreshMe, setBalance, setUser };
});

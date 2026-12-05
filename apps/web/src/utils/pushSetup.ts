// Turning on phone alerts (Web Push) for this device, shared by the Alerts page
// and the in-app prompt. Also keeps an already-allowed device signed up.
import { reactive } from 'vue';
import { get, post } from '@/api/client';
import { load, save } from '@/utils/storage';

export const pushSupported = typeof window !== 'undefined' && 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
const isIos = typeof navigator !== 'undefined' && /iphone|ipad|ipod/i.test(navigator.userAgent);
const standalone = typeof window !== 'undefined' && (window.matchMedia?.('(display-mode: standalone)').matches || (navigator as unknown as { standalone?: boolean }).standalone === true);
/** iPhones only allow alerts for apps added to the home screen. */
export const canAsk = pushSupported && (!isIos || standalone);

async function registration() {
  return (await navigator.serviceWorker.getRegistration()) ?? (await navigator.serviceWorker.register('/sw.js'));
}
const keyBytes = (b64: string) => {
  const s = (b64 + '='.repeat((4 - (b64.length % 4)) % 4)).replace(/-/g, '+').replace(/_/g, '/');
  return Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
};

/** Sign this device up for alerts (permission must already be granted). */
async function subscribe(): Promise<number> {
  const { publicKey } = await get<{ publicKey: string }>('/alerts');
  const reg = await registration();
  await navigator.serviceWorker.ready;
  const key = keyBytes(publicKey);
  let sub = await reg.pushManager.getSubscription();
  // Signed up earlier with a different key (e.g. before a server change): sign up again.
  const old = sub?.options.applicationServerKey;
  if (sub && old && (old.byteLength !== key.byteLength || !new Uint8Array(old).every((b, i) => b === key[i]))) {
    await sub.unsubscribe();
    sub = null;
  }
  sub ??= await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key });
  return (await post<{ devices: number }>('/push/subscribe', sub.toJSON())).devices;
}

/**
 * Show a notification from the phone itself. Android only lists an app's
 * notification categories (where "Pop on screen" is switched on) after it has
 * shown one, so we show this right after alerts are allowed.
 */
export async function showTestAlert(title: string, body: string) {
  if (!pushSupported || Notification.permission !== 'granted') return false;
  const reg = await registration();
  await navigator.serviceWorker.ready;
  await reg.showNotification(title, { body, icon: '/icon-192.png', badge: '/icon-192.png', tag: 'es-test', vibrate: [200, 100, 200], data: { url: '/account/alerts' } } as NotificationOptions);
  return true;
}

/** Ask the phone for permission, then sign this device up. */
export async function enablePush(): Promise<{ result: 'on' | 'blocked' | 'unsupported'; devices?: number }> {
  if (!pushSupported) return { result: 'unsupported' };
  const perm = await Notification.requestPermission();
  if (perm !== 'granted') return { result: 'blocked' };
  return { result: 'on', devices: await subscribe() };
}

/** Already allowed: quietly make sure this device is still signed up (subscriptions can lapse). */
export async function keepSubscribed() {
  if (!pushSupported || Notification.permission !== 'granted') return;
  try {
    await subscribe();
  } catch {
    /* try again next time */
  }
}

// ---- The in-app prompt (shared state) ----
const SNOOZE_KEY = 'es.notify.snooze';
const TIP_KEY = 'es.notify.popTipShown';
export const notifyPrompt = reactive({ open: false, reason: '' as '' | 'chat' | 'call', tip: false });
/** Show the "allow notifications" prompt if it makes sense now. */
export function askForNotifications(reason: 'chat' | 'call') {
  if (!canAsk || Notification.permission !== 'default') return;
  if (reason !== 'call' && Date.now() < Number(load<number>(SNOOZE_KEY, 0))) return;
  notifyPrompt.reason = reason;
  notifyPrompt.open = true;
}
export function snoozePrompt() {
  notifyPrompt.open = false;
  save(SNOOZE_KEY, Date.now() + 7 * 86_400_000);
}
/** After allowing: show the "pop on screen" tip once. */
export function maybeShowPopTip() {
  if (load<boolean>(TIP_KEY, false)) return;
  save(TIP_KEY, true);
  notifyPrompt.tip = true;
}

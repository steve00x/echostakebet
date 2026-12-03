// Chat photos and voice notes need the login token, so they are fetched as
// files and shown from local object URLs. Each one is fetched once per visit.
import { blobUrl } from '@/api/client';

const cache = new Map<string, Promise<string | null>>();
export function mediaUrl(path: string): Promise<string | null> {
  let p = cache.get(path);
  if (!p) {
    p = blobUrl(path).then((u) => {
      if (!u) cache.delete(path); // let a later look try again
      return u;
    });
    cache.set(path, p);
  }
  return p;
}

/** Shrinks a photo to at most `max` px on its longest side, as JPEG under `limit` bytes. */
export async function shrinkPhoto(file: File, max = 1280, limit = 550 * 1024): Promise<{ data: string; width: number; height: number }> {
  const bmp = await createImageBitmap(file);
  const scale = Math.min(1, max / Math.max(bmp.width, bmp.height));
  const width = Math.max(1, Math.round(bmp.width * scale));
  const height = Math.max(1, Math.round(bmp.height * scale));
  const canvas = Object.assign(document.createElement('canvas'), { width, height });
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = '#fff'; // transparent PNGs get a white background, not black
  ctx.fillRect(0, 0, width, height);
  ctx.drawImage(bmp, 0, 0, width, height);
  bmp.close();
  for (const q of [0.82, 0.7, 0.55, 0.4]) {
    const data = canvas.toDataURL('image/jpeg', q);
    if ((data.length - 23) * 0.75 < limit) return { data, width, height };
  }
  throw new Error('too-big');
}

export const blobToDataUrl = (b: Blob) =>
  new Promise<string>((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result));
    r.onerror = () => reject(r.error);
    r.readAsDataURL(b);
  });

/** The recording format this phone supports (Android: WebM/Opus, iPhone: MP4/AAC). */
export function recordingType(): string | undefined {
  if (typeof MediaRecorder === 'undefined') return undefined;
  return ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4', 'audio/ogg;codecs=opus'].find((t) => MediaRecorder.isTypeSupported?.(t));
}

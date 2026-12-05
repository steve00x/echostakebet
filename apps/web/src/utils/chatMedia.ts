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

// ---------- Video clips ----------
export const VIDEO_MAX_S = 30;
const VIDEO_MAX_BYTES = 8.6 * 1024 * 1024; // under the server's 9 MB
const blobToData = (b: Blob) =>
  new Promise<string>((res, rej) => {
    const r = new FileReader();
    r.onload = () => res(String(r.result));
    r.onerror = () => rej(r.error);
    r.readAsDataURL(b);
  });

/**
 * Gets a video ready to send: checks it's at most 30 seconds, and if the file is
 * too big (phone videos often are), re-encodes it on the phone at about 640p and
 * a modest bitrate. That takes about as long as the clip; onProgress gets 0..1.
 */
export async function prepareVideo(file: File, onProgress?: (k: number) => void): Promise<{ data: string; width: number; height: number; durationMs: number }> {
  const src = URL.createObjectURL(file);
  const v = document.createElement('video');
  v.src = src;
  v.muted = true;
  v.playsInline = true;
  v.preload = 'auto';
  try {
    await new Promise<void>((res, rej) => {
      v.onloadedmetadata = () => res();
      v.onerror = () => rej(new Error('UNREADABLE'));
    });
    const duration = v.duration;
    if (!Number.isFinite(duration) || duration <= 0) throw new Error('UNREADABLE');
    if (duration > VIDEO_MAX_S + 0.5) throw new Error('TOO_LONG');
    const width = v.videoWidth || 480;
    const height = v.videoHeight || 640;
    const okType = /video\/(mp4|webm)/.test(file.type);
    if (okType && file.size <= VIDEO_MAX_BYTES) {
      onProgress?.(1);
      return { data: await blobToData(file), width, height, durationMs: Math.round(duration * 1000) };
    }
    // Re-encode: draw the frames onto a smaller canvas and record it (with the sound).
    const cap = (v as HTMLVideoElement & { captureStream?: () => MediaStream }).captureStream;
    if (typeof MediaRecorder === 'undefined' || !cap) throw new Error('TOO_BIG');
    const scale = Math.min(1, 640 / Math.max(width, height));
    const cw = Math.max(2, Math.round((width * scale) / 2) * 2);
    const ch = Math.max(2, Math.round((height * scale) / 2) * 2);
    const canvas = Object.assign(document.createElement('canvas'), { width: cw, height: ch });
    const g = canvas.getContext('2d')!;
    const out = canvas.captureStream(24);
    const audio = cap.call(v).getAudioTracks()[0];
    if (audio) out.addTrack(audio);
    const type = ['video/webm;codecs=vp8,opus', 'video/webm;codecs=vp9,opus', 'video/webm'].find((m) => MediaRecorder.isTypeSupported(m)) ?? 'video/webm';
    const rec = new MediaRecorder(out, { mimeType: type, videoBitsPerSecond: 900_000, audioBitsPerSecond: 64_000 });
    const chunks: Blob[] = [];
    rec.ondataavailable = (e) => e.data.size && chunks.push(e.data);
    const done = new Promise<void>((res) => (rec.onstop = () => res()));
    let raf = 0;
    const draw = () => {
      g.drawImage(v, 0, 0, cw, ch);
      onProgress?.(Math.min(0.99, v.currentTime / duration));
      if (!v.ended) raf = requestAnimationFrame(draw);
    };
    v.currentTime = 0;
    rec.start(1000);
    await v.play();
    draw();
    await new Promise<void>((res) => (v.onended = () => res()));
    cancelAnimationFrame(raf);
    rec.stop();
    await done;
    const blob = new Blob(chunks, { type: 'video/webm' });
    if (blob.size > VIDEO_MAX_BYTES) throw new Error('TOO_BIG');
    onProgress?.(1);
    return { data: await blobToData(blob), width: cw, height: ch, durationMs: Math.round(duration * 1000) };
  } finally {
    v.pause();
    URL.revokeObjectURL(src);
  }
}

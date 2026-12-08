// Group voice calls (up to 4 people). Each phone connects directly to each of
// the others (WebRTC): the person joining calls everyone already in the call,
// and the server only passes connection messages between people who are both
// in it. Calls are never recorded.
import { defineStore } from 'pinia';
import { computed, ref } from 'vue';
import { ApiError, get, post } from '@/api/client';
import { useLive } from './live';
import { useAuth } from './auth';
import { useUi } from './ui';
import { useCalls } from './calls';
import { t } from '@/i18n';
import { blip, connectedTone, endedTone, makeRinger } from '@/utils/callTones';

export interface GroupCallPerson { id: number; username: string; avatar: string; state: 'joined' | 'ringing' }
export interface GroupCallDTO {
  id: number; conversationId: number; group: string; status: 'active' | 'ended';
  startedBy: { id: number; username: string; avatar: string }; startedAt: number; endedAt: number | null; max: number;
  people: GroupCallPerson[];
}
type Joined = { call: GroupCallDTO; ice: RTCIceServer[]; peers: number[] };
type Phase = 'idle' | 'incoming' | 'joining' | 'active' | 'ended';
type Link = 'connecting' | 'connected' | 'failed';
interface Peer { pc: RTCPeerConnection; audio: HTMLAudioElement; remoteSet: boolean; meter?: () => number }

/** How often a phone in the call checks in (the server drops phones quiet for 45 s). */
const PING_MS = 15_000;

export const useGroupCalls = defineStore('groupCalls', () => {
  const auth = useAuth();
  const ui = useUi();
  const phase = ref<Phase>('idle');
  const call = ref<GroupCallDTO | null>(null);
  const muted = ref(false);
  const joinedAt = ref<number | null>(null);
  const now = ref(Date.now());
  const endedText = ref('');
  /** How the connection to each person is doing. */
  const links = ref<Record<number, Link>>({});
  /** Who is talking right now (a ring lights up around them). */
  const speaking = ref<number[]>([]);
  let ice: RTCIceServer[] = [];
  let mic: MediaStream | null = null;
  const peers = new Map<number, Peer>();
  const pendingIce = new Map<number, RTCIceCandidateInit[]>();
  let queue: { from: number; data: unknown }[] = [];
  let clock: ReturnType<typeof setInterval> | undefined;
  let pinger: ReturnType<typeof setInterval> | undefined;
  let meterTimer: ReturnType<typeof setInterval> | undefined;
  let actx: AudioContext | null = null;
  let myMeter: (() => number) | null = null;
  let anyConnected = false;
  let wired = false;
  const ring = makeRinger();

  const me = computed(() => auth.user?.id ?? 0);
  const busy = computed(() => phase.value !== 'idle' && phase.value !== 'ended');
  const inCall = computed(() => call.value?.people.filter((p) => p.state === 'joined') ?? []);
  const ringingCount = computed(() => call.value?.people.filter((p) => p.state === 'ringing').length ?? 0);
  const seconds = computed(() => (joinedAt.value ? Math.max(0, Math.floor((now.value - joinedAt.value) / 1000)) : 0));
  const timer = computed(() => `${Math.floor(seconds.value / 60)}:${String(seconds.value % 60).padStart(2, '0')}`);

  function send(to: number, data: unknown) {
    if (call.value) useLive().socket()?.emit('gcall:signal', { callId: call.value.id, to, data });
  }

  /** Listen for group calls (once, after login). */
  function init() {
    if (wired || !auth.loggedIn) return;
    const s = useLive().connect();
    wired = true;
    s.on('gcall:incoming', (c: GroupCallDTO) => {
      const one = useCalls();
      if (busy.value || (one.phase !== 'idle' && one.phase !== 'ended')) return;
      call.value = c;
      phase.value = 'incoming';
      ring(true);
    });
    s.on('gcall:update', (c: GroupCallDTO) => {
      if (call.value?.id !== c.id) return;
      const before = new Set(inCall.value.map((p) => p.id));
      call.value = c;
      if (phase.value !== 'active') return;
      const after = new Set(inCall.value.map((p) => p.id));
      // Someone left (or dropped out): close the connection to them.
      for (const id of [...peers.keys()]) if (!after.has(id)) closePeer(id);
      if ([...after].some((id) => !before.has(id))) blip(true);
      else if ([...before].some((id) => !after.has(id))) blip(false);
    });
    s.on('gcall:ended', (c: GroupCallDTO) => {
      if (call.value?.id !== c.id) return;
      if (phase.value === 'incoming') {
        // It stopped ringing for me (nobody answered in time, or the call ended).
        ring(false);
        phase.value = 'idle';
        call.value = null;
        return;
      }
      finish(t('Call ended'));
    });
    s.on('gcall:signal', (m: { callId: number; from: number; data: unknown }) => {
      if (call.value?.id !== m.callId) return;
      if (phase.value !== 'active') queue.push({ from: m.from, data: m.data });
      else void onSignal(m.from, m.data);
    });
    // Opened the app from the "started a group call" alert, or reloaded during a call.
    void get<{ call: GroupCallDTO | null; state: 'ringing' | 'joined' | null; ice: RTCIceServer[] }>('/gcalls/current')
      .then((r) => {
        if (!r.call || phase.value !== 'idle') return;
        call.value = r.call;
        if (r.state === 'ringing') {
          phase.value = 'incoming';
          ring(true);
        } else void join(r.call.id); // back into the call we were in
      })
      .catch(() => undefined);
  }

  async function getMic() {
    mic = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
    for (const tr of mic.getAudioTracks()) tr.enabled = !muted.value;
    myMeter = meter(mic);
  }

  /** A loudness meter for a sound stream (for the "who's talking" ring). */
  function meter(stream: MediaStream): (() => number) | null {
    try {
      actx ??= new AudioContext();
      if (actx.state === 'suspended') void actx.resume();
      const an = actx.createAnalyser();
      an.fftSize = 512;
      actx.createMediaStreamSource(stream).connect(an);
      const buf = new Uint8Array(an.fftSize);
      return () => {
        an.getByteTimeDomainData(buf);
        let sum = 0;
        for (const v of buf) sum += (v - 128) * (v - 128);
        return Math.sqrt(sum / buf.length);
      };
    } catch {
      return null;
    }
  }
  function watchSpeaking() {
    clearInterval(meterTimer);
    // Checked often, and held a moment after the last sound, so the ring stays steady while someone talks.
    const lastLoud = new Map<number, number>();
    meterTimer = setInterval(() => {
      const t = Date.now();
      if (myMeter && !muted.value && myMeter() > 6) lastLoud.set(me.value, t);
      for (const [id, p] of peers) if (p.meter && p.meter() > 6) lastLoud.set(id, t);
      const list = [...lastLoud].filter(([, at]) => t - at < 700).map(([id]) => id).sort((x, y) => x - y);
      if (list.join() !== speaking.value.join()) speaking.value = list;
    }, 100);
  }

  function createPeer(id: number, offerer: boolean): Peer {
    closePeer(id);
    const pc = new RTCPeerConnection({ iceServers: ice });
    const audio = new Audio();
    audio.autoplay = true;
    const p: Peer = { pc, audio, remoteSet: false };
    peers.set(id, p);
    links.value = { ...links.value, [id]: 'connecting' };
    for (const tr of mic!.getTracks()) pc.addTrack(tr, mic!);
    pc.onicecandidate = (e) => e.candidate && send(id, { type: 'candidate', candidate: e.candidate.toJSON() });
    pc.ontrack = (e) => {
      const stream = e.streams[0] ?? new MediaStream([e.track]);
      audio.srcObject = stream;
      void audio.play().catch(() => undefined);
      p.meter = meter(stream) ?? undefined;
    };
    pc.onconnectionstatechange = () => {
      if (peers.get(id) !== p) return;
      const st = pc.connectionState;
      if (st === 'connected') {
        links.value = { ...links.value, [id]: 'connected' };
        if (!anyConnected) {
          anyConnected = true;
          connectedTone();
        }
      } else if (st === 'failed') {
        links.value = { ...links.value, [id]: 'failed' };
      }
    };
    if (offerer) {
      void (async () => {
        try {
          const offer = await pc.createOffer();
          await pc.setLocalDescription(offer);
          send(id, { type: 'offer', sdp: offer.sdp });
        } catch {
          links.value = { ...links.value, [id]: 'failed' };
        }
      })();
    }
    return p;
  }
  function closePeer(id: number) {
    const p = peers.get(id);
    if (!p) return;
    peers.delete(id);
    pendingIce.delete(id);
    p.pc.onconnectionstatechange = null;
    p.pc.close();
    p.audio.srcObject = null;
    const { [id]: _gone, ...rest } = links.value;
    links.value = rest;
  }

  async function onSignal(from: number, raw: unknown) {
    const d = raw as { type?: string; sdp?: string; candidate?: RTCIceCandidateInit };
    if (!d?.type) return;
    try {
      if (d.type === 'offer' && d.sdp) {
        // Someone joined (or rejoined) and is calling us: a fresh connection to them.
        const p = createPeer(from, false);
        await p.pc.setRemoteDescription({ type: 'offer', sdp: d.sdp });
        p.remoteSet = true;
        await flushIce(from, p);
        const answer = await p.pc.createAnswer();
        await p.pc.setLocalDescription(answer);
        send(from, { type: 'answer', sdp: answer.sdp });
        return;
      }
      const p = peers.get(from);
      if (d.type === 'answer' && d.sdp && p) {
        await p.pc.setRemoteDescription({ type: 'answer', sdp: d.sdp });
        p.remoteSet = true;
        await flushIce(from, p);
      } else if (d.type === 'candidate' && d.candidate) {
        if (p?.remoteSet) await p.pc.addIceCandidate(d.candidate);
        else pendingIce.set(from, [...(pendingIce.get(from) ?? []), d.candidate]);
      }
    } catch {
      /* a bad message: ignore it; the connection state decides */
    }
  }
  async function flushIce(id: number, p: Peer) {
    const list = pendingIce.get(id) ?? [];
    pendingIce.delete(id);
    for (const c of list) await p.pc.addIceCandidate(c).catch(() => undefined);
  }

  /** In the call: connect to everyone already there and start checking in. */
  async function enter(r: Joined) {
    ice = r.ice;
    call.value = r.call;
    phase.value = 'active';
    joinedAt.value = Date.now();
    clearInterval(clock);
    clock = setInterval(() => (now.value = Date.now()), 500);
    clearInterval(pinger);
    pinger = setInterval(() => void ping(), PING_MS);
    watchSpeaking();
    for (const id of r.peers) createPeer(id, true);
    const waiting = queue;
    queue = [];
    for (const m of waiting) await onSignal(m.from, m.data);
  }
  async function ping() {
    const c = call.value;
    if (!c || phase.value !== 'active') return;
    try {
      const r = await post<{ inCall: boolean }>(`/gcalls/${c.id}/ping`);
      if (!r.inCall && call.value?.id === c.id) finish(t('Call ended'));
    } catch {
      /* offline for a moment: try again next time */
    }
  }

  // ---- actions ----
  /** Call the group (joins the call if one is already going). */
  async function start(conversationId: number) {
    const one = useCalls();
    if (busy.value || (one.phase !== 'idle' && one.phase !== 'ended')) return;
    phase.value = 'joining';
    try {
      await getMic();
      await enter(await post<Joined>(`/chat/${conversationId}/group-call`));
    } catch (e) {
      fail(e);
    }
  }
  /** Join a group call (answer the ring, or tap Join in the chat). */
  async function join(callId: number) {
    const one = useCalls();
    if (phase.value === 'active' || phase.value === 'joining' || (one.phase !== 'idle' && one.phase !== 'ended')) return;
    ring(false);
    phase.value = 'joining';
    try {
      await getMic();
      await enter(await post<Joined>(`/gcalls/${callId}/join`));
    } catch (e) {
      fail(e);
    }
  }
  function fail(e: unknown) {
    ui.toast(e instanceof ApiError ? e.message : t('Allow the microphone to make calls.'), 'error');
    reset();
    phase.value = 'idle';
    call.value = null;
  }
  /** Not now: stop the ring (the call goes on without you). */
  function decline() {
    const c = call.value;
    ring(false);
    phase.value = 'idle';
    call.value = null;
    if (c) void post(`/gcalls/${c.id}/leave`).catch(() => undefined);
  }
  async function leave() {
    const c = call.value;
    if (!c) return;
    finish(t('You left the call'));
    try {
      await post(`/gcalls/${c.id}/leave`);
    } catch {
      /* already over */
    }
  }
  function toggleMute() {
    muted.value = !muted.value;
    for (const tr of mic?.getAudioTracks() ?? []) tr.enabled = !muted.value;
  }
  function reset() {
    ring(false);
    clearInterval(clock);
    clearInterval(pinger);
    clearInterval(meterTimer);
    for (const id of [...peers.keys()]) closePeer(id);
    for (const tr of mic?.getTracks() ?? []) tr.stop();
    mic = null;
    myMeter = null;
    queue = [];
    pendingIce.clear();
    links.value = {};
    speaking.value = [];
    anyConnected = false;
    muted.value = false;
  }
  function finish(text: string) {
    if (phase.value === 'active') endedTone();
    endedText.value = joinedAt.value ? `${text} · ${timer.value}` : text;
    reset();
    joinedAt.value = null;
    if (phase.value !== 'idle') phase.value = 'ended';
  }
  /** Close the "call ended" screen. */
  function dismiss() {
    phase.value = 'idle';
    call.value = null;
  }

  return {
    phase, call, muted, timer, endedText, links, speaking, inCall, ringingCount, busy, me,
    init, start, join, decline, leave, toggleMute, dismiss,
  };
});

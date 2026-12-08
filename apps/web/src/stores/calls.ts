// Voice calls (WebRTC). The audio goes directly between the two phones; the
// server sets the call up and passes the connection messages (offer, answer and
// network routes) over the existing live connection. Calls are never recorded.
import { defineStore } from 'pinia';
import { computed, ref } from 'vue';
import { ApiError, get, post } from '@/api/client';
import { useLive } from './live';
import { useAuth } from './auth';
import { useUi } from './ui';
import { t } from '@/i18n';
import { askForNotifications } from '@/utils/pushSetup';

export interface CallPerson { id: number; username: string; avatar: string }
export interface CallDTO {
  id: number; conversationId: number; status: 'ringing' | 'active' | 'ended' | 'missed' | 'declined'; video: boolean;
  caller: CallPerson; callee: CallPerson; startedAt: number; answeredAt: number | null; endedAt: number | null;
}
type Ice = RTCIceServer[];
type Phase = 'idle' | 'incoming' | 'outgoing' | 'connecting' | 'active' | 'ended';

export const useCalls = defineStore('calls', () => {
  const auth = useAuth();
  const ui = useUi();
  const phase = ref<Phase>('idle');
  const call = ref<CallDTO | null>(null);
  const muted = ref(false);
  const connectedAt = ref<number | null>(null);
  const endedText = ref('');
  const now = ref(Date.now());
  // Video calls: the two camera streams (shown by the call screen), camera on/off and which camera.
  const localStream = ref<MediaStream | null>(null);
  const remoteStream = ref<MediaStream | null>(null);
  const cameraOn = ref(true);
  const facing = ref<'user' | 'environment'>('user');
  // Video on right now (a video call, or a voice call switched to video).
  const videoMode = ref(false);
  const isVideo = computed(() => videoMode.value);
  /** Switching a voice call to video: 'asking' = I asked, 'asked' = they asked me. */
  const videoReq = ref<'none' | 'asking' | 'asked'>('none');
  let videoReqTimer: ReturnType<typeof setTimeout> | undefined;
  // Sound output (speaker / earpiece / Bluetooth), where the browser lets us choose.
  const outputs = ref<{ id: string; label: string }[]>([]);
  const outputIdx = ref(0);
  const canPickOutput = computed(() => outputs.value.length > 1);
  let remoteMS: MediaStream | null = null;
  let ice: Ice = [];
  let pc: RTCPeerConnection | null = null;
  let mic: MediaStream | null = null;
  let audio: HTMLAudioElement | null = null;
  let queue: unknown[] = []; // signals that arrived before we were ready
  let remoteSet = false;
  let pendingCandidates: RTCIceCandidateInit[] = [];
  let clock: ReturnType<typeof setInterval> | undefined;
  let wired = false;

  const me = computed(() => auth.user?.id ?? 0);
  const peer = computed<CallPerson | null>(() => (call.value ? (call.value.caller.id === me.value ? call.value.callee : call.value.caller) : null));
  const seconds = computed(() => (connectedAt.value ? Math.max(0, Math.floor((now.value - connectedAt.value) / 1000)) : 0));
  const timer = computed(() => `${Math.floor(seconds.value / 60)}:${String(seconds.value % 60).padStart(2, '0')}`);

  // ---- ringtone and vibration ----
  let ringCtx: AudioContext | null = null;
  let ringTimer: ReturnType<typeof setInterval> | undefined;
  /** Plays tones: [start offset s, frequencies, length s, volume]. */
  function tones(list: [number, number[], number, number][]) {
    try {
      ringCtx ??= new AudioContext();
      if (ringCtx.state === 'suspended') void ringCtx.resume();
      const t0 = ringCtx.currentTime;
      for (const [k, freqs, len, vol] of list) {
        for (const f of freqs) {
          const o = ringCtx.createOscillator();
          const g = ringCtx.createGain();
          o.frequency.value = f;
          g.gain.setValueAtTime(0.0001, t0 + k);
          g.gain.exponentialRampToValueAtTime(vol, t0 + k + 0.02);
          g.gain.setValueAtTime(vol, t0 + k + Math.max(0.03, len - 0.05));
          g.gain.exponentialRampToValueAtTime(0.0001, t0 + k + len);
          o.connect(g).connect(ringCtx.destination);
          o.start(t0 + k);
          o.stop(t0 + k + len + 0.05);
        }
      }
    } catch {
      /* no audio until the user taps: the screen still shows the call */
    }
  }
  function ring(on: boolean, incoming = true) {
    clearInterval(ringTimer);
    navigator.vibrate?.(0);
    if (!on) return;
    const beep = () => {
      if (incoming) {
        tones([[0, [880], 0.16, 0.18], [0.18, [660], 0.16, 0.18], [0.36, [880], 0.16, 0.18]]);
        navigator.vibrate?.([400, 200, 400]);
      } else {
        // Ringback while it rings at their end: "ring-ring" (two short bursts of 400+450 Hz).
        tones([[0, [400, 450], 0.4, 0.035], [0.6, [400, 450], 0.4, 0.035]]);
      }
    };
    beep();
    ringTimer = setInterval(beep, incoming ? 2000 : 3000);
  }
  /** Short tones: connected (rising) and ended (falling), with a little buzz. */
  const connectedTone = () => {
    tones([[0, [660], 0.1, 0.08], [0.12, [990], 0.14, 0.08]]);
    navigator.vibrate?.(60);
  };
  const endedTone = () => {
    tones([[0, [660], 0.12, 0.07], [0.14, [440], 0.2, 0.07]]);
    navigator.vibrate?.([80, 60, 80]);
  };

  // ---- live connection ----
  function send(data: unknown) {
    if (call.value) useLive().socket()?.emit('call:signal', { callId: call.value.id, data });
  }
  /** Listen for calls (once, after login). */
  function init() {
    if (wired || !auth.loggedIn) return;
    const s = useLive().connect();
    wired = true;
    s.on('call:incoming', (c: CallDTO) => {
      if (phase.value !== 'idle' && phase.value !== 'ended') return; // already busy: the server will time it out
      call.value = c;
      videoMode.value = c.video;
      phase.value = 'incoming';
      ring(true);
    });
    s.on('call:answered', (c: CallDTO) => {
      if (call.value?.id !== c.id) return;
      call.value = c;
      phase.value = 'connecting';
      ring(false);
      void startPeer(true);
    });
    s.on('call:ended', (c: CallDTO) => {
      if (call.value?.id !== c.id) return;
      finish(c.status === 'declined' ? t('Call declined') : c.status === 'missed' ? t('No answer') : t('Call ended'));
    });
    s.on('call:signal', (m: { callId: number; data: unknown }) => {
      if (call.value?.id !== m.callId) return;
      if (!pc) queue.push(m.data);
      else void onSignal(m.data);
    });
    // Opened the app from a "calling you" notification: pick the call up.
    void get<{ call: CallDTO | null; ice: Ice }>('/calls/current')
      .then((r) => {
        if (r.call && phase.value === 'idle') {
          ice = r.ice;
          call.value = r.call;
          videoMode.value = r.call.video;
          if (r.call.status === 'ringing' && r.call.callee.id === me.value) {
            phase.value = 'incoming';
            // Opened with "Answer" from the phone's call alert: pick it up straight away.
            const q = new URLSearchParams(location.search);
            if (q.get('answer') === '1' && Number(q.get('call')) === r.call.id) {
              history.replaceState(history.state, '', location.pathname);
              void answer();
            } else ring(true);
          }
        }
      })
      .catch(() => undefined);
  }

  /** Microphone (and camera for a video call). Modest video size keeps mobile data low. */
  async function getMic(video = false) {
    mic = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
      video: video ? { facingMode: facing.value, width: { ideal: 640 }, height: { ideal: 480 }, frameRate: { ideal: 24, max: 30 } } : false,
    });
    localStream.value = video ? mic : null;
    cameraOn.value = video;
  }

  async function startPeer(isCaller: boolean) {
    try {
      if (!mic) await getMic(isVideo.value);
      pc = new RTCPeerConnection({ iceServers: ice });
      for (const tr of mic!.getTracks()) pc.addTrack(tr, mic!);
      // Voice calls still get an (empty) video slot, so either side can switch to video later
      // without setting the call up again. It sends nothing until a camera is put in it.
      if (isCaller && !isVideo.value) pc.addTransceiver('video', { direction: 'sendrecv', streams: [mic!] });
      pc.onicecandidate = (e) => e.candidate && send({ type: 'candidate', candidate: e.candidate.toJSON() });
      remoteMS = new MediaStream();
      pc.ontrack = (e) => {
        if (!remoteMS!.getTracks().includes(e.track)) remoteMS!.addTrack(e.track);
        remoteStream.value = new MediaStream(remoteMS!.getTracks());
        // The sound always plays through one hidden player (the video on screen stays muted),
        // so switching between voice and video never doubles or cuts the audio.
        audio ??= new Audio();
        audio.autoplay = true;
        audio.srcObject = new MediaStream(remoteMS!.getAudioTracks());
        void audio.play().catch(() => undefined);
        void applyOutput();
      };
      pc.onconnectionstatechange = () => {
        if (!pc) return;
        if (pc.connectionState === 'connected' && phase.value !== 'active') {
          phase.value = 'active';
          connectedTone();
          void refreshOutputs();
          connectedAt.value = Date.now();
          clearInterval(clock);
          clock = setInterval(() => (now.value = Date.now()), 500);
        }
        if (pc.connectionState === 'failed') {
          ui.toast(t("Couldn't connect the call. Try again on Wi-Fi."), 'error');
          void hangUp();
        }
      };
      if (isCaller) {
        // No legacy offerToReceive* options: "offerToReceiveVideo: false" would turn the video slot send-only.
        const offer = await pc.createOffer();
        await pc.setLocalDescription(offer);
        send({ type: 'offer', sdp: offer.sdp });
      }
      const waiting = queue;
      queue = [];
      for (const d of waiting) await onSignal(d);
    } catch {
      ui.toast(t('Allow the microphone to make calls.'), 'error');
      void hangUp();
    }
  }

  async function onSignal(raw: unknown) {
    const d = raw as { type?: string; sdp?: string; candidate?: RTCIceCandidateInit };
    if (!pc || !d?.type) return;
    try {
      if (d.type === 'video-request') {
        if (videoMode.value) return send({ type: 'video-accept' });
        videoReq.value = 'asked';
        navigator.vibrate?.([120, 80, 120]);
        return;
      }
      if (d.type === 'video-accept') {
        clearTimeout(videoReqTimer);
        if (videoReq.value === 'asking') await enableVideo(true);
        return;
      }
      if (d.type === 'video-decline') {
        clearTimeout(videoReqTimer);
        if (videoReq.value === 'asking') ui.toast(t('{name} wants to keep it a voice call', { name: peer.value?.username ?? '' }), 'info');
        videoReq.value = 'none';
        return;
      }
      if (d.type === 'video-off') {
        videoReq.value = 'none';
        disableVideo();
        return;
      }
      if (d.type === 'offer' && d.sdp) {
        await pc.setRemoteDescription({ type: 'offer', sdp: d.sdp });
        remoteSet = true;
        // Voice call: make our side of the video slot two-way too, ready for a switch to video.
        for (const tr of pc.getTransceivers()) {
          if (tr.receiver.track.kind === 'video' && !tr.sender.track) {
            tr.direction = 'sendrecv';
            if (mic) tr.sender.setStreams?.(mic);
          }
        }
        const answer = await pc.createAnswer();
        await pc.setLocalDescription(answer);
        send({ type: 'answer', sdp: answer.sdp });
      } else if (d.type === 'answer' && d.sdp) {
        await pc.setRemoteDescription({ type: 'answer', sdp: d.sdp });
        remoteSet = true;
      } else if (d.type === 'candidate' && d.candidate) {
        if (!remoteSet) pendingCandidates.push(d.candidate);
        else await pc.addIceCandidate(d.candidate);
      }
      if (remoteSet && pendingCandidates.length) {
        const list = pendingCandidates;
        pendingCandidates = [];
        for (const c of list) await pc.addIceCandidate(c).catch(() => undefined);
      }
    } catch {
      /* a bad message: ignore it; the connection state decides */
    }
  }

  // ---- actions ----
  async function start(conversationId: number, video = false) {
    if (phase.value !== 'idle' && phase.value !== 'ended') return;
    try {
      facing.value = 'user';
      await getMic(video); // ask for the microphone (and camera) first, so answering connects at once
      const r = await post<{ call: CallDTO; ice: Ice }>(`/chat/${conversationId}/call`, { video });
      ice = r.ice;
      call.value = r.call;
      videoMode.value = video;
      phase.value = 'outgoing';
      ring(true, false);
    } catch (e) {
      stopMic();
      if (e instanceof ApiError) ui.toast(e.message, 'error');
      else ui.toast(t('Allow the microphone to make calls.'), 'error');
    }
  }
  async function answer() {
    if (!call.value || phase.value !== 'incoming') return;
    ring(false);
    phase.value = 'connecting';
    try {
      facing.value = 'user';
      await getMic(call.value.video);
      const r = await post<{ call: CallDTO; ice: Ice }>(`/calls/${call.value.id}/answer`);
      ice = r.ice;
      call.value = r.call;
      await startPeer(false);
    } catch (e) {
      ui.toast(e instanceof ApiError ? e.message : t('Allow the microphone to make calls.'), 'error');
      void hangUp();
    }
  }
  async function hangUp() {
    const c = call.value;
    if (!c) return;
    const declining = phase.value === 'incoming';
    finish(declining ? t('Call declined') : phase.value === 'outgoing' ? t('Call cancelled') : t('Call ended'));
    try {
      await post(`/calls/${c.id}/end`);
    } catch {
      /* already over */
    }
  }
  /** Turn your camera off and on (the other person sees your avatar meanwhile). */
  function toggleCamera() {
    cameraOn.value = !cameraOn.value;
    for (const tr of mic?.getVideoTracks() ?? []) tr.enabled = cameraOn.value;
  }
  /** Switch between the front and back camera. */
  /**
   * Switch between the front and back camera. Many Android phones can only have
   * one camera open, so the current one is released first; we insist on the
   * other camera, fall back to picking it from the camera list, and if all else
   * fails reopen the camera we had (so the picture never just goes black).
   */
  let flipping = false;
  async function flipCamera() {
    if (!mic || !isVideo.value || flipping) return;
    flipping = true;
    const next = facing.value === 'user' ? 'environment' : 'user';
    const size = { width: { ideal: 640 }, height: { ideal: 480 }, frameRate: { ideal: 24, max: 30 } };
    const sender = videoSender();
    const old = mic.getVideoTracks();
    const oldId = old[0]?.getSettings().deviceId;
    for (const o of old) {
      o.stop();
      mic.removeTrack(o);
    }
    const open = (video: MediaTrackConstraints) => navigator.mediaDevices.getUserMedia({ video });
    let cam: MediaStream | null = null;
    let usedNext = true;
    try {
      cam = await open({ ...size, facingMode: { exact: next } });
    } catch {
      try {
        const devices = (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === 'videoinput');
        const other = devices.find((d) => d.deviceId && d.deviceId !== oldId);
        if (other) cam = await open({ ...size, deviceId: { exact: other.deviceId } });
      } catch {
        cam = null;
      }
    }
    if (!cam) {
      // Couldn't reach the other camera: put the one we had back.
      usedNext = false;
      try {
        cam = await open({ ...size, ...(oldId ? { deviceId: { exact: oldId } } : { facingMode: facing.value }) });
      } catch {
        cam = null;
      }
      ui.toast(t('Could not switch camera'), 'error');
    }
    if (cam) {
      const track = cam.getVideoTracks()[0]!;
      track.enabled = cameraOn.value;
      await sender?.replaceTrack(track).catch(() => undefined);
      mic.addTrack(track);
      if (usedNext) facing.value = next;
      localStream.value = new MediaStream(mic.getTracks());
    }
    flipping = false;
  }
  // ---- switching between voice and video ----
  const videoSender = () => pc?.getTransceivers().find((tr) => tr.receiver.track.kind === 'video')?.sender ?? null;
  /** Can this call switch to video? (both phones on a version that sets up the video slot) */
  const canSwitchVideo = () => !!videoSender();
  function requestVideo() {
    if (!pc || videoMode.value || videoReq.value !== 'none') return;
    if (!canSwitchVideo()) return ui.toast(t('To switch to video, both of you need the latest EchoStake. Reload the app and call again.'), 'info');
    videoReq.value = 'asking';
    send({ type: 'video-request' });
    clearTimeout(videoReqTimer);
    videoReqTimer = setTimeout(() => {
      if (videoReq.value !== 'asking') return;
      videoReq.value = 'none';
      ui.toast(t('{name} did not answer the video request', { name: peer.value?.username ?? '' }), 'info');
    }, 30_000);
  }
  async function acceptVideo() {
    if (videoReq.value !== 'asked') return;
    send({ type: 'video-accept' });
    await enableVideo(false);
  }
  function declineVideo() {
    if (videoReq.value !== 'asked') return;
    videoReq.value = 'none';
    send({ type: 'video-decline' });
  }
  /** Turn the camera on into the video slot (no new connection needed). */
  async function enableVideo(iAsked: boolean) {
    videoReq.value = 'none';
    const sender = videoSender();
    if (!pc || !mic || !sender) return;
    try {
      facing.value = 'user';
      const cam = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'user', width: { ideal: 640 }, height: { ideal: 480 }, frameRate: { ideal: 24, max: 30 } } });
      const track = cam.getVideoTracks()[0]!;
      mic.addTrack(track);
      await sender.replaceTrack(track);
      localStream.value = new MediaStream(mic.getTracks());
      cameraOn.value = true;
      videoMode.value = true;
      if (iAsked && call.value) void post(`/calls/${call.value.id}/video`).catch(() => undefined);
    } catch {
      ui.toast(t('Allow the camera to switch to video.'), 'error');
      send({ type: 'video-off' });
      disableVideo();
    }
  }
  /** Back to a voice call: cameras off on both sides. */
  function switchToVoice() {
    send({ type: 'video-off' });
    disableVideo();
  }
  function disableVideo() {
    for (const tr of mic?.getVideoTracks() ?? []) {
      tr.stop();
      mic!.removeTrack(tr);
    }
    void videoSender()?.replaceTrack(null).catch(() => undefined);
    localStream.value = null;
    cameraOn.value = false;
    videoMode.value = false;
  }

  // ---- sound output: speaker / earpiece / Bluetooth (only where the browser allows choosing) ----
  async function refreshOutputs() {
    try {
      if (!('setSinkId' in HTMLMediaElement.prototype)) return;
      const list = (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === 'audiooutput' && d.deviceId && d.deviceId !== 'communications');
      outputs.value = list.map((d, i) => ({ id: d.deviceId, label: d.label || (i === 0 ? t('Phone') : t('Speaker')) }));
      if (outputIdx.value >= outputs.value.length) outputIdx.value = 0;
    } catch {
      outputs.value = [];
    }
  }
  async function applyOutput() {
    const o = outputs.value[outputIdx.value];
    const el = audio as (HTMLAudioElement & { setSinkId?: (id: string) => Promise<void> }) | null;
    if (!o || !el?.setSinkId) return;
    await el.setSinkId(o.id).catch(() => undefined);
  }
  async function nextOutput() {
    if (!canPickOutput.value) return;
    outputIdx.value = (outputIdx.value + 1) % outputs.value.length;
    await applyOutput();
    ui.toast(t('Sound: {name}', { name: outputs.value[outputIdx.value]!.label }), 'info');
  }
  const outputLabel = computed(() => outputs.value[outputIdx.value]?.label ?? '');

  function toggleMute() {
    muted.value = !muted.value;
    for (const tr of mic?.getAudioTracks() ?? []) tr.enabled = !muted.value;
  }
  async function report(reason: string) {
    if (!call.value) return;
    try {
      await post(`/calls/${call.value.id}/report`, { reason });
      ui.toast(t('Thanks. Our moderators will look into it.'), 'success');
    } catch (e) {
      ui.toast(e instanceof ApiError ? e.message : t('Could not send the report'), 'error');
    }
  }
  function stopMic() {
    for (const tr of mic?.getTracks() ?? []) tr.stop();
    mic = null;
    localStream.value = null;
  }
  function finish(text: string) {
    ring(false);
    if (phase.value === 'active' || phase.value === 'outgoing' || phase.value === 'connecting') endedTone();
    clearTimeout(videoReqTimer);
    videoReq.value = 'none';
    remoteMS = null;
    clearInterval(clock);
    const talked = connectedAt.value ? ` · ${timer.value}` : '';
    endedText.value = text + talked;
    pc?.close();
    pc = null;
    stopMic();
    if (audio) audio.srcObject = null;
    remoteStream.value = null;
    queue = [];
    pendingCandidates = [];
    remoteSet = false;
    muted.value = false;
    connectedAt.value = null;
    outputs.value = [];
    outputIdx.value = 0;
    if (phase.value !== 'idle') phase.value = 'ended';
  }
  /** Close the "call ended" screen. */
  function dismiss() {
    phase.value = 'idle';
    call.value = null;
    videoMode.value = false;
    // After a call: if alerts are not allowed yet, offer them (so calls reach you when the app is closed).
    askForNotifications('call');
  }

  return {
    phase, call, peer, muted, timer, endedText, localStream, remoteStream, cameraOn, facing, isVideo, videoReq, canPickOutput, outputLabel,
    init, start, answer, hangUp, toggleMute, toggleCamera, flipCamera, report, dismiss, requestVideo, acceptVideo, declineVideo, switchToVoice, nextOutput,
  };
});

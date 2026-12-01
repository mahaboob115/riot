/**
 * WebRTC 1-on-1 voice & video calling engine.
 * Media is DTLS-SRTP encrypted end-to-end between browser peers.
 * Signaling is sent over the E2EE WebSocket channel.
 */
import type { CallSignal, CallType } from './types';

export const ICE_SERVERS: RTCIceServer[] = [
  { urls: ['stun:stun.l.google.com:19302', 'stun:stun1.l.google.com:19302', 'stun:stun2.l.google.com:19302'] },
];

export class WebRTCManager {
  pc: RTCPeerConnection | null = null;
  localStream: MediaStream | null = null;
  remoteStream: MediaStream | null = null;
  facingMode: 'user' | 'environment' = 'user';
  private pendingCandidates: RTCIceCandidateInit[] = [];
  private canSendIce = false;
  private queuedLocalCandidates: RTCIceCandidateInit[] = [];

  constructor(
    private onRemoteStream: (stream: MediaStream) => void,
    private onSignal: (signal: CallSignal) => void,
    private onConnectionStateChange: (state: RTCPeerConnectionState) => void,
  ) {}

  enableIceCandidates(): void {
    this.canSendIce = true;
    for (const c of this.queuedLocalCandidates) {
      this.onSignal({ type: 'candidate', candidate: c });
    }
    this.queuedLocalCandidates = [];
  }

  async startLocalMedia(type: CallType): Promise<MediaStream> {
    this.stopLocalMedia();
    try {
      const constraints: MediaStreamConstraints = {
        audio: true,
        video: type === 'video' ? { width: { ideal: 1280 }, height: { ideal: 720 }, facingMode: 'user' } : false,
      };
      this.localStream = await navigator.mediaDevices.getUserMedia(constraints);
      return this.localStream;
    } catch (err) {
      console.warn('Initial getUserMedia failed, attempting graceful fallback:', err);
      if (type === 'video') {
        try {
          // If camera is in exclusive use by another tab or unavailable, fall back to microphone only
          this.localStream = await navigator.mediaDevices.getUserMedia({ audio: true, video: false });
          return this.localStream;
        } catch (audioErr) {
          console.warn('Audio-only fallback also failed:', audioErr);
        }
      }
      // If hardware is completely locked or unavailable, generate silent/blank stream so peer can still transmit
      this.localStream = this.createSyntheticStream(type);
      return this.localStream;
    }
  }

  private createSyntheticStream(type: CallType): MediaStream {
    try {
      const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      const ctx = new AudioCtx();
      const osc = ctx.createOscillator();
      const dst = ctx.createMediaStreamDestination();
      const gain = ctx.createGain();
      gain.gain.value = 0; // silent
      osc.connect(gain);
      gain.connect(dst);
      osc.start();

      const stream = dst.stream;
      if (type === 'video' && typeof document !== 'undefined') {
        const canvas = document.createElement('canvas');
        canvas.width = 640;
        canvas.height = 480;
        const ctx2d = canvas.getContext('2d');
        if (ctx2d) {
          ctx2d.fillStyle = '#171717';
          ctx2d.fillRect(0, 0, 640, 480);
        }
        const vStream = (canvas as HTMLCanvasElement & { captureStream?: (fps: number) => MediaStream }).captureStream?.(5);
        if (vStream && vStream.getVideoTracks()[0]) {
          stream.addTrack(vStream.getVideoTracks()[0]);
        }
      }
      return stream;
    } catch {
      return new MediaStream();
    }
  }

  private initPC(): RTCPeerConnection {
    if (this.pc) this.pc.close();
    const pc = new RTCPeerConnection({ iceServers: ICE_SERVERS });
    this.pc = pc;

    pc.onicecandidate = (event) => {
      if (event.candidate) {
        const c = event.candidate.toJSON();
        if (this.canSendIce) {
          this.onSignal({ type: 'candidate', candidate: c });
        } else {
          this.queuedLocalCandidates.push(c);
        }
      }
    };

    pc.ontrack = (event) => {
      if (!this.remoteStream) {
        this.remoteStream = new MediaStream();
      }
      if (event.streams && event.streams[0]) {
        for (const t of event.streams[0].getTracks()) {
          if (!this.remoteStream.getTracks().some((x) => x.id === t.id)) {
            this.remoteStream.addTrack(t);
          }
        }
      } else if (!this.remoteStream.getTracks().some((x) => x.id === event.track.id)) {
        this.remoteStream.addTrack(event.track);
      }
      // Always emit a fresh MediaStream wrapper so React re-renders when the video track arrives after audio
      this.onRemoteStream(new MediaStream(this.remoteStream.getTracks()));
    };

    pc.onconnectionstatechange = () => {
      this.onConnectionStateChange(pc.connectionState);
    };

    if (this.localStream) {
      for (const track of this.localStream.getTracks()) {
        pc.addTrack(track, this.localStream);
      }
    }

    return pc;
  }

  async makeOffer(type: CallType): Promise<string> {
    if (!this.localStream) await this.startLocalMedia(type);
    const pc = this.initPC();
    const offer = await pc.createOffer({
      offerToReceiveAudio: true,
      offerToReceiveVideo: type === 'video',
    });
    await pc.setLocalDescription(offer);
    return offer.sdp || '';
  }

  async handleOffer(offerSdp: string, type: CallType): Promise<string> {
    if (!this.localStream) await this.startLocalMedia(type);
    const pc = this.initPC();
    await pc.setRemoteDescription(new RTCSessionDescription({ type: 'offer', sdp: offerSdp }));
    // flush any queued ICE candidates
    for (const c of this.pendingCandidates) {
      await pc.addIceCandidate(new RTCIceCandidate(c)).catch(() => undefined);
    }
    this.pendingCandidates = [];

    const answer = await pc.createAnswer();
    await pc.setLocalDescription(answer);
    return answer.sdp || '';
  }

  async handleAnswer(answerSdp: string): Promise<void> {
    if (!this.pc) return;
    await this.pc.setRemoteDescription(new RTCSessionDescription({ type: 'answer', sdp: answerSdp }));
    for (const c of this.pendingCandidates) {
      await this.pc.addIceCandidate(new RTCIceCandidate(c)).catch(() => undefined);
    }
    this.pendingCandidates = [];
  }

  async handleCandidate(candidate: RTCIceCandidateInit): Promise<void> {
    if (this.pc && this.pc.remoteDescription && this.pc.remoteDescription.type) {
      await this.pc.addIceCandidate(new RTCIceCandidate(candidate)).catch(() => undefined);
    } else {
      this.pendingCandidates.push(candidate);
    }
  }

  screenStream: MediaStream | null = null;

  async switchCamera(): Promise<MediaStream | null> {
    const nextMode: 'user' | 'environment' = this.facingMode === 'user' ? 'environment' : 'user';
    // On Android, stop the old video track FIRST so the camera hardware is released before opening the other lens
    if (this.localStream) {
      for (const old of this.localStream.getVideoTracks()) {
        old.stop();
        this.localStream.removeTrack(old);
      }
    }
    let newStream: MediaStream | null = null;
    try {
      newStream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: { exact: nextMode }, width: { ideal: 1280 }, height: { ideal: 720 } },
        audio: false,
      });
    } catch {
      try {
        newStream = await navigator.mediaDevices.getUserMedia({
          video: { facingMode: { ideal: nextMode }, width: { ideal: 1280 }, height: { ideal: 720 } },
          audio: false,
        });
      } catch {
        return null;
      }
    }
    const newTrack = newStream.getVideoTracks()[0];
    if (!newTrack) return null;
    this.facingMode = nextMode;
    if (this.pc) {
      const sender = this.pc.getSenders().find((s) => s.track?.kind === 'video' || !s.track);
      if (sender) await sender.replaceTrack(newTrack).catch(() => undefined);
    }
    if (this.localStream) {
      this.localStream.addTrack(newTrack);
      return new MediaStream(this.localStream.getTracks());
    }
    this.localStream = newStream;
    return newStream;
  }

  async startScreenShare(): Promise<MediaStream | null> {
    if (!navigator.mediaDevices?.getDisplayMedia) return null;
    try {
      const stream = await navigator.mediaDevices.getDisplayMedia({ video: true });
      this.screenStream = stream;
      const screenTrack = stream.getVideoTracks()[0];
      if (screenTrack && this.pc) {
        const sender = this.pc.getSenders().find((s) => s.track?.kind === 'video');
        if (sender) {
          await sender.replaceTrack(screenTrack);
        }
        screenTrack.onended = () => {
          void this.stopScreenShare();
        };
      }
      return stream;
    } catch {
      return null;
    }
  }

  async stopScreenShare(): Promise<void> {
    if (this.screenStream) {
      for (const track of this.screenStream.getTracks()) {
        track.stop();
      }
      this.screenStream = null;
    }
    if (this.localStream && this.pc) {
      const camTrack = this.localStream.getVideoTracks()[0];
      const sender = this.pc.getSenders().find((s) => s.track?.kind === 'video');
      if (sender && camTrack) {
        await sender.replaceTrack(camTrack);
      }
    }
  }

  toggleAudio(enabled?: boolean): boolean {
    const localTrack = this.localStream?.getAudioTracks()[0];
    const senderTrack = this.pc?.getSenders().find((s) => s.track?.kind === 'audio')?.track ?? null;
    const target = senderTrack || localTrack;
    if (!target) return false;
    const next = enabled !== undefined ? enabled : !target.enabled;
    if (localTrack) localTrack.enabled = next;
    if (senderTrack) senderTrack.enabled = next;
    return next;
  }

  toggleVideo(enabled?: boolean): boolean {
    const localTrack = this.localStream?.getVideoTracks()[0];
    const senderTrack = this.pc?.getSenders().find((s) => s.track?.kind === 'video')?.track ?? null;
    const target = senderTrack || localTrack;
    if (!target) return false;
    const next = enabled !== undefined ? enabled : !target.enabled;
    if (localTrack) localTrack.enabled = next;
    if (senderTrack) senderTrack.enabled = next;
    return next;
  }

  stopLocalMedia(): void {
    if (this.localStream) {
      for (const track of this.localStream.getTracks()) {
        track.stop();
      }
      this.localStream = null;
    }
  }

  close(): void {
    this.stopLocalMedia();
    if (this.screenStream) {
      for (const track of this.screenStream.getTracks()) track.stop();
      this.screenStream = null;
    }
    if (this.pc) {
      this.pc.close();
      this.pc = null;
    }
    this.remoteStream = null;
    this.pendingCandidates = [];
    this.queuedLocalCandidates = [];
    this.canSendIce = false;
  }
}

/**
 * Bulletproof sound engine for Riot:
 *  - Pre-synthesizes a real 16-bit PCM WAV chime into an HTML5 <audio> element (loud, crisp, works even if Web Audio is suspended!)
 *  - Auto-unlocks audio on first user gesture (crucial for Android Chrome & iOS Safari)
 *  - Incoming message chime + vibration
 *  - Outgoing message sent pop
 *  - Incoming call melodic ringtone + vibration pattern
 *  - Outgoing call ring-back dial tone
 */

let sharedCtx: AudioContext | null = null;
let incomingAudioEl: HTMLAudioElement | null = null;
let audioUnlocked = false;

function buildChimeWavUrl(): string | null {
  try {
    const sampleRate = 22050;
    const duration = 0.34;
    const numSamples = Math.floor(sampleRate * duration);
    const buffer = new ArrayBuffer(44 + numSamples * 2);
    const view = new DataView(buffer);
    const writeStr = (off: number, s: string) => {
      for (let i = 0; i < s.length; i++) view.setUint8(off + i, s.charCodeAt(i));
    };
    writeStr(0, 'RIFF');
    view.setUint32(4, 36 + numSamples * 2, true);
    writeStr(8, 'WAVE');
    writeStr(12, 'fmt ');
    view.setUint32(16, 16, true);
    view.setUint16(20, 1, true); // PCM
    view.setUint16(22, 1, true); // mono
    view.setUint32(24, sampleRate, true);
    view.setUint32(28, sampleRate * 2, true);
    view.setUint16(32, 2, true);
    view.setUint16(34, 16, true);
    writeStr(36, 'data');
    view.setUint32(40, numSamples * 2, true);

    for (let i = 0; i < numSamples; i++) {
      const t = i / sampleRate;
      let sample = 0;
      // Note 1: E5 (659.25 Hz) from 0.00s to 0.14s
      if (t < 0.14) {
        const env = Math.min(1, t / 0.01) * Math.exp(-t * 18);
        sample += Math.sin(2 * Math.PI * 659.25 * t) * env * 0.65;
      }
      // Note 2: A5 (880 Hz) from 0.08s to 0.34s
      if (t >= 0.08) {
        const dt = t - 0.08;
        const env = Math.min(1, dt / 0.01) * Math.exp(-dt * 14);
        sample += Math.sin(2 * Math.PI * 880.0 * dt) * env * 0.75;
      }
      const clamped = Math.max(-1, Math.min(1, sample));
      view.setInt16(44 + i * 2, Math.floor(clamped * 32767), true);
    }
    return URL.createObjectURL(new Blob([buffer], { type: 'audio/wav' }));
  } catch {
    return null;
  }
}

function getIncomingAudio(): HTMLAudioElement | null {
  if (typeof window === 'undefined') return null;
  if (!incomingAudioEl) {
    const url = buildChimeWavUrl();
    if (!url) return null;
    incomingAudioEl = new Audio(url);
    incomingAudioEl.preload = 'auto';
    incomingAudioEl.volume = 1.0;
  }
  return incomingAudioEl;
}

function getCtx(): AudioContext | null {
  try {
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return null;
    if (!sharedCtx || sharedCtx.state === 'closed') {
      sharedCtx = new AudioCtx();
    }
    if (sharedCtx.state === 'suspended') {
      void sharedCtx.resume().catch(() => undefined);
    }
    return sharedCtx;
  } catch {
    return null;
  }
}

// Unlock both AudioContext and HTML5 <audio> on the user's first tap/click/key
if (typeof window !== 'undefined') {
  const unlock = () => {
    if (audioUnlocked) return;
    audioUnlocked = true;
    const ctx = getCtx();
    if (ctx && ctx.state === 'suspended') {
      void ctx.resume().catch(() => undefined);
    }
    const el = getIncomingAudio();
    if (el) {
      el.muted = true;
      void el.play().then(() => {
        el.pause();
        el.currentTime = 0;
        el.muted = false;
      }).catch(() => {
        el.muted = false;
        audioUnlocked = false;
      });
    }
  };
  window.addEventListener('pointerdown', unlock, { passive: true });
  window.addEventListener('touchstart', unlock, { passive: true });
  window.addEventListener('keydown', unlock, { passive: true });
}

/** Loud, crisp two-note chime + vibrate when a new message arrives. */
export function playMessageReceived(): void {
  if (typeof navigator !== 'undefined' && 'vibrate' in navigator) {
    try { navigator.vibrate(60); } catch { /* ignore */ }
  }
  const el = getIncomingAudio();
  if (el) {
    try {
      el.muted = false;
      el.volume = 1.0;
      el.currentTime = 0;
      void el.play().catch(() => {
        // Fallback to Web Audio API if <audio> play is blocked
        playWebAudioFallbackChime();
      });
      return;
    } catch {
      // fall through
    }
  }
  playWebAudioFallbackChime();
}

function playWebAudioFallbackChime(): void {
  const ctx = getCtx();
  if (!ctx) return;
  const run = () => {
    try {
      const now = ctx.currentTime;
      const playNote = (freq: number, offset: number, dur: number, vol: number) => {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = 'sine';
        osc.frequency.setValueAtTime(freq, now + offset);
        gain.gain.setValueAtTime(0.001, now + offset);
        gain.gain.exponentialRampToValueAtTime(vol, now + offset + 0.015);
        gain.gain.exponentialRampToValueAtTime(0.001, now + offset + dur);
        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.start(now + offset);
        osc.stop(now + offset + dur + 0.01);
      };
      playNote(659.25, 0, 0.14, 0.45);
      playNote(880.0, 0.09, 0.22, 0.5);
    } catch {
      // ignore
    }
  };
  if (ctx.state === 'suspended') {
    void ctx.resume().then(run).catch(() => undefined);
  } else {
    run();
  }
}

/** Subtle soft pop when sending a message. */
export function playMessageSent(): void {
  const ctx = getCtx();
  if (!ctx) return;
  const run = () => {
    try {
      const now = ctx.currentTime;
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(480, now);
      osc.frequency.exponentialRampToValueAtTime(720, now + 0.055);
      gain.gain.setValueAtTime(0.001, now);
      gain.gain.exponentialRampToValueAtTime(0.12, now + 0.012);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.065);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now);
      osc.stop(now + 0.07);
    } catch {
      // ignore
    }
  };
  if (ctx.state === 'suspended') {
    void ctx.resume().then(run).catch(() => undefined);
  } else {
    run();
  }
}

class RingtonePlayer {
  private timer: number | null = null;
  private mode: 'idle' | 'incoming' | 'outgoing' = 'idle';

  /** Melodic ringtone + vibration for incoming calls. */
  start(): void {
    if (this.mode === 'incoming') return;
    this.stop();
    this.mode = 'incoming';

    const ringCycle = () => {
      if (this.mode !== 'incoming') return;
      const ctx = getCtx();
      if (typeof navigator !== 'undefined' && 'vibrate' in navigator) {
        try { navigator.vibrate([350, 180, 350]); } catch { /* ignore */ }
      }
      if (!ctx) return;
      const playNow = () => {
        const now = ctx.currentTime;
        const playTone = (f1: number, f2: number, startOffset: number, duration: number) => {
          const osc1 = ctx.createOscillator();
          const osc2 = ctx.createOscillator();
          const gain = ctx.createGain();
          osc1.type = 'sine';
          osc2.type = 'triangle';
          osc1.frequency.setValueAtTime(f1, now + startOffset);
          osc2.frequency.setValueAtTime(f2, now + startOffset);
          gain.gain.setValueAtTime(0.001, now + startOffset);
          gain.gain.linearRampToValueAtTime(0.24, now + startOffset + 0.03);
          gain.gain.setValueAtTime(0.24, now + startOffset + duration - 0.04);
          gain.gain.linearRampToValueAtTime(0.001, now + startOffset + duration);
          osc1.connect(gain);
          osc2.connect(gain);
          gain.connect(ctx.destination);
          osc1.start(now + startOffset);
          osc2.start(now + startOffset);
          osc1.stop(now + startOffset + duration + 0.02);
          osc2.stop(now + startOffset + duration + 0.02);
        };
        playTone(587.33, 880.0, 0, 0.35);
        playTone(659.25, 987.77, 0.42, 0.42);
        playTone(587.33, 880.0, 0.95, 0.35);
      };
      if (ctx.state === 'suspended') void ctx.resume().then(playNow).catch(() => undefined);
      else playNow();
    };

    ringCycle();
    this.timer = window.setInterval(ringCycle, 2600);
  }

  /** Soft outgoing dial / ring-back tone while waiting for the other person to answer. */
  startDialTone(): void {
    if (this.mode === 'outgoing') return;
    this.stop();
    this.mode = 'outgoing';

    const dialCycle = () => {
      if (this.mode !== 'outgoing') return;
      const ctx = getCtx();
      if (!ctx) return;
      const playNow = () => {
        const now = ctx.currentTime;
        const osc1 = ctx.createOscillator();
        const osc2 = ctx.createOscillator();
        const gain = ctx.createGain();
        osc1.type = 'sine';
        osc2.type = 'sine';
        osc1.frequency.setValueAtTime(440, now);
        osc2.frequency.setValueAtTime(480, now);
        gain.gain.setValueAtTime(0.001, now);
        gain.gain.linearRampToValueAtTime(0.1, now + 0.04);
        gain.gain.setValueAtTime(0.1, now + 1.0);
        gain.gain.linearRampToValueAtTime(0.001, now + 1.15);
        osc1.connect(gain);
        osc2.connect(gain);
        gain.connect(ctx.destination);
        osc1.start(now);
        osc2.start(now);
        osc1.stop(now + 1.2);
        osc2.stop(now + 1.2);
      };
      if (ctx.state === 'suspended') void ctx.resume().then(playNow).catch(() => undefined);
      else playNow();
    };

    dialCycle();
    this.timer = window.setInterval(dialCycle, 3200);
  }

  stop(): void {
    this.mode = 'idle';
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
    if (typeof navigator !== 'undefined' && 'vibrate' in navigator) {
      try { navigator.vibrate(0); } catch { /* ignore */ }
    }
  }
}

export const ringtone = new RingtonePlayer();

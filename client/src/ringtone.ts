/**
 * Web Audio API sound engine for Riot:
 *  - Shared AudioContext unlocked automatically on first user gesture (crucial for mobile Safari/Chrome)
 *  - Incoming message chime + subtle vibration
 *  - Outgoing message sent pop
 *  - Incoming call melodic ringtone + vibration pattern
 *  - Outgoing call ring-back dial tone
 */

let sharedCtx: AudioContext | null = null;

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

// Unlock audio context on first user interaction so incoming sounds work on mobile
if (typeof window !== 'undefined') {
  const unlock = () => {
    const ctx = getCtx();
    if (ctx && ctx.state === 'suspended') {
      void ctx.resume().catch(() => undefined);
    }
  };
  window.addEventListener('pointerdown', unlock, { passive: true });
  window.addEventListener('keydown', unlock, { passive: true });
}

/** Crisp two-note chime when a new message arrives. */
export function playMessageReceived(): void {
  const ctx = getCtx();
  if (typeof navigator !== 'undefined' && 'vibrate' in navigator) {
    try { navigator.vibrate(50); } catch { /* ignore */ }
  }
  if (!ctx) return;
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
    playNote(659.25, 0, 0.12, 0.14);     // E5
    playNote(880.0, 0.09, 0.18, 0.16);   // A5
  } catch {
    // ignore audio block
  }
}

/** Subtle soft pop when sending a message. */
export function playMessageSent(): void {
  const ctx = getCtx();
  if (!ctx) return;
  try {
    const now = ctx.currentTime;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(480, now);
    osc.frequency.exponentialRampToValueAtTime(720, now + 0.055);
    gain.gain.setValueAtTime(0.001, now);
    gain.gain.exponentialRampToValueAtTime(0.07, now + 0.012);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.065);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start(now);
    osc.stop(now + 0.07);
  } catch {
    // ignore audio block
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
        gain.gain.linearRampToValueAtTime(0.18, now + startOffset + 0.03);
        gain.gain.setValueAtTime(0.18, now + startOffset + duration - 0.04);
        gain.gain.linearRampToValueAtTime(0.001, now + startOffset + duration);
        osc1.connect(gain);
        osc2.connect(gain);
        gain.connect(ctx.destination);
        osc1.start(now + startOffset);
        osc2.start(now + startOffset);
        osc1.stop(now + startOffset + duration + 0.02);
        osc2.stop(now + startOffset + duration + 0.02);
      };

      // Pleasant modern double-chime ringtone
      playTone(587.33, 880.0, 0, 0.35);
      playTone(659.25, 987.77, 0.42, 0.42);
      playTone(587.33, 880.0, 0.95, 0.35);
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
      const now = ctx.currentTime;
      const osc1 = ctx.createOscillator();
      const osc2 = ctx.createOscillator();
      const gain = ctx.createGain();
      osc1.type = 'sine';
      osc2.type = 'sine';
      osc1.frequency.setValueAtTime(440, now);
      osc2.frequency.setValueAtTime(480, now);
      gain.gain.setValueAtTime(0.001, now);
      gain.gain.linearRampToValueAtTime(0.07, now + 0.04);
      gain.gain.setValueAtTime(0.07, now + 1.0);
      gain.gain.linearRampToValueAtTime(0.001, now + 1.15);
      osc1.connect(gain);
      osc2.connect(gain);
      gain.connect(ctx.destination);
      osc1.start(now);
      osc2.start(now);
      osc1.stop(now + 1.2);
      osc2.stop(now + 1.2);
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

/**
 * Web Audio API synthesized telephone ringtone for incoming calls.
 * Zero external audio files, works 100% offline and cross-browser.
 */
class RingtonePlayer {
  private ctx: AudioContext | null = null;
  private timer: number | null = null;
  private isPlaying = false;

  start(): void {
    if (this.isPlaying) return;
    this.isPlaying = true;

    try {
      const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      if (!AudioCtx) return;
      this.ctx = new AudioCtx();
    } catch {
      return;
    }

    const ringCycle = () => {
      if (!this.isPlaying || !this.ctx) return;
      if (this.ctx.state === 'suspended') {
        void this.ctx.resume();
      }

      const now = this.ctx.currentTime;
      
      // Dual-tone classic UK/European double-ring: (burst 1, short pause, burst 2)
      const playBurst = (startOffset: number, duration: number) => {
        if (!this.ctx) return;
        const osc1 = this.ctx.createOscillator();
        const osc2 = this.ctx.createOscillator();
        const gain = this.ctx.createGain();

        // 440 Hz + 480 Hz standard telecom frequencies
        osc1.type = 'sine';
        osc2.type = 'sine';
        osc1.frequency.setValueAtTime(440, now + startOffset);
        osc2.frequency.setValueAtTime(480, now + startOffset);

        gain.gain.setValueAtTime(0, now + startOffset);
        gain.gain.linearRampToValueAtTime(0.12, now + startOffset + 0.04);
        gain.gain.setValueAtTime(0.12, now + startOffset + duration - 0.04);
        gain.gain.linearRampToValueAtTime(0, now + startOffset + duration);

        osc1.connect(gain);
        osc2.connect(gain);
        gain.connect(this.ctx.destination);

        osc1.start(now + startOffset);
        osc2.start(now + startOffset);
        osc1.stop(now + startOffset + duration);
        osc2.stop(now + startOffset + duration);
      };

      // Ring burst 1: 0.4s
      playBurst(0, 0.4);
      // Ring burst 2: 0.4s (after 0.2s pause)
      playBurst(0.6, 0.4);
    };

    ringCycle();
    this.timer = window.setInterval(ringCycle, 3000);
  }

  stop(): void {
    this.isPlaying = false;
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
    if (this.ctx) {
      try {
        void this.ctx.close();
      } catch {
        // ignore
      }
      this.ctx = null;
    }
  }
}

export const ringtone = new RingtonePlayer();

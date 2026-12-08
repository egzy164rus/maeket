// Synthesized WebAudio SFX (no external audio network requests — works 100% offline & in sandbox)
class SoundEngine {
  constructor() {
    this.ctx = null;
    this.enabled = true;
  }

  init() {
    if (!this.ctx && typeof window !== 'undefined') {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      if (AudioCtx) {
        this.ctx = new AudioCtx();
      }
    }
    if (this.ctx && this.ctx.state === 'suspended') {
      this.ctx.resume().catch(() => {});
    }
  }

  tone(freq = 880, duration = 0.08, type = 'sine', gainVal = 0.12, slideTo = null) {
    if (!this.enabled) return;
    this.init();
    if (!this.ctx) return;
    try {
      const now = this.ctx.currentTime;
      const osc = this.ctx.createOscillator();
      const gain = this.ctx.createGain();
      osc.type = type;
      osc.frequency.setValueAtTime(freq, now);
      if (slideTo) {
        osc.frequency.exponentialRampToValueAtTime(slideTo, now + duration);
      }
      gain.gain.setValueAtTime(gainVal, now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + duration);
      osc.connect(gain);
      gain.connect(this.ctx.destination);
      osc.start(now);
      osc.stop(now + duration);
    } catch (_) {}
  }

  beepScanner() {
    // Classic supermarket barcode laser beep (high crisp 2150Hz)
    this.tone(2150, 0.09, 'square', 0.08);
  }

  drawerOpen() {
    // Cash register bell + drawer clack
    this.tone(1320, 0.22, 'triangle', 0.16);
    setTimeout(() => this.tone(1760, 0.28, 'sine', 0.12), 45);
  }

  coinDrop() {
    this.tone(1480, 0.06, 'triangle', 0.09, 1950);
  }

  billRustle() {
    this.tone(420, 0.05, 'sawtooth', 0.04, 280);
  }

  cardSwipe() {
    this.tone(600, 0.11, 'sine', 0.09, 1100);
  }

  pinKey() {
    this.tone(1040, 0.045, 'sine', 0.08);
  }

  errorBuzz() {
    this.tone(190, 0.22, 'sawtooth', 0.12, 140);
  }

  successChime() {
    this.tone(660, 0.1, 'sine', 0.11);
    setTimeout(() => this.tone(880, 0.14, 'sine', 0.12), 85);
    setTimeout(() => this.tone(1320, 0.2, 'sine', 0.12), 170);
  }

  cleanPop() {
    this.tone(520, 0.09, 'sine', 0.1, 960);
  }

  repairClank() {
    this.tone(320, 0.08, 'square', 0.08, 640);
    setTimeout(() => this.tone(780, 0.12, 'triangle', 0.1), 80);
  }
}

export const sfx = new SoundEngine();

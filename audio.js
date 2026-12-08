/**
 * audio.js
 * Clean Web Audio API sound synthesizer for chess interactions:
 * move, capture, check, castle, promote, game start, game over, and low-time tick.
 */

class SoundManager {
  constructor() {
    this.ctx = null;
    this.muted = localStorage.getItem('amethyst_chess_muted') === 'true';
  }

  /**
   * Lazily initializes or resumes the AudioContext after a user gesture.
   */
  ensureContext() {
    if (this.muted) return null;
    if (!this.ctx) {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      if (!AudioCtx) return null;
      this.ctx = new AudioCtx();
    }
    if (this.ctx.state === 'suspended') {
      this.ctx.resume().catch(() => {});
    }
    return this.ctx;
  }

  isMuted() {
    return this.muted;
  }

  setMuted(muted) {
    this.muted = Boolean(muted);
    localStorage.setItem('amethyst_chess_muted', String(this.muted));
    return this.muted;
  }

  toggleMute() {
    const next = this.setMuted(!this.muted);
    if (!next) {
      this.ensureContext();
      this.playMove();
    }
    return next;
  }

  /**
   * Internal helper: short filtered noise burst for realistic wooden tactile transient.
   */
  _playNoiseBurst(ctx, startTime, duration = 0.045, freq = 900, gainPeak = 0.18) {
    const sampleRate = ctx.sampleRate;
    const frameCount = Math.max(1, Math.floor(sampleRate * duration));
    const buffer = ctx.createBuffer(1, frameCount, sampleRate);
    const data = buffer.getChannelData(0);
    for (let i = 0; i < frameCount; i++) {
      // Exponentially decaying white noise
      const decay = Math.exp((-i / frameCount) * 5.5);
      data[i] = (Math.random() * 2 - 1) * decay;
    }

    const source = ctx.createBufferSource();
    source.buffer = buffer;

    const filter = ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.setValueAtTime(freq, startTime);
    filter.Q.setValueAtTime(1.6, startTime);

    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0.0001, startTime);
    gain.gain.linearRampToValueAtTime(gainPeak, startTime + 0.004);
    gain.gain.exponentialRampToValueAtTime(0.0001, startTime + duration);

    source.connect(filter);
    filter.connect(gain);
    gain.connect(ctx.destination);

    source.start(startTime);
    source.stop(startTime + duration + 0.01);
  }

  /**
   * Internal helper: clean pitched envelope tone.
   */
  _playTone(ctx, {
    type = 'sine',
    freqStart = 200,
    freqEnd = null,
    startTime = ctx.currentTime,
    duration = 0.09,
    gainPeak = 0.2,
    attack = 0.005
  }) {
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();

    osc.type = type;
    osc.frequency.setValueAtTime(freqStart, startTime);
    if (freqEnd !== null && freqEnd !== freqStart) {
      osc.frequency.exponentialRampToValueAtTime(Math.max(20, freqEnd), startTime + duration);
    }

    gain.gain.setValueAtTime(0.0001, startTime);
    gain.gain.linearRampToValueAtTime(gainPeak, startTime + attack);
    gain.gain.exponentialRampToValueAtTime(0.0001, startTime + duration);

    osc.connect(gain);
    gain.connect(ctx.destination);

    osc.start(startTime);
    osc.stop(startTime + duration + 0.015);
  }

  /**
   * Standard quiet piece placement sound (crisp wooden thock).
   */
  playMove(offsetSec = 0) {
    const ctx = this.ensureContext();
    if (!ctx) return;
    const t = ctx.currentTime + offsetSec;

    this._playNoiseBurst(ctx, t, 0.038, 1050, 0.16);
    this._playTone(ctx, {
      type: 'triangle',
      freqStart: 195,
      freqEnd: 92,
      startTime: t,
      duration: 0.068,
      gainPeak: 0.24,
      attack: 0.003
    });
  }

  /**
   * Piece capture sound (sharper snap + deeper body).
   */
  playCapture() {
    const ctx = this.ensureContext();
    if (!ctx) return;
    const t = ctx.currentTime;

    this._playNoiseBurst(ctx, t, 0.055, 1650, 0.26);
    this._playTone(ctx, {
      type: 'triangle',
      freqStart: 280,
      freqEnd: 78,
      startTime: t,
      duration: 0.095,
      gainPeak: 0.3,
      attack: 0.002
    });
    this._playTone(ctx, {
      type: 'sine',
      freqStart: 135,
      freqEnd: 58,
      startTime: t + 0.01,
      duration: 0.09,
      gainPeak: 0.22,
      attack: 0.004
    });
  }

  /**
   * Castling sound (two distinct crisp placements: King then Rook).
   */
  playCastle() {
    const ctx = this.ensureContext();
    if (!ctx) return;
    this.playMove(0);
    this.playMove(0.085);
  }

  /**
   * Check alert sound (tactile move + focused crystalline warning harmonic).
   */
  playCheck() {
    const ctx = this.ensureContext();
    if (!ctx) return;
    const t = ctx.currentTime;

    this.playMove(0);
    this._playTone(ctx, {
      type: 'sine',
      freqStart: 784, // G5
      freqEnd: 740,
      startTime: t + 0.015,
      duration: 0.18,
      gainPeak: 0.14,
      attack: 0.006
    });
    this._playTone(ctx, {
      type: 'triangle',
      freqStart: 1174.66, // D6
      freqEnd: 1108.73,
      startTime: t + 0.035,
      duration: 0.22,
      gainPeak: 0.1,
      attack: 0.008
    });
  }

  /**
   * Pawn promotion sound (bright ascending chime + placement).
   */
  playPromote() {
    const ctx = this.ensureContext();
    if (!ctx) return;
    const t = ctx.currentTime;

    this.playMove(0);
    const notes = [523.25, 659.25, 783.99, 1046.5]; // C5 E5 G5 C6
    notes.forEach((freq, idx) => {
      this._playTone(ctx, {
        type: 'sine',
        freqStart: freq,
        freqEnd: freq,
        startTime: t + idx * 0.045,
        duration: 0.18,
        gainPeak: 0.11,
        attack: 0.008
      });
    });
  }

  /**
   * Game start chime.
   */
  playGameStart() {
    const ctx = this.ensureContext();
    if (!ctx) return;
    const t = ctx.currentTime;

    this._playTone(ctx, {
      type: 'sine',
      freqStart: 440,
      startTime: t,
      duration: 0.14,
      gainPeak: 0.12
    });
    this._playTone(ctx, {
      type: 'sine',
      freqStart: 659.25,
      startTime: t + 0.075,
      duration: 0.22,
      gainPeak: 0.14
    });
  }

  /**
   * Game over cadence (positive triad for win, resolved minor/neutral for loss or draw).
   */
  playGameOver(outcome = 'draw') {
    const ctx = this.ensureContext();
    if (!ctx) return;
    const t = ctx.currentTime;

    let freqs;
    if (outcome === 'win') {
      freqs = [523.25, 659.25, 783.99, 1046.5]; // C major arpeggio
    } else if (outcome === 'loss') {
      freqs = [440, 392, 349.23, 293.66]; // Descending cadence
    } else {
      freqs = [440, 523.25, 587.33]; // Neutral draw cadence
    }

    freqs.forEach((freq, i) => {
      this._playTone(ctx, {
        type: 'triangle',
        freqStart: freq,
        startTime: t + i * 0.085,
        duration: 0.32,
        gainPeak: 0.13,
        attack: 0.01
      });
    });
  }

  /**
   * Subtle crisp click when queuing a pre-move on the board.
   */
  playPremoveQueue() {
    const ctx = this.ensureContext();
    if (!ctx) return;
    const t = ctx.currentTime;
    this._playNoiseBurst(ctx, t, 0.022, 1800, 0.1);
    this._playTone(ctx, {
      type: 'sine',
      freqStart: 580,
      freqEnd: 460,
      startTime: t,
      duration: 0.045,
      gainPeak: 0.09,
      attack: 0.002
    });
  }

  /**
   * Subtle soft cancel tick when clearing queued pre-moves.
   */
  playPremoveCancel() {
    const ctx = this.ensureContext();
    if (!ctx) return;
    const t = ctx.currentTime;
    this._playNoiseBurst(ctx, t, 0.018, 1100, 0.06);
    this._playTone(ctx, {
      type: 'sine',
      freqStart: 350,
      freqEnd: 210,
      startTime: t,
      duration: 0.042,
      gainPeak: 0.075,
      attack: 0.002
    });
  }

  /**
   * Crisp snappy pre-move execution sound (instantaneous Chess.com / Lichess style snap).
   */
  playPremoveExecute(isCapture = false) {
    const ctx = this.ensureContext();
    if (!ctx) return;
    const t = ctx.currentTime;

    this._playNoiseBurst(ctx, t, isCapture ? 0.05 : 0.032, isCapture ? 1950 : 1550, 0.24);
    this._playTone(ctx, {
      type: 'triangle',
      freqStart: isCapture ? 340 : 275,
      freqEnd: 98,
      startTime: t,
      duration: 0.062,
      gainPeak: 0.26,
      attack: 0.002
    });
    this._playTone(ctx, {
      type: 'sine',
      freqStart: 880,
      freqEnd: 660,
      startTime: t + 0.006,
      duration: 0.055,
      gainPeak: 0.09,
      attack: 0.003
    });
  }

  /**
   * Plays the appropriate sound for a chess.js verbose move object and resulting game state.
   */
  playForMove(move, { inCheck = false, isGameOver = false, isPremove = false } = {}) {
    if (!move) return;
    if (inCheck && !isGameOver) {
      this.playCheck();
      return;
    }
    if (move.promotion) {
      this.playPromote();
      return;
    }
    if (isPremove) {
      const wasCap = Boolean(move.captured || (move.flags && move.flags.includes('e')));
      this.playPremoveExecute(wasCap);
      return;
    }
    if (move.flags && (move.flags.includes('k') || move.flags.includes('q'))) {
      this.playCastle();
      return;
    }
    if (move.captured || (move.flags && move.flags.includes('e'))) {
      this.playCapture();
      return;
    }
    this.playMove();
  }
}

export const audio = new SoundManager();

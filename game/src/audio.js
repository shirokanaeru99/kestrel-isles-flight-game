// Every sound in Kestrel Isles is synthesized with WebAudio — there are no audio files.
//
// The engine is a sawtooth and a sub oscillator through a low-pass filter, its pitch and
// brightness following the propeller, with a slow chop laid over it. The wind is filtered
// noise that rises with airspeed. Bells mark a ring flown through, a thud and a rumble mark
// an arrival, and a soft pad-and-pluck score of my own chords plays underneath, scheduled
// a step ahead of the clock so it never stutters with the frame rate.

const CHORDS = [ // a gentle four-chord loop, each held four seconds (frequencies in Hz)
  [130.81, 196.00, 246.94, 329.63], // C3 G3 B3 E4 — Cmaj7
  [110.00, 164.81, 261.63, 329.63], // A2 E3 C4 E4 — Am7
  [87.31, 174.61, 220.00, 261.63], // F2 F3 A3 C4 — Fmaj7
  [98.00, 196.00, 246.94, 293.66], // G2 G3 B3 D4 — G6
];
const PENTATONIC = [261.63, 293.66, 329.63, 392.00, 440.00, 523.25]; // C D E G A C

export class SoundEngine {
  constructor() {
    this.ctx = null;
    this.muted = false;
    this.musicOn = true;
    this.beepClock = 0;
    this.musicClock = 0;
    this.chordIndex = 0;
    this.melodyStep = 2;
    this.nextNoteTime = 0;
  }

  /** Build the graph. Must be called from a user gesture; safe to call again. */
  start() {
    if (this.ctx) {
      if (this.ctx.state === 'suspended') this.ctx.resume();
      return;
    }
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return;
    const ctx = new AC();
    this.ctx = ctx;
    this.master = ctx.createGain();
    this.master.gain.value = this.muted ? 0 : 0.9;
    this.master.connect(ctx.destination);

    // Engine: two oscillators through one filter, chopped by a slow LFO on a gain.
    this.engineFilter = ctx.createBiquadFilter();
    this.engineFilter.type = 'lowpass';
    this.engineFilter.frequency.value = 420;
    this.engineGain = ctx.createGain();
    this.engineGain.gain.value = 0.0;
    const saw = ctx.createOscillator();
    saw.type = 'sawtooth';
    saw.frequency.value = 62;
    const sub = ctx.createOscillator();
    sub.type = 'square';
    sub.frequency.value = 31;
    const subGain = ctx.createGain();
    subGain.gain.value = 0.5;
    saw.connect(this.engineFilter);
    sub.connect(subGain);
    subGain.connect(this.engineFilter);
    this.engineFilter.connect(this.engineGain);
    this.engineGain.connect(this.master);
    saw.start();
    sub.start();
    this.engineOsc = saw;
    this.engineSub = sub;
    this.chop = ctx.createOscillator();
    this.chop.type = 'sine';
    this.chop.frequency.value = 11;
    this.chopGain = ctx.createGain();
    this.chopGain.gain.value = 0.012;
    this.chop.connect(this.chopGain);
    this.chopGain.connect(this.engineGain.gain);
    this.chop.start();

    // Wind: a looped noise buffer through a band-pass.
    const noiseBuffer = ctx.createBuffer(1, ctx.sampleRate * 2, ctx.sampleRate);
    const data = noiseBuffer.getChannelData(0);
    let last = 0;
    for (let i = 0; i < data.length; i += 1) {
      const white = Math.random() * 2 - 1;
      last = (last + 0.02 * white) / 1.02; // brownish, so the wind rumbles rather than hisses
      data[i] = last * 3.2;
    }
    this.noiseBuffer = noiseBuffer;
    const windSource = ctx.createBufferSource();
    windSource.buffer = noiseBuffer;
    windSource.loop = true;
    this.windFilter = ctx.createBiquadFilter();
    this.windFilter.type = 'bandpass';
    this.windFilter.frequency.value = 480;
    this.windFilter.Q.value = 0.6;
    this.windGain = ctx.createGain();
    this.windGain.gain.value = 0.0;
    windSource.connect(this.windFilter);
    this.windFilter.connect(this.windGain);
    this.windGain.connect(this.master);
    windSource.start();

    this.musicGain = ctx.createGain();
    this.musicGain.gain.value = 0.16;
    this.musicGain.connect(this.master);
    this.nextNoteTime = ctx.currentTime + 0.1;
  }

  setMuted(muted) {
    this.muted = muted;
    if (this.master) this.master.gain.setTargetAtTime(muted ? 0 : 0.9, this.ctx.currentTime, 0.05);
  }

  /** Per-frame levels: engine note from the propeller, wind from the airspeed. */
  update(dt, flight) {
    if (!this.ctx) return;
    const t = this.ctx.currentTime;
    const rpm = flight.rpm;
    this.engineOsc.frequency.setTargetAtTime(38 + rpm * 66, t, 0.06);
    this.engineSub.frequency.setTargetAtTime(19 + rpm * 33, t, 0.06);
    this.engineFilter.frequency.setTargetAtTime(260 + rpm * 1050, t, 0.08);
    this.chop.frequency.setTargetAtTime(6 + rpm * 17, t, 0.1);
    const engineLevel = flight.onGround && flight.airspeed < 1 && rpm < 0.3 ? 0.018 : 0.028 + rpm * 0.05;
    this.engineGain.gain.setTargetAtTime(engineLevel, t, 0.09);
    const windLevel = Math.min(0.20, Math.pow(flight.airspeed / 62, 2) * 0.20);
    this.windGain.gain.setTargetAtTime(windLevel, t, 0.12);
    this.windFilter.frequency.setTargetAtTime(320 + flight.airspeed * 13, t, 0.12);
    if (flight.stalled) {
      this.beepClock -= dt;
      if (this.beepClock <= 0) {
        this.beepClock = 0.34;
        this.blip(1180, 0.07, 0.05, 'square');
      }
    }
    if (this.musicOn) this.scheduleMusic();
  }

  /** Keep the pad chords and the plucked melody a few notes ahead of the clock. */
  scheduleMusic() {
    const ctx = this.ctx;
    while (this.nextNoteTime < ctx.currentTime + 0.35) {
      const at = Math.max(this.nextNoteTime, ctx.currentTime + 0.02);
      if (this.musicClock % 16 === 0) this.padChord(CHORDS[this.chordIndex % CHORDS.length], at, 4.4);
      if (this.musicClock % 16 === 0) this.chordIndex += 1;
      // A pluck on some eighth notes, wandering the pentatonic scale with rests.
      if (this.musicClock % 2 === 0 && Math.random() < 0.62) {
        this.melodyStep += Math.floor(Math.random() * 5) - 2;
        this.melodyStep = Math.max(0, Math.min(PENTATONIC.length - 1, this.melodyStep));
        this.pluck(PENTATONIC[this.melodyStep] * (Math.random() < 0.25 ? 2 : 1), at);
      }
      this.musicClock += 1;
      this.nextNoteTime += 0.25;
    }
  }

  padChord(notes, at, seconds) {
    const ctx = this.ctx;
    for (const freq of notes) {
      const osc = ctx.createOscillator();
      osc.type = 'triangle';
      osc.frequency.value = freq;
      const gain = ctx.createGain();
      gain.gain.setValueAtTime(0, at);
      gain.gain.linearRampToValueAtTime(0.05, at + 1.1);
      gain.gain.setValueAtTime(0.05, at + seconds - 1.2);
      gain.gain.linearRampToValueAtTime(0, at + seconds);
      osc.connect(gain);
      gain.connect(this.musicGain);
      osc.start(at);
      osc.stop(at + seconds + 0.05);
    }
  }

  pluck(freq, at) {
    const ctx = this.ctx;
    const osc = ctx.createOscillator();
    osc.type = 'sine';
    osc.frequency.value = freq;
    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0.11, at);
    gain.gain.exponentialRampToValueAtTime(0.001, at + 0.9);
    osc.connect(gain);
    gain.connect(this.musicGain);
    osc.start(at);
    osc.stop(at + 1);
  }

  blip(freq, seconds, level, type = 'sine') {
    if (!this.ctx) return;
    const ctx = this.ctx;
    const at = ctx.currentTime;
    const osc = ctx.createOscillator();
    osc.type = type;
    osc.frequency.value = freq;
    const gain = ctx.createGain();
    gain.gain.setValueAtTime(level, at);
    gain.gain.exponentialRampToValueAtTime(0.001, at + seconds);
    osc.connect(gain);
    gain.connect(this.master);
    osc.start(at);
    osc.stop(at + seconds + 0.02);
  }

  /** The two-bell chime of a ring flown through cleanly. */
  ringChime() {
    if (!this.ctx) return;
    this.blip(1318.5, 0.5, 0.10);
    setTimeout(() => this.blip(1975.5, 0.7, 0.08), 70);
  }

  /** A missed ring: one low, disappointed note. */
  ringMissed() { this.blip(233, 0.3, 0.07, 'triangle'); }

  /** UI tick for menus. */
  click() { this.blip(660, 0.06, 0.05, 'triangle'); }

  /** The thud of an arrival; strength 0..1 by how hard it was. */
  touchdown(strength) {
    if (!this.ctx) return;
    const ctx = this.ctx;
    const at = ctx.currentTime;
    const osc = ctx.createOscillator();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(88, at);
    osc.frequency.exponentialRampToValueAtTime(38, at + 0.22);
    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0.22 + strength * 0.3, at);
    gain.gain.exponentialRampToValueAtTime(0.001, at + 0.3);
    osc.connect(gain);
    gain.connect(this.master);
    osc.start(at);
    osc.stop(at + 0.32);
    this.noiseBurst(0.12, 300, 0.10 + strength * 0.12);
  }

  /** A short burst of the noise buffer through a low-pass: dust, spray, wreckage. */
  noiseBurst(seconds, cutoff, level) {
    if (!this.ctx) return;
    const ctx = this.ctx;
    const at = ctx.currentTime;
    const source = ctx.createBufferSource();
    source.buffer = this.noiseBuffer;
    source.playbackRate.value = 0.7 + Math.random() * 0.5;
    const filter = ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.value = cutoff;
    const gain = ctx.createGain();
    gain.gain.setValueAtTime(level, at);
    gain.gain.exponentialRampToValueAtTime(0.001, at + seconds);
    source.connect(filter);
    filter.connect(gain);
    gain.connect(this.master);
    source.start(at);
    source.stop(at + seconds + 0.05);
  }

  crash() {
    if (!this.ctx) return;
    this.noiseBurst(0.8, 900, 0.32);
    this.blip(196, 0.7, 0.16, 'sawtooth');
    setTimeout(() => this.noiseBurst(0.5, 300, 0.14), 160);
  }
}

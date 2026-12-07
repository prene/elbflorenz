/**
 * Elbflorenz – synthesized audio engine.
 *
 * Pure Web Audio API, zero dependencies, zero audio files: every sound is
 * built from oscillators, shared noise buffers, filters and envelopes.
 *
 * Routing:
 *   one-shots / engine / skid / siren ──> sfxBus ──┐
 *   radio stations ──> car-radio EQ + comp ──> musicBus ──┤
 *                                                   master ──> gentle compressor ──> destination
 *
 * Every public method is a safe no-op until unlock() succeeded (or when the
 * browser has no AudioContext at all) and never throws.
 */

export type SfxName =
  | 'pistol' | 'smg' | 'shotgun' | 'rocket' | 'explosion' | 'crash_light' | 'crash_heavy'
  | 'punch' | 'scream' | 'pickup' | 'cash' | 'mission_start' | 'mission_pass' | 'mission_fail'
  | 'wanted_up' | 'door' | 'horn' | 'splash' | 'busted' | 'wasted' | 'checkpoint' | 'ui'
  | 'empty' | 'ricochet' | 'glass' | 'flame' | 'respray';

export type EngineKind = 'small' | 'car' | 'sport' | 'truck';

// ═══════════════════════════════════════════════════════════════════════════
//  Small helpers
// ═══════════════════════════════════════════════════════════════════════════

const clamp = (v: number, lo: number, hi: number): number => (v < lo ? lo : v > hi ? hi : v);
const lerp = (a: number, b: number, t: number): number => a + (b - a) * t;
const num = (v: unknown, d: number): number => (typeof v === 'number' && Number.isFinite(v) ? v : d);
const mtof = (m: number): number => 440 * Math.pow(2, (m - 69) / 12);
const mod = (a: number, n: number): number => ((a % n) + n) % n;
const EPS = 0.0001;
const MAX_VOICES = 24;

type Rng = () => number;

/** Small, fast seeded PRNG. */
function mulberry32(seed: number): Rng {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const rint = (r: Rng, n: number): number => Math.floor(r() * n);
function pick<T>(r: Rng, a: readonly T[]): T {
  return a[Math.floor(r() * a.length) % a.length];
}
function wpick<T>(r: Rng, items: readonly (readonly [T, number])[]): T {
  let sum = 0;
  for (const it of items) sum += it[1];
  let x = r() * sum;
  for (const it of items) {
    x -= it[1];
    if (x <= 0) return it[0];
  }
  return items[items.length - 1][0];
}

// ── music theory ──────────────────────────────────────────────────────────
const MAJOR: readonly number[] = [0, 2, 4, 5, 7, 9, 11];
const MINOR: readonly number[] = [0, 2, 3, 5, 7, 8, 10];
const HMINOR: readonly number[] = [0, 2, 3, 5, 7, 8, 11];

/** Semitone offset of (possibly negative / multi-octave) scale degree d. */
function sdeg(sc: readonly number[], d: number): number {
  const n = sc.length;
  return Math.floor(d / n) * 12 + sc[mod(d, n)];
}
/** Midi note with pitch class of `pc` nearest to `target`. */
function nearPc(pc: number, target: number): number {
  const below = target - mod(target - pc, 12);
  return target - below > 6 ? below + 12 : below;
}
/** Smallest midi note strictly above x with the pitch class of p. */
function above(x: number, p: number): number {
  const d = mod(p - x, 12);
  return x + (d === 0 ? 12 : d);
}

// ═══════════════════════════════════════════════════════════════════════════
//  Shared noise buffers
// ═══════════════════════════════════════════════════════════════════════════

type NoiseKind = 'white' | 'pink' | 'brown';
type NoiseBank = Record<NoiseKind, AudioBuffer>;

function makeNoiseBank(c: BaseAudioContext): NoiseBank {
  const sr = c.sampleRate;
  const len = Math.floor(sr * 2);
  const xf = Math.floor(sr * 0.05); // loop-seam crossfade
  const mk = (gen: () => number): AudioBuffer => {
    const raw = new Float32Array(len + xf);
    for (let i = 0; i < raw.length; i++) raw[i] = gen();
    const b = c.createBuffer(1, len, sr);
    const d = b.getChannelData(0);
    for (let i = 0; i < len; i++) {
      if (i < xf) {
        const a = i / xf;
        d[i] = raw[i] * a + raw[len + i] * (1 - a);
      } else d[i] = raw[i];
    }
    let peak = 0;
    for (let i = 0; i < len; i++) peak = Math.max(peak, Math.abs(d[i]));
    if (peak > 0) {
      const k = 0.95 / peak;
      for (let i = 0; i < len; i++) d[i] *= k;
    }
    return b;
  };
  const white = mk(() => Math.random() * 2 - 1);
  let b0 = 0, b1 = 0, b2 = 0, b3 = 0, b4 = 0, b5 = 0, b6 = 0;
  const pink = mk(() => {
    const w = Math.random() * 2 - 1;
    b0 = 0.99886 * b0 + w * 0.0555179;
    b1 = 0.99332 * b1 + w * 0.0750759;
    b2 = 0.969 * b2 + w * 0.153852;
    b3 = 0.8665 * b3 + w * 0.3104856;
    b4 = 0.55 * b4 + w * 0.5329522;
    b5 = -0.7616 * b5 - w * 0.016898;
    const out = b0 + b1 + b2 + b3 + b4 + b5 + b6 + w * 0.5362;
    b6 = w * 0.115926;
    return out;
  });
  let last = 0;
  const brown = mk(() => {
    const w = Math.random() * 2 - 1;
    last = (last + 0.02 * w) * 0.997; // leaky integrator: brown-ish without DC drift
    return last;
  });
  return { white, pink, brown };
}

// ═══════════════════════════════════════════════════════════════════════════
//  Node lifetime handling
// ═══════════════════════════════════════════════════════════════════════════

/** Where short-lived nodes go, and who cleans them up. */
interface Sink {
  readonly dest: AudioNode;
  add(src: AudioScheduledSourceNode, nodes: AudioNode[], end: number): void;
}

function disconnectAll(nodes: readonly AudioNode[]): void {
  for (const n of nodes) {
    try {
      n.disconnect();
    } catch {
      /* already disconnected */
    }
  }
}

/** Fire-and-forget sink: disconnects the nodes when the source has ended. */
function autoSink(dest: AudioNode): Sink {
  return {
    dest,
    add(src, nodes) {
      if (nodes.length) src.onended = () => disconnectAll(nodes);
    },
  };
}

/** One-shot SFX voice (also a Sink, so instruments can render into it). */
class Voice implements Sink {
  readonly nodes: AudioNode[] = [];
  readonly srcs: AudioScheduledSourceNode[] = [];
  end: number;
  last: AudioScheduledSourceNode | null = null;
  stolen = false;
  released = false;
  constructor(
    readonly dest: GainNode,
    readonly pan: StereoPannerNode | null,
    readonly start: number,
    readonly vol: number,
    public pitch: number,
  ) {
    this.end = start;
  }
  add(src: AudioScheduledSourceNode, nodes: AudioNode[], end: number): void {
    this.srcs.push(src);
    for (const n of nodes) this.nodes.push(n);
    if (end >= this.end) {
      this.end = end;
      this.last = src;
    }
  }
}

// ── envelopes ─────────────────────────────────────────────────────────────

/** Attack / hold / exponential decay. Returns the end time. */
function envPerc(p: AudioParam, t: number, peak: number, a: number, hold: number, d: number): number {
  const pk = Math.max(peak, 0.0002);
  const aa = Math.max(a, 0.0005);
  p.setValueAtTime(EPS, t);
  p.linearRampToValueAtTime(pk, t + aa);
  if (hold > 0) p.setValueAtTime(pk, t + aa + hold);
  const end = t + aa + hold + Math.max(d, 0.005);
  p.exponentialRampToValueAtTime(EPS, end);
  return end;
}

/** Attack / decay-to-sustain / release after `dur`. Returns the end time. */
function envASR(p: AudioParam, t: number, peak: number, a: number, sus: number, dur: number, rel: number): number {
  const dd = Math.max(dur, 0.01);
  const aa = clamp(a, 0.001, dd * 0.5);
  p.setValueAtTime(0, t);
  p.linearRampToValueAtTime(peak, t + aa);
  p.setTargetAtTime(peak * sus, t + aa, Math.max(0.02, (dd - aa) * 0.3));
  p.setTargetAtTime(0, t + dd, Math.max(0.005, rel / 5));
  return t + dd + rel;
}

// ── primitive generators (shared by SFX and music) ────────────────────────

interface ToneOpts {
  type?: OscillatorType;
  f: number;
  f2?: number;
  sweep?: number;
  at?: number;
  a?: number;
  hold?: number;
  d: number;
  g: number;
  detune?: number;
  ft?: BiquadFilterType;
  ff?: number;
  ff2?: number;
  fq?: number;
  vib?: number; // cents
  vibRate?: number;
}

function fclamp(c: BaseAudioContext, f: number): number {
  return clamp(f, 10, c.sampleRate * 0.45);
}

function tone(c: AudioContext, s: Sink, t0: number, o: ToneOpts, pm = 1): number {
  const t = t0 + (o.at ?? 0);
  const osc = c.createOscillator();
  osc.type = o.type ?? 'sine';
  osc.frequency.setValueAtTime(fclamp(c, o.f * pm), t);
  const sweep = Math.max(0.005, o.sweep ?? o.d);
  if (o.f2 !== undefined) osc.frequency.exponentialRampToValueAtTime(fclamp(c, o.f2 * pm), t + sweep);
  if (o.detune) osc.detune.setValueAtTime(o.detune, t);
  const g = c.createGain();
  const end = envPerc(g.gain, t, o.g, o.a ?? 0.002, o.hold ?? 0, o.d) + 0.02;
  const nodes: AudioNode[] = [osc, g];
  let head: AudioNode = osc;
  if (o.ft) {
    const fl = c.createBiquadFilter();
    fl.type = o.ft;
    fl.Q.value = o.fq ?? 0.7;
    fl.frequency.setValueAtTime(fclamp(c, (o.ff ?? 1000) * pm), t);
    if (o.ff2 !== undefined) fl.frequency.exponentialRampToValueAtTime(fclamp(c, o.ff2 * pm), t + sweep);
    head.connect(fl);
    head = fl;
    nodes.push(fl);
  }
  head.connect(g);
  g.connect(s.dest);
  if (o.vib) {
    const l = c.createOscillator();
    l.frequency.value = o.vibRate ?? 6;
    const lg = c.createGain();
    lg.gain.value = o.vib;
    l.connect(lg);
    lg.connect(osc.detune);
    l.start(t);
    l.stop(end);
    nodes.push(l, lg);
  }
  osc.start(t);
  osc.stop(end);
  s.add(osc, nodes, end);
  return end;
}

interface NoiseOpts {
  buf?: NoiseKind;
  at?: number;
  a?: number;
  hold?: number;
  d: number;
  g: number;
  ft?: BiquadFilterType;
  f?: number;
  f2?: number;
  q?: number;
  sweep?: number;
  ft2?: BiquadFilterType;
  fb?: number;
  qb?: number;
}

function noise(c: AudioContext, nb: NoiseBank, s: Sink, t0: number, o: NoiseOpts, pm = 1): number {
  const t = t0 + (o.at ?? 0);
  const src = c.createBufferSource();
  src.buffer = nb[o.buf ?? 'white'];
  src.loop = true;
  const g = c.createGain();
  const end = envPerc(g.gain, t, o.g, o.a ?? 0.001, o.hold ?? 0, o.d) + 0.02;
  const nodes: AudioNode[] = [src, g];
  let head: AudioNode = src;
  if (o.ft) {
    const fl = c.createBiquadFilter();
    fl.type = o.ft;
    fl.Q.value = o.q ?? 0.7;
    fl.frequency.setValueAtTime(fclamp(c, (o.f ?? 1000) * pm), t);
    if (o.f2 !== undefined) fl.frequency.exponentialRampToValueAtTime(fclamp(c, o.f2 * pm), t + Math.max(0.005, o.sweep ?? o.d));
    head.connect(fl);
    head = fl;
    nodes.push(fl);
  }
  if (o.ft2) {
    const fl = c.createBiquadFilter();
    fl.type = o.ft2;
    fl.Q.value = o.qb ?? 0.7;
    fl.frequency.setValueAtTime(fclamp(c, (o.fb ?? 1000) * pm), t);
    head.connect(fl);
    head = fl;
    nodes.push(fl);
  }
  head.connect(g);
  g.connect(s.dest);
  src.start(t, Math.random() * 1.9);
  src.stop(end);
  s.add(src, nodes, end);
  return end;
}

// ═══════════════════════════════════════════════════════════════════════════
//  Instruments (used by the radio and by the musical SFX jingles)
// ═══════════════════════════════════════════════════════════════════════════

class Instr {
  /** Transposition in semitones (used for SFX pitch). */
  tr = 0;
  constructor(readonly c: AudioContext, readonly nb: NoiseBank, readonly s: Sink) {}

  private hz(m: number): number {
    return mtof(m + this.tr);
  }
  private osc(type: OscillatorType, f: number, t: number, detune = 0): OscillatorNode {
    const o = this.c.createOscillator();
    o.type = type;
    o.frequency.setValueAtTime(fclamp(this.c, f), t);
    if (detune) o.detune.setValueAtTime(detune, t);
    return o;
  }
  private filt(type: BiquadFilterType, f: number, q: number, t: number): BiquadFilterNode {
    const b = this.c.createBiquadFilter();
    b.type = type;
    b.frequency.setValueAtTime(fclamp(this.c, f), t);
    b.Q.setValueAtTime(q, t);
    return b;
  }
  private noiseSrc(t: number, kind: NoiseKind = 'white'): AudioBufferSourceNode {
    const s = this.c.createBufferSource();
    s.buffer = this.nb[kind];
    s.loop = true;
    s.start(t, Math.random() * 1.9);
    return s;
  }
  /** Delayed vibrato LFO on the detune params of `targets`. */
  private vib(t: number, end: number, delay: number, cents: number, rate: number, targets: OscillatorNode[], nodes: AudioNode[]): void {
    if (end - t <= delay + 0.08) return;
    const l = this.c.createOscillator();
    l.frequency.setValueAtTime(rate, t);
    const lg = this.c.createGain();
    lg.gain.setValueAtTime(0, t);
    lg.gain.setValueAtTime(0, t + delay);
    lg.gain.linearRampToValueAtTime(cents, t + delay + 0.25);
    l.connect(lg);
    for (const o of targets) lg.connect(o.detune);
    l.start(t);
    l.stop(end);
    nodes.push(l, lg);
  }

  // ── drums ───────────────────────────────────────────────────────────────
  kick(t: number, vel: number, f0 = 150, f1 = 45, decay = 0.38, click = 0): void {
    tone(this.c, this.s, t, { f: f0, f2: f1, sweep: 0.07, a: 0.002, d: decay, g: vel });
    if (click > 0) noise(this.c, this.nb, this.s, t, { ft: 'highpass', f: 3000, a: 0.0005, d: 0.012, g: click });
  }
  tom(t: number, vel: number, f: number): void {
    tone(this.c, this.s, t, { f: f * 1.6, f2: f, sweep: 0.05, a: 0.002, d: 0.28, g: vel });
    noise(this.c, this.nb, this.s, t, { ft: 'bandpass', f: f * 6, q: 1, d: 0.05, g: vel * 0.25 });
  }
  snare(t: number, vel: number, body = 190, decay = 0.16, gated = false): void {
    const c = this.c;
    tone(c, this.s, t, { type: 'triangle', f: body * 1.4, f2: body, sweep: 0.03, d: 0.09, g: vel * 0.55 });
    if (!gated) {
      noise(c, this.nb, this.s, t, { ft: 'highpass', f: 1300, ft2: 'lowpass', fb: 9000, d: decay, g: vel * 0.85 });
      return;
    }
    // 80s gated snare: bright body that sustains, then is cut off hard
    const src = this.noiseSrc(t);
    const hp = this.filt('highpass', 900, 0.7, t);
    const lp = this.filt('lowpass', 7000, 0.7, t);
    const g = c.createGain();
    g.gain.setValueAtTime(EPS, t);
    g.gain.linearRampToValueAtTime(vel, t + 0.002);
    g.gain.setTargetAtTime(vel * 0.45, t + 0.002, 0.06);
    g.gain.setTargetAtTime(0, t + 0.2, 0.01);
    src.connect(hp);
    hp.connect(lp);
    lp.connect(g);
    g.connect(this.s.dest);
    src.stop(t + 0.28);
    this.s.add(src, [src, hp, lp, g], t + 0.28);
  }
  hat(t: number, vel: number, open: boolean): void {
    noise(this.c, this.nb, this.s, t, { ft: 'highpass', f: open ? 6500 : 7500, a: 0.0008, d: open ? 0.22 : 0.035, g: vel });
  }
  clap(t: number, vel: number): void {
    const c = this.c;
    const src = this.noiseSrc(t);
    const bp = this.filt('bandpass', 1150, 1.3, t);
    const g = c.createGain();
    const p = g.gain;
    p.setValueAtTime(EPS, t);
    for (let i = 0; i < 3; i++) {
      const tt = t + i * 0.011;
      p.setValueAtTime(vel, tt);
      p.exponentialRampToValueAtTime(vel * 0.15, tt + 0.009);
    }
    p.setValueAtTime(vel * 0.8, t + 0.033);
    p.exponentialRampToValueAtTime(EPS, t + 0.2);
    src.connect(bp);
    bp.connect(g);
    g.connect(this.s.dest);
    src.stop(t + 0.22);
    this.s.add(src, [src, bp, g], t + 0.22);
  }
  ride(t: number, vel: number): void {
    noise(this.c, this.nb, this.s, t, { ft: 'bandpass', f: 5600, q: 2.2, a: 0.001, d: 0.45, g: vel });
    tone(this.c, this.s, t, { type: 'square', f: 3150, ft: 'highpass', ff: 2500, a: 0.001, d: 0.35, g: vel * 0.06 });
  }
  brush(t: number, vel: number, len = 0.14): void {
    noise(this.c, this.nb, this.s, t, { buf: 'pink', ft: 'bandpass', f: 3200, q: 0.6, a: 0.02, d: len, g: vel });
  }
  crash(t: number, vel: number): void {
    noise(this.c, this.nb, this.s, t, { ft: 'highpass', f: 4500, a: 0.001, d: 1.4, g: vel });
    noise(this.c, this.nb, this.s, t, { ft: 'bandpass', f: 7200, q: 1, a: 0.001, d: 0.8, g: vel * 0.5 });
  }

  // ── pitched voices ──────────────────────────────────────────────────────
  /** Sustained bass with a filter envelope. */
  bass(t: number, midi: number, dur: number, vel: number, type: OscillatorType = 'sawtooth', cut = 300, env = 1200, q = 4, fdec = 0.08): void {
    const c = this.c;
    const o = this.osc(type, this.hz(midi), t);
    const lp = this.filt('lowpass', cut + env, q, t);
    lp.frequency.setTargetAtTime(fclamp(c, cut), t + 0.004, fdec);
    const g = c.createGain();
    const end = envASR(g.gain, t, vel, 0.004, 0.7, dur, 0.05);
    o.connect(lp);
    lp.connect(g);
    g.connect(this.s.dest);
    o.start(t);
    o.stop(end);
    this.s.add(o, [o, lp, g], end);
  }
  /** Squelchy resonant acid bass; optional glide into the next note. */
  acid(t: number, midi: number, dur: number, vel: number, cut: number, q: number, accent: boolean, wave: OscillatorType, glide: number | null, glideAt: number): void {
    const c = this.c;
    const o = this.osc(wave, this.hz(midi), t);
    if (glide !== null) {
      o.frequency.setValueAtTime(this.hz(midi), glideAt);
      o.frequency.exponentialRampToValueAtTime(this.hz(glide), glideAt + 0.06);
    }
    const lp = this.filt('lowpass', cut * (accent ? 3.4 : 2.3), q, t);
    lp.frequency.setTargetAtTime(fclamp(c, cut * 0.55), t + 0.003, accent ? 0.13 : 0.07);
    const g = c.createGain();
    const end = envASR(g.gain, t, vel * (accent ? 1.35 : 1), 0.003, 0.8, dur, 0.03);
    o.connect(lp);
    lp.connect(g);
    g.connect(this.s.dest);
    o.start(t);
    o.stop(end);
    this.s.add(o, [o, lp, g], end);
  }
  /** Lead synth: two detuned oscillators, lowpass, delayed vibrato. */
  lead(t: number, midi: number, dur: number, vel: number, type: OscillatorType = 'square', cut = 3000, vibCents = 14): void {
    const c = this.c;
    const f = this.hz(midi);
    const o1 = this.osc(type, f, t, -5);
    const o2 = this.osc(type === 'triangle' ? 'sine' : 'sawtooth', f, t, 6);
    const lp = this.filt('lowpass', cut, 1, t);
    const g = c.createGain();
    const end = envASR(g.gain, t, vel * 0.6, 0.012, 0.75, dur, 0.12);
    o1.connect(lp);
    o2.connect(lp);
    lp.connect(g);
    g.connect(this.s.dest);
    const nodes: AudioNode[] = [o1, o2, lp, g];
    if (vibCents > 0) this.vib(t, end, 0.16, vibCents, 5.6, [o1, o2], nodes);
    o1.start(t);
    o2.start(t);
    o1.stop(end);
    o2.stop(end);
    this.s.add(o1, [], end);
    this.s.add(o2, nodes, end);
  }
  /** Slow-attack pad of detuned saws through a lowpass. */
  pad(t: number, notes: readonly number[], dur: number, vel: number, cut = 1600, attack = 0.3): void {
    if (!notes.length) return;
    const c = this.c;
    const lp = this.filt('lowpass', cut * 0.5, 0.6, t);
    lp.frequency.linearRampToValueAtTime(fclamp(c, cut), t + Math.min(dur * 0.6, 2));
    const g = c.createGain();
    const end = envASR(g.gain, t, vel / (notes.length * 1.4), attack, 1, dur, 0.5);
    lp.connect(g);
    g.connect(this.s.dest);
    const nodes: AudioNode[] = [lp, g];
    const oscs: OscillatorNode[] = [];
    for (const m of notes) {
      for (const d of [-9, 9]) {
        const o = this.osc('sawtooth', this.hz(m), t, d);
        o.connect(lp);
        o.start(t);
        o.stop(end);
        oscs.push(o);
        nodes.push(o);
      }
    }
    for (let i = 0; i < oscs.length - 1; i++) this.s.add(oscs[i], [], end);
    this.s.add(oscs[oscs.length - 1], nodes, end);
  }
  /** Short plucked note with a closing lowpass. */
  pluck(t: number, midi: number, vel: number, type: OscillatorType = 'square', decay = 0.2, cut = 2500, q = 1.5): void {
    tone(this.c, this.s, t, { type, f: this.hz(midi), a: 0.002, d: decay, g: vel, ft: 'lowpass', ff: cut * 1.8, ff2: cut * 0.35, sweep: decay * 0.7, fq: q });
  }
  /** Techno chord stab. */
  stab(t: number, notes: readonly number[], vel: number, cut = 2800): void {
    if (!notes.length) return;
    const c = this.c;
    const lp = this.filt('lowpass', cut, 5, t);
    lp.frequency.setTargetAtTime(fclamp(c, cut * 0.15), t + 0.004, 0.06);
    const g = c.createGain();
    const end = envPerc(g.gain, t, vel / notes.length, 0.003, 0.02, 0.26) + 0.02;
    lp.connect(g);
    g.connect(this.s.dest);
    const nodes: AudioNode[] = [lp, g];
    let last: OscillatorNode | null = null;
    for (const m of notes) {
      const o = this.osc('sawtooth', this.hz(m), t, (Math.random() - 0.5) * 14);
      o.connect(lp);
      o.start(t);
      o.stop(end);
      nodes.push(o);
      if (last) this.s.add(last, [], end);
      last = o;
    }
    if (last) this.s.add(last, nodes, end);
  }
  /** Twangy banjo-ish pluck. */
  banjo(t: number, midi: number, vel: number): void {
    const f = this.hz(midi);
    tone(this.c, this.s, t, { type: 'sawtooth', f, a: 0.001, d: 0.22, g: vel, ft: 'bandpass', ff: 1800, fq: 1.1 });
    tone(this.c, this.s, t, { type: 'square', f: f * 2, a: 0.001, d: 0.05, g: vel * 0.3, ft: 'highpass', ff: 2200 });
  }
  /** Upright-bass-ish pluck for the walking bass. */
  upright(t: number, midi: number, dur: number, vel: number): void {
    const f = this.hz(midi);
    tone(this.c, this.s, t, { type: 'sawtooth', f, a: 0.004, d: Math.min(0.55, dur + 0.15), g: vel, ft: 'lowpass', ff: 900, ff2: 380, sweep: 0.12, fq: 1.2 });
    tone(this.c, this.s, t, { type: 'sine', f, a: 0.004, d: Math.min(0.5, dur + 0.1), g: vel * 0.6 });
  }
  /** Brass (trumpet-ish): saws with a filter envelope, optional fall-off. */
  brass(t: number, midi: number, dur: number, vel: number, fall = false, bright = 0.7): void {
    const c = this.c;
    const f = this.hz(midi);
    const rel = fall ? 0.18 : 0.07;
    const o1 = this.osc('sawtooth', f, t, -5);
    const o2 = this.osc('sawtooth', f, t, 5);
    if (fall) {
      for (const o of [o1, o2]) {
        o.frequency.setValueAtTime(f, t + dur - 0.02);
        o.frequency.exponentialRampToValueAtTime(f * 0.7, t + dur + rel);
      }
    }
    const lp = this.filt('lowpass', 350, 1.4, t);
    lp.frequency.linearRampToValueAtTime(fclamp(c, 500 + 3200 * bright), t + 0.05);
    lp.frequency.setTargetAtTime(fclamp(c, 400 + 1600 * bright), t + 0.05, 0.15);
    const g = c.createGain();
    const end = envASR(g.gain, t, vel * 0.6, 0.025, 0.8, dur, rel);
    o1.connect(lp);
    o2.connect(lp);
    lp.connect(g);
    g.connect(this.s.dest);
    const nodes: AudioNode[] = [o1, o2, lp, g];
    if (dur > 0.3) this.vib(t, end, 0.14, 16, 5.3, [o1, o2], nodes);
    o1.start(t);
    o2.start(t);
    o1.stop(end);
    o2.stop(end);
    this.s.add(o1, [], end);
    this.s.add(o2, nodes, end);
  }
  /** Reed (clarinet-ish): square through a soft lowpass with vibrato. */
  reed(t: number, midi: number, dur: number, vel: number): void {
    const c = this.c;
    const o = this.osc('square', this.hz(midi), t);
    const lp = this.filt('lowpass', 1900, 0.9, t);
    const g = c.createGain();
    const end = envASR(g.gain, t, vel, 0.03, 0.85, dur, 0.06);
    o.connect(lp);
    lp.connect(g);
    g.connect(this.s.dest);
    const nodes: AudioNode[] = [o, lp, g];
    if (dur > 0.3) this.vib(t, end, 0.12, 12, 4.8, [o], nodes);
    o.start(t);
    o.stop(end);
    this.s.add(o, nodes, end);
  }
  /** Harpsichord-like pluck: bright, fast decay, damped when the "key" is released. */
  hpsi(t: number, midi: number, vel: number, dur: number, click = true): void {
    const c = this.c;
    const f = this.hz(midi);
    const natural = clamp(1.5 - (midi - 48) * 0.03, 0.35, 1.6);
    const d = Math.min(natural, Math.max(0.08, dur + 0.1));
    const o1 = this.osc('sawtooth', f, t);
    const o2 = this.osc('square', f * 2, t);
    const g2 = c.createGain();
    g2.gain.value = 0.25;
    const lp = this.filt('lowpass', Math.min(f * 16 + 2000, 14000), 1.2, t);
    lp.frequency.setTargetAtTime(fclamp(c, f * 3 + 400), t + 0.002, 0.12);
    const g = c.createGain();
    const end = envPerc(g.gain, t, vel, 0.001, 0, d) + 0.02;
    o1.connect(lp);
    o2.connect(g2);
    g2.connect(lp);
    lp.connect(g);
    g.connect(this.s.dest);
    o1.start(t);
    o2.start(t);
    o1.stop(end);
    o2.stop(end);
    this.s.add(o1, [], end);
    this.s.add(o2, [o1, o2, g2, lp, g], end);
    if (click) noise(c, this.nb, this.s, t, { ft: 'highpass', f: 3500, a: 0.0005, d: 0.008, g: vel * 0.2 });
  }
  /** Radio tuning noise: swept static + whistle. */
  tuning(t: number, len: number, vel: number): void {
    noise(this.c, this.nb, this.s, t, { ft: 'bandpass', f: 3200, f2: 700, sweep: len, q: 1.4, a: 0.01, d: len, g: vel });
    noise(this.c, this.nb, this.s, t, { ft: 'highpass', f: 5000, a: 0.005, d: len * 0.6, g: vel * 0.35 });
    tone(this.c, this.s, t, { f: 3400, f2: 800, sweep: len, a: 0.01, d: len, g: vel * 0.12, vib: 60, vibRate: 23 });
  }
}

// ═══════════════════════════════════════════════════════════════════════════
//  Radio: step sequencer + procedural stations
// ═══════════════════════════════════════════════════════════════════════════

type Ev = (t: number) => void;

abstract class Station {
  protected steps: Ev[][] = [];
  protected pos = 0;
  protected sectionNo = 0;
  readonly stepDur: number;
  constructor(
    protected readonly ins: Instr,
    protected readonly r: Rng,
    readonly bpm: number,
    protected readonly bars: number,
    protected readonly swing: number,
  ) {
    this.stepDur = 15 / bpm;
  }
  protected get total(): number {
    return this.bars * 16;
  }
  /** Start a fresh section on the next tick (called when tuned in). */
  restart(): void {
    this.pos = 0;
  }
  protected at(step: number, ev: Ev): void {
    if (step >= 0 && step < this.steps.length) this.steps[step].push(ev);
  }
  /** Schedule one 16th step at audio time t. */
  tick(t: number): void {
    if (this.pos === 0) {
      this.steps = [];
      for (let i = 0; i < this.total; i++) this.steps.push([]);
      this.compose();
      this.sectionNo++;
    }
    const off = this.swing > 0.5 && this.pos % 4 === 2 ? (this.swing - 0.5) * 4 * this.stepDur : 0;
    const evs = this.steps[this.pos];
    this.pos = (this.pos + 1) % this.total;
    if (evs) for (const ev of evs) ev(t + off);
  }
  protected abstract compose(): void;
}

// ── 0: Elbwelle 101,3 – 80s synth-pop ─────────────────────────────────────

/** Motif note: s = start step, l = length (steps); ct → v is a chord-tone index, else a scale step. */
interface Mn {
  s: number;
  l: number;
  ct: boolean;
  v: number;
}

const SW_PROGS: readonly (readonly number[])[] = [
  [0, 5, 2, 6], [0, 6, 5, 6], [5, 6, 0, 0], [0, 3, 5, 4], [0, 5, 3, 6],
  [0, 2, 6, 5], [5, 3, 0, 6], [0, 3, 6, 2], [0, 5, 6, 4],
];
const CT_OFF: readonly number[] = [0, 2, 4, 7];

class SynthwaveStation extends Station {
  private key: number;
  private prog: readonly number[];
  private motif: Mn[] = [];
  private bassStyle = 0;
  private kickExtra: readonly number[] = [];
  private arpPat: readonly number[] = [0, 1, 2, 3];
  private arpRate = 1;

  constructor(ins: Instr, r: Rng) {
    super(ins, r, 108, 8, 0.5);
    this.key = pick(r, [9, 4, 2, 7, 0, 5, 11]);
    this.prog = pick(r, SW_PROGS);
    this.newMotif();
  }

  private newMotif(): void {
    const r = this.r;
    const out: Mn[] = [];
    let s = r() < 0.35 ? 2 : 0;
    while (s < 30) {
      let l: number = wpick(r, [[2, 4], [4, 2.5], [6, 1], [1, 0.7], [3, 1]]);
      if (s + l > 30) l = 30 - s;
      if (out.length > 0 && r() < 0.15) {
        s += 2;
        continue;
      }
      const strong = s % 4 === 0;
      out.push(strong || r() < 0.4 ? { s, l, ct: true, v: rint(r, 4) } : { s, l, ct: false, v: pick(r, [-2, -1, -1, 1, 1, 2]) });
      s += l;
    }
    this.motif = out;
    this.bassStyle = wpick(r, [[0, 1], [1, 1], [2, 1], [3, 0.7], [4, 1.6], [5, 1.2]]);
    this.kickExtra = pick(r, [[], [10], [6], [14], [3, 10], [7]]);
    this.arpPat = pick(r, [[0, 1, 2, 3], [0, 1, 2, 3, 2, 1], [3, 2, 1, 0], [0, 2, 1, 3], [0, 1, 3, 1, 2, 1]]);
    this.arpRate = r() < 0.7 ? 1 : 2;
  }

  private get leadBase(): number {
    return 60 + (this.key > 5 ? this.key - 12 : this.key);
  }

  /** Render motif notes onto the grid; returns the last scale degree. */
  private realize(notes: readonly Mn[], bar0: number, stepBase: number, startDeg: number, vel: number, shift: number, type: OscillatorType, cut: number): number {
    const sd = this.stepDur;
    let prev = startDeg;
    for (const n of notes) {
      const bar = bar0 + Math.floor(n.s / 16);
      const cd = this.prog[bar % 4];
      let d: number;
      if (n.ct) {
        const want = cd + CT_OFF[(n.v + shift) % 4];
        d = want + 7 * Math.round((prev - want) / 7);
      } else d = prev + n.v;
      while (d < 5) d += 7;
      while (d > 14) d -= 7;
      prev = d;
      const midi = this.leadBase + sdeg(MINOR, d);
      const step = stepBase + n.s;
      const dur = n.l * sd * 0.92;
      this.at(step, (t) => this.ins.lead(t, midi, dur, vel, type, cut, 14));
      if (step + 3 < this.total) this.at(step + 3, (t) => this.ins.lead(t, midi, dur * 0.8, vel * 0.28, type, cut * 0.7, 0));
    }
    return prev;
  }

  protected compose(): void {
    const r = this.r, ins = this.ins, sd = this.stepDur, n = this.sectionNo;
    if (n % 4 === 0) {
      if (n > 0) {
        this.key = mod(this.key + pick(r, [0, 5, 7, -2, 3]), 12);
        this.prog = pick(r, SW_PROGS);
      }
      this.newMotif();
    } else if (r() < 0.25) this.prog = pick(r, SW_PROGS);

    const ph = n % 4;
    const type = n === 0 ? 'intro' : ph === 1 || ph === 3 ? 'chorus' : ph === 2 && r() < 0.5 ? 'break' : 'verse';
    const drums = type === 'verse' || type === 'chorus';
    const fourFloor = type === 'chorus' && r() < 0.35;
    const arp = type === 'intro' || type === 'verse' || (type === 'chorus' && r() < 0.45) || (type === 'break' && r() < 0.5);
    const lead = type === 'chorus' || (type === 'break' && r() < 0.6);
    const padVel = type === 'break' ? 0.16 : type === 'chorus' ? 0.12 : 0.1;
    const padCut = type === 'chorus' ? 2200 : 1500;

    for (let b = 0; b < 8; b++) {
      const bs = b * 16;
      const cd = this.prog[b % 4];
      const pcs = [0, 2, 4].map((i) => this.key + sdeg(MINOR, cd + i));
      const padNotes = pcs.map((pc) => nearPc(pc, 62)).sort((x, y) => x - y);
      this.at(bs, (t) => ins.pad(t, padNotes, 16 * sd * 1.02, padVel, padCut, type === 'break' ? 0.6 : 0.25));

      // bass
      const root = 36 + mod(pcs[0], 12);
      if (type === 'break' || type === 'intro') {
        if (type === 'intro' && b >= 4) {
          for (let s = 0; s < 16; s += 2) this.at(bs + s, (t) => ins.bass(t, root, sd * 1.6, 0.26, 'sawtooth', 220, 900, 6, 0.1));
        } else this.at(bs, (t) => ins.bass(t, root, sd * 15, 0.22, 'sawtooth', 180, 400, 2, 0.4));
      } else {
        // arpeggio tones: root, fifth, octave, tenth
        const arpB = [0, pcs[2] - pcs[0], 12, pcs[1] - pcs[0] + 12];
        for (let s = 0; s < 16; s++) {
          let oct = 0, vel = 0;
          switch (this.bassStyle) {
            case 0: if (s % 2 === 0) vel = s % 8 === 0 ? 0.36 : 0.3; break;
            case 1: if (s % 2 === 0) { vel = 0.32; oct = s % 4 === 2 ? 12 : 0; } break;
            case 2: if (s % 4 !== 1) vel = s % 4 === 0 ? 0.36 : 0.26; break;
            case 3: vel = s % 2 === 0 ? 0.32 : 0.22; break;
            case 4: if (s % 2 === 0) { vel = s % 8 === 0 ? 0.36 : 0.3; oct = arpB[[0, 1, 2, 1, 0, 1, 2, 3][s >> 1]]; } break;
            default: vel = s % 4 === 0 ? 0.34 : 0.24; oct = s % 2 === 0 ? arpB[[0, 1, 2, 1][(s >> 1) % 4]] : 0; break;
          }
          if (vel <= 0) continue;
          if (b % 4 === 3 && s === 14 && this.bassStyle < 4) oct = 12;
          const m = root + oct;
          const v = vel;
          const len = this.bassStyle === 3 || this.bassStyle === 5 ? 0.8 : 1.6;
          this.at(bs + s, (t) => ins.bass(t, m, sd * len, v, 'sawtooth', 240, 1500, 7, 0.09));
        }
      }

      // drums
      if (drums) {
        const kicks = fourFloor ? [0, 4, 8, 12] : [0, 8, ...this.kickExtra];
        for (const s of kicks) this.at(bs + s, (t) => ins.kick(t, 0.72, 140, 45, 0.36));
        for (const s of [4, 12]) this.at(bs + s, (t) => ins.snare(t, 0.42, 200, 0.2, true));
        for (let s = 0; s < 16; s++) {
          if (s % 2 === 0) {
            const v = s % 4 === 2 ? 0.13 : 0.09;
            this.at(bs + s, (t) => ins.hat(t, v, false));
          } else if (type === 'chorus') this.at(bs + s, (t) => ins.hat(t, 0.05, false));
        }
        if (b % 2 === 1) this.at(bs + 14, (t) => ins.hat(t, 0.08, true));
        if (b === 0 && type === 'chorus') this.at(bs, (t) => ins.crash(t, 0.16));
        if (b === 7) {
          if (r() < 0.5) {
            [12, 13, 14, 15].forEach((s, i) => this.at(bs + s, (t) => ins.tom(t, 0.45, 180 - i * 28)));
          } else {
            for (let s = 12; s < 16; s++) {
              const v = 0.12 + (s - 12) * 0.06;
              this.at(bs + s, (t) => ins.snare(t, v, 200, 0.1));
            }
          }
        }
      } else if (type === 'intro' || (type === 'break' && b >= 4)) {
        for (let s = 0; s < 16; s += 2) this.at(bs + s, (t) => ins.hat(t, 0.06, false));
        if (type === 'break' && b === 7) {
          for (let s = 8; s < 16; s++) {
            const v = 0.06 + (s - 8) * 0.035;
            this.at(bs + s, (t) => ins.snare(t, v, 200, 0.1));
          }
        }
      }

      // arpeggio with a dotted-8th "echo"
      if (arp) {
        const notes = [...padNotes, padNotes[0] + 12].map((m) => m + 12);
        let k = 0;
        for (let s = 0; s < 16; s += this.arpRate) {
          const m = notes[this.arpPat[k++ % this.arpPat.length] % notes.length];
          const v = s % 4 === 0 ? 0.11 : 0.08;
          this.at(bs + s, (t) => ins.pluck(t, m, v, 'square', 0.16, 2400, 2));
          if (bs + s + 3 < this.total) this.at(bs + s + 3, (t) => ins.pluck(t, m, v * 0.35, 'square', 0.14, 1800, 1));
        }
      }
    }

    // catchy lead: A A' A B over two-bar motif rhythm
    if (lead) {
      const wave: OscillatorType = type === 'break' ? 'triangle' : 'square';
      const vel = type === 'break' ? 0.17 : 0.15;
      const cut = type === 'break' ? 2400 : 3200;
      const start = 7;
      this.realize(this.motif, 0, 0, start, vel, 0, wave, cut);
      this.realize(this.motif, 2, 32, start, vel, 1, wave, cut);
      this.realize(this.motif, 4, 64, start, vel, 0, wave, cut);
      const ending = this.motif.filter((m) => m.s < 14).concat([{ s: 16, l: 12, ct: true, v: 0 }]);
      this.realize(ending, 6, 96, start, vel, 0, wave, cut);
    }
  }
}

// ── 1: Neustadt Techno ────────────────────────────────────────────────────

interface AcidStep {
  on: boolean;
  n: number;
  acc: boolean;
  slide: boolean;
}

class TechnoStation extends Station {
  private key: number;
  private pat: AcidStep[] = [];
  private wave: OscillatorType = 'sawtooth';
  private stabChord: readonly number[] = [0, 3, 7, 10];
  private stabSteps: readonly number[] = [3, 11];
  private readonly acidIns: Instr;

  constructor(ins: Instr, r: Rng) {
    super(ins, r, 128, 16, 0.5);
    this.key = pick(r, [9, 7, 5, 2, 0, 4]);
    // acid bass gets its own soft-clipping bus
    const c = ins.c;
    const bus = c.createGain();
    bus.gain.value = 0.75;
    const sh = c.createWaveShaper();
    const curve = new Float32Array(1024);
    for (let i = 0; i < curve.length; i++) {
      const x = (i / (curve.length - 1)) * 2 - 1;
      curve[i] = Math.tanh(2.4 * x) / Math.tanh(2.4);
    }
    sh.curve = curve;
    const post = c.createGain();
    post.gain.value = 0.8;
    bus.connect(sh);
    sh.connect(post);
    post.connect(ins.s.dest);
    this.acidIns = new Instr(c, ins.nb, autoSink(bus));
    this.newPattern();
  }

  private newPattern(): void {
    const r = this.r;
    const pool = [0, 0, 0, 0, 12, 12, 3, 7, 10, 5, -2, 15];
    this.pat = [];
    for (let i = 0; i < 16; i++) {
      this.pat.push({ on: i === 0 || r() < 0.6, n: i === 0 ? 0 : pick(r, pool), acc: r() < 0.3, slide: r() < 0.18 });
    }
    this.wave = r() < 0.65 ? 'sawtooth' : 'square';
    this.stabChord = pick(r, [[0, 3, 7, 10], [0, 3, 7, 12], [0, 5, 7, 10], [0, 3, 7, 14]]);
    this.stabSteps = pick(r, [[3, 11], [6, 14], [2, 10, 26], [14, 30], [0, 3, 6], [10, 27]]);
  }

  private mutated(): AcidStep[] {
    const r = this.r;
    const p = this.pat.map((s) => ({ ...s }));
    const k = 1 + rint(r, 15);
    p[k].on = !p[k].on;
    p[k].n = pick(r, [0, 12, 3, 7, 10]);
    if (r() < 0.5) {
      const j = 1 + rint(r, 15);
      p[j].acc = !p[j].acc;
    }
    return p;
  }

  protected compose(): void {
    const r = this.r, ins = this.ins, sd = this.stepDur, n = this.sectionNo, total = this.total;
    const phase = n % 4;
    if (phase === 0 && n > 0) {
      this.newPattern();
      if (r() < 0.4) this.key = pick(r, [9, 7, 5, 2, 0, 4]);
    }
    const type = (['build', 'peak', 'break', 'drive'] as const)[phase];
    const root = 36 + this.key;

    // 16-bar filter sweep shapes
    const shape = (x: number): number => {
      switch (type) {
        case 'build': return x;
        case 'peak': return Math.sin(Math.PI * x);
        case 'break': return 1 - 0.85 * Math.sin(Math.PI * x);
        default: return 0.5 - 0.5 * Math.cos(2 * Math.PI * x * 4);
      }
    };
    const lo = type === 'build' ? 160 : 260;
    const hi = type === 'build' ? 1700 : 2900;
    const q = type === 'peak' ? 17 : 13;

    for (let bar = 0; bar < 16; bar++) {
      const bs = bar * 16;
      // drums
      const kickOn = type !== 'break';
      if (kickOn) for (const s of [0, 4, 8, 12]) this.at(bs + s, (t) => ins.kick(t, 0.85, 165, 46, 0.42, 0.22));
      const clapOn = type === 'peak' || type === 'drive' || (type === 'build' && bar >= 8) || (type === 'break' && bar % 2 === 1 && bar < 14);
      if (clapOn) for (const s of type === 'break' ? [12] : [4, 12]) this.at(bs + s, (t) => ins.clap(t, 0.42));
      const openOn = type === 'peak' || type === 'drive' || (type === 'build' && bar >= 4);
      if (openOn) for (const s of [2, 6, 10, 14]) this.at(bs + s, (t) => ins.hat(t, 0.13, true));
      if (type === 'peak' || type === 'drive') {
        for (let s = 0; s < 16; s++) {
          const v = s % 4 === 2 ? 0 : s % 2 === 0 ? 0.06 : 0.035;
          if (v > 0) this.at(bs + s, (t) => ins.hat(t, v, false));
        }
      } else if (type === 'build') {
        for (let s = 0; s < 16; s += 2) this.at(bs + s, (t) => ins.hat(t, 0.05, false));
      }
      if (bar === 0 && (type === 'peak' || type === 'drive')) this.at(bs, (t) => ins.crash(t, 0.18));
      if (type === 'break' && bar >= 14) {
        const rate = bar === 14 ? 2 : 1;
        for (let s = 0; s < 16; s += rate) {
          const v = 0.08 + ((bar - 14) * 16 + s) / 32 * 0.35;
          this.at(bs + s, (t) => ins.clap(t, v));
        }
      }

      // acid line
      const p = bar % 4 === 3 && r() < 0.5 ? this.mutated() : this.pat;
      const silent = type === 'break' && bar >= 6 && bar < 8;
      if (!silent) {
        let skip = false;
        for (let i = 0; i < 16; i++) {
          if (skip) {
            skip = false;
            continue;
          }
          const st = p[i];
          if (!st.on) continue;
          const step = bs + i;
          const cut = lo + (hi - lo) * shape(step / total) + (type === 'drive' ? 0 : 120 * Math.sin(step * 0.39));
          const midi = root + st.n;
          let glide: number | null = null;
          let len = 0.55;
          if (st.slide && i < 15 && p[i + 1].on) {
            glide = root + p[i + 1].n;
            len = 2;
            skip = true;
          }
          const dur = len * sd;
          const acc = st.acc;
          const wave = this.wave;
          this.at(step, (t) => this.acidIns.acid(t, midi, dur, acc ? 0.26 : 0.19, cut, q, acc, wave, glide, t + sd * 0.85));
        }
      }

      // stabs
      if ((type === 'peak' && bar >= 4) || (type === 'break' && bar < 12) || (type === 'drive' && bar % 8 >= 4)) {
        if (bar % 2 === 0) {
          const notes = this.stabChord.map((x) => 48 + this.key + x);
          for (const s of this.stabSteps) {
            const v = type === 'break' ? 0.16 : 0.12;
            this.at(bs + s, (t) => ins.stab(t, notes, v, type === 'break' ? 1800 : 2800));
          }
        }
      }
      // breakdown pad
      if (type === 'break' && bar % 4 === 0) {
        const notes = [0, 3, 7, 10].map((x) => nearPc(this.key + x, 62));
        this.at(bs, (t) => ins.pad(t, notes, 64 * sd, 0.15, 1400, 1.2));
      }
    }
  }
}

// ── 2: Dixieland Dresden ──────────────────────────────────────────────────

type Q = '6' | '7' | 'm7' | 'dim';
const QUAL: Record<Q, readonly number[]> = { '6': [0, 4, 7, 9], '7': [0, 4, 7, 10], m7: [0, 3, 7, 10], dim: [0, 3, 6, 9] };
type Chord = readonly [number, Q];
const DIXIE: readonly (readonly Chord[])[] = [
  [[0, '6'], [0, '6'], [9, '7'], [9, '7'], [2, '7'], [2, '7'], [7, '7'], [7, '7']],
  [[0, '6'], [9, '7'], [2, 'm7'], [7, '7'], [0, '6'], [9, '7'], [2, 'm7'], [7, '7']],
  [[0, '6'], [0, '7'], [5, '6'], [6, 'dim'], [0, '6'], [9, '7'], [2, '7'], [7, '7']],
  [[4, '7'], [4, '7'], [9, '7'], [9, '7'], [2, '7'], [2, '7'], [7, '7'], [7, '7']],
  [[0, '6'], [7, '7'], [7, '7'], [0, '6'], [0, '7'], [5, '6'], [7, '7'], [0, '6']],
  [[0, '6'], [9, 'm7'], [2, 'm7'], [7, '7'], [4, 'm7'], [9, '7'], [2, '7'], [7, '7']],
];

class DixieStation extends Station {
  private key: number;
  private bassPrev = 41;
  private tpPrev = 70;
  private clPrev = 79;

  constructor(ins: Instr, r: Rng) {
    super(ins, r, 180, 8, 0.64);
    this.key = pick(r, [10, 5, 3, 0, 7]);
  }

  private tones(ch: Chord): number[] {
    return QUAL[ch[1]].map((x) => this.key + ch[0] + x);
  }

  private chordToneNear(tones: readonly number[], target: number, avoid: number): number {
    let best = target, bd = 1e9;
    for (const pc of tones) {
      const m = nearPc(pc, target);
      const d = Math.abs(m - target) + (m === avoid ? 3 : 0);
      if (d < bd) {
        bd = d;
        best = m;
      }
    }
    return best;
  }

  private scaleStep(m: number, dir: number): number {
    let x = m + dir;
    for (let i = 0; i < 3; i++) {
      const pc = mod(x - this.key, 12);
      if (MAJOR.includes(pc) || (pc === 3 && this.r() < 0.35)) return x;
      x += dir;
    }
    return x;
  }

  /** Four walking-bass quarter notes for one bar. */
  private walk(ch: Chord, next: Chord): number[] {
    const r = this.r;
    const tones = this.tones(ch);
    const fold = (m: number): number => {
      while (m > 53) m -= 12;
      while (m < 34) m += 12;
      return m;
    };
    const first = fold(nearPc(tones[0], this.bassPrev));
    const out = [first];
    let prev = first;
    let dir = first > 46 ? -1 : first < 40 ? 1 : r() < 0.5 ? -1 : 1;
    for (let k = 1; k < 3; k++) {
      const cands: number[] = [];
      for (const pc of tones) {
        for (const o of [-12, 0, 12]) {
          const m = nearPc(pc, prev) + o;
          const d = (m - prev) * dir;
          if (d > 0 && d <= 7) cands.push(m);
        }
      }
      let m: number;
      if (cands.length) {
        cands.sort((a, b) => Math.abs(a - prev) - Math.abs(b - prev));
        m = cands.length > 1 && r() < 0.3 ? cands[1] : cands[0];
      } else {
        dir = -dir;
        m = prev + dir * 2;
      }
      m = fold(m);
      out.push(m);
      prev = m;
    }
    const target = nearPc(this.key + next[0], prev);
    let app = target === prev ? target + 2 : target + (prev < target ? -1 : 1);
    if (r() < 0.25) app = target + 7 - (target + 7 > 53 ? 12 : 0); // dominant instead of chromatic approach
    app = fold(app);
    out.push(app);
    this.bassPrev = app;
    return out;
  }

  protected compose(): void {
    const r = this.r, ins = this.ins, sd = this.stepDur, n = this.sectionNo;
    if (n % 3 === 0 && n > 0) this.key = pick(r, [10, 5, 3, 0, 7]);
    const prog = pick(r, DIXIE);
    const mode = n % 3 === 0 ? 'ens' : pick(r, ['tp', 'cl', 'ens', 'tp', 'cl'] as const);
    const stop = mode !== 'ens' && r() < 0.18;

    for (let b = 0; b < 8; b++) {
      const bs = b * 16;
      const ch = prog[b];
      const tones = this.tones(ch);
      const stopBar = stop && b < 6;
      // walking bass
      const w = this.walk(ch, prog[(b + 1) % 8]);
      for (let k = 0; k < 4; k++) {
        if (stopBar && k > 0) continue;
        const m = w[k];
        const v = k % 2 === 0 ? 0.42 : 0.36;
        this.at(bs + k * 4, (t) => ins.upright(t, m, sd * 3.6, v));
      }
      // banjo
      const voicing = tones.map((x) => nearPc(x, 61)).sort((x, y) => x - y);
      const strums = stopBar ? [0] : mode === 'ens' ? [0, 4, 8, 12] : [4, 12];
      for (const s of strums) {
        const v = s % 8 === 4 ? 0.075 : 0.05;
        this.at(bs + s, (t) => voicing.forEach((m, i) => ins.banjo(t + i * 0.012, m, v)));
      }
      // drums
      if (stopBar) {
        this.at(bs, (t) => {
          ins.ride(t, 0.1);
          ins.kick(t, 0.3, 110, 50, 0.3);
        });
      } else {
        for (const s of [0, 4, 8, 12]) this.at(bs + s, (t) => ins.ride(t, 0.075));
        for (const s of [6, 14]) this.at(bs + s, (t) => ins.ride(t, 0.05));
        for (const s of [4, 12]) {
          this.at(bs + s, (t) => {
            ins.brush(t, 0.13, 0.14);
            ins.hat(t, 0.04, false);
          });
        }
        for (const s of [0, 8]) this.at(bs + s, (t) => ins.kick(t, 0.22, 100, 50, 0.25));
        if (r() < 0.3) {
          const s = pick(r, [2, 6, 10, 14]);
          this.at(bs + s, (t) => ins.snare(t, 0.07, 220, 0.08));
        }
        if (b === 7) this.at(bs + 14, (t) => ins.snare(t, 0.2, 220, 0.12));
      }
    }

    if (mode === 'ens') {
      this.improvise(prog, 'tp', 0.88, 62, 79, 0.15, 'melody');
      this.improvise(prog, 'cl', 0.75, 72, 89, 0.06, 'obbligato');
    } else if (mode === 'tp') {
      this.improvise(prog, 'tp', 0.8, 60, 81, 0.16, 'solo');
    } else {
      this.improvise(prog, 'cl', 0.85, 64, 91, 0.11, 'solo');
    }
  }

  /** Swung improvisation in 2-bar phrases on an 8th-note grid. */
  private improvise(prog: readonly Chord[], inst: 'tp' | 'cl', density: number, lo: number, hi: number, vel: number, style: 'melody' | 'solo' | 'obbligato'): void {
    const r = this.r, ins = this.ins, sd = this.stepDur;
    let prev = clamp(inst === 'tp' ? this.tpPrev : this.clPrev, lo + 3, hi - 3);
    let dir = r() < 0.5 ? 1 : -1;
    const lens: readonly (readonly [number, number])[] =
      style === 'melody' ? [[2, 3], [3, 1.5], [4, 1.5], [1, 1]] :
      style === 'obbligato' ? [[1, 5], [2, 1]] :
      [[1, 4], [2, 2], [3, 1], [4, 0.6]];
    for (let ph = 0; ph < 8; ph += 2) {
      let e = r() < 0.35 ? 1 + rint(r, 2) : 0;
      const endE = 16 - (style === 'obbligato' ? 1 : 1 + rint(r, 3));
      while (e < endE) {
        let len: number = wpick(r, lens);
        if (e + len > endE) len = endE - e;
        const bar = ph + (e >> 3);
        const tones = this.tones(prog[bar]);
        const last = e + len >= endE;
        if (!last && r() > density) {
          e += len;
          continue;
        }
        let m: number;
        if (e % 2 === 0 || last || style === 'obbligato') {
          m = this.chordToneNear(tones, prev + dir * (style === 'obbligato' ? 3 : 2), prev);
        } else m = this.scaleStep(prev, dir);
        while (m > hi) m -= 12;
        while (m < lo) m += 12;
        if (m >= hi - 2) dir = -1;
        else if (m <= lo + 2) dir = 1;
        else if (r() < 0.22) dir = -dir;
        prev = m;
        const step = bar * 16 + (e & 7) * 2;
        const dur = len * 2 * sd * (last ? 1.2 : 0.88);
        const fall = inst === 'tp' && last && r() < 0.3;
        if (inst === 'tp') this.at(step, (t) => ins.brass(t, m, dur, vel, fall, 0.75));
        else this.at(step, (t) => ins.reed(t, m, dur, vel));
        e += len;
      }
    }
    if (inst === 'tp') this.tpPrev = prev;
    else this.clPrev = prev;
  }
}

// ── 3: Klassik Elbflorenz – baroque harpsichord ───────────────────────────

const BQ_MAJOR: readonly (readonly number[])[] = [
  [0, 3, 6, 2, 5, 1, 4, 0],
  [0, 5, 3, 4, 0, 5, 1, 4],
  [0, 3, 1, 4, 0, 3, 4, 0],
  [0, 5, 1, 4, 2, 5, 3, 4],
  [0, 3, 6, 2, 5, 1, 4, 4],
];
const BQ_MINOR: readonly (readonly number[])[] = [
  [0, 3, 6, 2, 5, 1, 4, 0],
  [0, 5, 3, 4, 0, 3, 4, 0],
  [0, 3, 6, 2, 5, 3, 4, 4],
  [0, 4, 5, 2, 3, 0, 4, 0],
];
/** [step, length, diatonic offset from chord root | 'P' = passing tone to next root] */
type BassPat = readonly (readonly [number, number, number | 'P'])[];
const BQ_BASS: readonly BassPat[] = [
  [[0, 4, 0], [4, 4, 4], [8, 4, 7], [12, 4, 'P']],
  [[0, 4, 0], [4, 4, 2], [8, 4, 4], [12, 4, 'P']],
  [[0, 2, 0], [2, 2, 7], [4, 2, 0], [6, 2, 7], [8, 2, 0], [10, 2, 7], [12, 2, 0], [14, 2, 7]],
  [[0, 6, 0], [6, 2, -1], [8, 4, -3], [12, 4, 'P']],
];
const BQ_BASS_SLOW: readonly BassPat[] = [
  [[0, 8, 0], [8, 8, 4]],
  [[0, 8, 0], [8, 4, -3], [12, 4, 'P']],
];
const BQ_CADENCE: BassPat = [[0, 4, 0], [4, 4, 4], [8, 8, 0]];
const BQ_RHYTHMS: readonly (readonly number[])[] = [
  [2, 2, 2, 2, 2, 2, 2, 2],
  [1, 1, 2, 1, 1, 2, 2, 2, 4],
  [4, 2, 2, 4, 4],
  [1, 1, 1, 1, 2, 2, 1, 1, 1, 1, 4],
  [3, 1, 2, 2, 3, 1, 4],
  [2, 1, 1, 2, 1, 1, 2, 2, 4],
];
const FIGS: readonly (readonly number[])[] = [
  [0, 1, 2, 3, 2, 1, 2, 3, 0, 1, 2, 3, 2, 1, 2, 3],
  [0, 2, 1, 2, 0, 2, 1, 2, 0, 2, 1, 2, 0, 2, 1, 2],
  [0, 1, 2, 3, 0, 1, 2, 3, 0, 1, 2, 3, 0, 1, 2, 3],
  [3, 2, 1, 0, 3, 2, 1, 0, 3, 2, 1, 0, 3, 2, 1, 0],
  [0, 2, 3, 2, 1, 2, 3, 2, 0, 2, 3, 2, 1, 2, 3, 2],
  [0, 1, 2, 1, 3, 2, 1, 2, 0, 1, 2, 1, 3, 2, 1, 2],
];
const MEL_LO = 65;
const MEL_HI = 88;

interface SeqNote {
  s: number;
  l: number;
  off: number;
}

class BaroqueStation extends Station {
  private home: number;
  private key: number;
  private minor = false;
  private melPrev = 74;
  private melDir = -1;
  private bassDeg = 24;

  constructor(ins: Instr, r: Rng) {
    super(ins, r, 96, 8, 0.5);
    this.home = pick(r, [0, 2, 5, 7, 9, 10]);
    this.key = this.home;
  }

  private sc(cd: number): readonly number[] {
    return this.minor ? (mod(cd, 7) === 4 ? HMINOR : MINOR) : MAJOR;
  }
  /** Midi for absolute scale degree d (degree 35 ≈ middle C octave) within chord cd's scale. */
  private dm(d: number, cd: number): number {
    return this.key + sdeg(this.sc(cd), d);
  }

  private makeMotif(): SeqNote[] {
    const r = this.r;
    const rhythm = pick(r, BQ_RHYTHMS);
    let off = pick(r, [0, 2, 4, 7]);
    const out: SeqNote[] = [];
    let s = 0;
    for (const l of rhythm) {
      out.push({ s, l, off });
      const ns = s + l;
      if (ns % 4 === 0) {
        const cands = [-3, 0, 2, 4, 7, 9].filter((c) => Math.abs(c - off) <= 3 && c !== off);
        off = cands.length ? pick(r, cands) : off + pick(r, [-1, 1]);
      } else off += pick(r, [-1, 1, -1, 1, 2, -2]);
      off = clamp(off, -3, 10);
      s = ns;
    }
    return out;
  }

  protected compose(): void {
    const r = this.r, ins = this.ins, sd = this.stepDur, n = this.sectionNo;
    if (n % 4 === 0) {
      if (n > 0) this.home = pick(r, [0, 2, 5, 7, 9, 10]);
      this.key = this.home;
      this.minor = r() < 0.2;
    } else {
      const x = r();
      if (x < 0.35) { this.key = mod(this.home + 7, 12); this.minor = false; }
      else if (x < 0.65) { this.key = mod(this.home + 9, 12); this.minor = true; }
      else if (x < 0.8) { this.key = mod(this.home + 5, 12); this.minor = false; }
      else { this.key = this.home; this.minor = false; }
    }
    const prog = pick(r, this.minor ? BQ_MINOR : BQ_MAJOR);
    const texture = n === 0 ? 'fig' : pick(r, ['duo', 'fig', 'seq', 'figmel', 'seq'] as const);
    const bassPat = pick(r, texture === 'fig' ? BQ_BASS_SLOW : BQ_BASS);
    const figPat = pick(r, FIGS);
    const motif = this.makeMotif();
    const bassAt: number[] = new Array<number>(this.total).fill(48);

    for (let b = 0; b < 8; b++) {
      const bs = b * 16;
      const cd = prog[b];
      const nd = prog[(b + 1) % 8];
      const cadence = b === 7;
      this.bassBar(cd, nd, cadence ? BQ_CADENCE : bassPat, bs, 0.22, bassAt);

      if (cadence) {
        const tones = [0, 2, 4].map((i) => this.dm(cd + i, cd));
        let best = this.melPrev, bd = 1e9;
        for (const pc of tones) {
          const m = nearPc(pc, this.melPrev);
          const d = Math.abs(m - this.melPrev) + (pc === tones[0] ? -1 : 0);
          if (m >= MEL_LO && m <= MEL_HI && d < bd) { bd = d; best = m; }
        }
        const m = best;
        this.melPrev = m;
        this.at(bs, (t) => ins.hpsi(t, m, 0.2, 14 * sd));
        const v = this.voicing(cd);
        this.at(bs, (t) => v.forEach((x, i) => ins.hpsi(t + 0.035 * (i + 1), x, 0.1, 14 * sd, false)));
        continue;
      }
      if (texture === 'seq') this.seqBar(motif, cd, bs, 0.2);
      else if (texture === 'duo') this.freeBar(cd, bs, bassAt, pick(r, BQ_RHYTHMS), 0.2);
      else if (texture === 'figmel') this.freeBar(cd, bs, bassAt, pick(r, BQ_RHYTHMS.slice(0, 3)), 0.19);
      else this.longBar(cd, bs, 0.17);

      if (texture === 'fig' || texture === 'figmel') {
        const v = this.voicing(cd);
        const rate = texture === 'fig' ? 1 : 2;
        const vel = texture === 'fig' ? 0.12 : 0.1;
        for (let s = 0; s < 16; s += rate) {
          const m = v[figPat[s] % v.length];
          this.at(bs + s, (t) => ins.hpsi(t, m, vel, rate * sd * 1.6, false));
        }
      }
    }
  }

  /** Close-position chord (root, third, fifth, octave) around middle C. */
  private voicing(cd: number): number[] {
    const r0 = nearPc(this.dm(cd, cd), 60);
    return [r0, above(r0, this.dm(cd + 2, cd)), above(r0, this.dm(cd + 4, cd)), r0 + 12];
  }

  private bassBar(cd: number, nd: number, pat: BassPat, bs: number, vel: number, bassAt: number[]): void {
    const sd = this.stepDur;
    let base = cd + 7 * Math.round((this.bassDeg - cd) / 7);
    while (this.dm(base, cd) < 38) base += 7;
    while (this.dm(base, cd) > 52) base -= 7;
    let last = base;
    for (const [s, l, off] of pat) {
      let d: number;
      if (off === 'P') {
        const tgt = nd + 7 * Math.round((last - nd) / 7);
        d = tgt + (last < tgt ? -1 : 1);
      } else d = base + off;
      last = d;
      const m = this.dm(d, cd);
      for (let k = 0; k < l; k++) bassAt[bs + s + k] = m;
      this.at(bs + s, (t) => this.ins.hpsi(t, m, vel, l * sd));
    }
    this.bassDeg = last;
  }

  /**
   * Motif transposed diatonically onto the chord root (baroque sequence).
   * The octave is chosen to zig-zag (up a 4th / down a 5th) so circle-of-fifths
   * progressions give the classic stepwise-descending sequence, within range.
   */
  private seqBar(motif: readonly SeqNote[], cd: number, bs: number, vel: number): void {
    if (!motif.length) return;
    const sd = this.stepDur;
    const raw = motif.map((nt) => this.dm(cd + nt.off, cd));
    const first = raw[0];
    const lowRel = Math.min(...raw) - first;
    const highRel = Math.max(...raw) - first;
    const k0 = Math.round((this.melPrev - first) / 12);
    let best = k0 * 12, bd = 1e9;
    for (let k = k0 - 2; k <= k0 + 2; k++) {
      const x = first + k * 12;
      const dist = Math.abs(x - this.melPrev);
      const dir = Math.sign(x - this.melPrev);
      const out = Math.max(0, MEL_LO - 3 - (x + lowRel)) + Math.max(0, x + highRel - MEL_HI);
      const score = dist + (dir !== 0 && dir === this.melDir ? 4 : 0) + out * 6;
      if (score < bd) { bd = score; best = k * 12; }
    }
    const x0 = first + best;
    this.melDir = Math.sign(x0 - this.melPrev) || -this.melDir;
    raw.forEach((m0, i) => {
      const m = m0 + best;
      const dur = motif[i].l * sd;
      this.at(bs + motif[i].s, (t) => this.ins.hpsi(t, m, vel, dur));
    });
    this.melPrev = x0;
  }

  private scaleStep(m: number, dir: number, cd: number): number {
    const sc = this.sc(cd);
    let x = m + dir;
    for (let i = 0; i < 3; i++) {
      if (sc.includes(mod(x - this.key, 12))) return x;
      x += dir;
    }
    return x;
  }

  /** Free counterpoint bar: chord tones on beats (contrary motion, no parallel 5ths/8ves), passing tones between. */
  private freeBar(cd: number, bs: number, bassAt: readonly number[], rhythm: readonly number[], vel: number): void {
    const r = this.r, sd = this.stepDur;
    const tones = [0, 2, 4].map((i) => this.dm(cd + i, cd));
    let s = 0;
    let prevIc = -1;
    let prevBass = bassAt[Math.max(0, bs - 1)];
    for (const l of rhythm) {
      const bass = bassAt[bs + s];
      let m: number;
      if (s % 4 === 0) {
        const bassDir = Math.sign(bass - prevBass);
        let best = this.melPrev, bd = 1e9;
        for (const pc of tones) {
          for (const o of [-12, 0, 12]) {
            const x = nearPc(pc, this.melPrev) + o;
            if (x < MEL_LO || x > MEL_HI) continue;
            const dist = Math.abs(x - this.melPrev);
            if (dist > 7) continue;
            const ic = mod(x - bass, 12);
            let score = dist + (x === this.melPrev ? 2 : 0) + r() * 2;
            if (bassDir !== 0 && Math.sign(x - this.melPrev) === bassDir) score += 2;
            if ((ic === 0 || ic === 7) && ic === prevIc) score += 10;
            if (score < bd) { bd = score; best = x; }
          }
        }
        m = best;
        prevIc = mod(m - bass, 12);
        prevBass = bass;
      } else {
        if (r() < 0.25) this.melDir = -this.melDir;
        m = this.scaleStep(this.melPrev, this.melDir, cd);
      }
      if (m > MEL_HI + 2) m -= 12;
      else if (m < MEL_LO - 2) m += 12;
      if (m >= MEL_HI - 1) this.melDir = -1;
      else if (m <= MEL_LO + 1) this.melDir = 1;
      this.melPrev = m;
      const mm = m;
      const dur = l * sd;
      this.at(bs + s, (t) => this.ins.hpsi(t, mm, vel, dur));
      s += l;
    }
  }

  /** Slow upper line in half notes (over running figuration). */
  private longBar(cd: number, bs: number, vel: number): void {
    const sd = this.stepDur;
    const tones = [0, 2, 4].map((i) => this.dm(cd + i, cd));
    for (const s of [0, 8]) {
      let best = this.melPrev, bd = 1e9;
      for (const pc of tones) {
        const x = nearPc(pc, this.melPrev + this.melDir);
        const d = Math.abs(x - this.melPrev) + (x === this.melPrev ? 4 : 0) + this.r() * 1.5;
        if (x >= MEL_LO && x <= MEL_HI && d < bd) { bd = d; best = x; }
      }
      if (best >= MEL_HI - 2) this.melDir = -1;
      else if (best <= MEL_LO + 2) this.melDir = 1;
      this.melPrev = best;
      const m = best;
      this.at(bs + s, (t) => this.ins.hpsi(t, m, vel, 8 * sd));
    }
  }
}

// ═══════════════════════════════════════════════════════════════════════════
//  Continuous sounds
// ═══════════════════════════════════════════════════════════════════════════

/** AudioParam target tracker: only issues setTargetAtTime when the target really changes. */
class PSmooth {
  private last = Number.NaN;
  constructor(readonly p: AudioParam, private readonly eps: number) {}
  to(v: number, now: number, tc: number): void {
    if (Math.abs(v - this.last) < this.eps) return;
    this.last = v;
    this.p.setTargetAtTime(v, now, tc);
  }
  get target(): number {
    return this.last;
  }
}

interface EngineSpec {
  idle: number; max: number; cutLo: number; cutHi: number; q: number;
  saw: number; sq: number; sub: number; noise: number; nMul: number;
  am: number; amDepth: number; lfo: OscillatorType; vol: number; det: number;
}
const ENGINES: Record<EngineKind, EngineSpec> = {
  small: { idle: 55, max: 190, cutLo: 700, cutHi: 3400, q: 2.5, saw: 0.35, sq: 0.5, sub: 0.12, noise: 0.22, nMul: 9, am: 0.5, amDepth: 0.6, lfo: 'triangle', vol: 0.3, det: 1.013 },
  car: { idle: 40, max: 150, cutLo: 380, cutHi: 2100, q: 1.8, saw: 0.55, sq: 0.3, sub: 0.35, noise: 0.1, nMul: 6, am: 0.5, amDepth: 0.22, lfo: 'sine', vol: 0.32, det: 1.007 },
  sport: { idle: 50, max: 230, cutLo: 600, cutHi: 4800, q: 3.2, saw: 0.6, sq: 0.35, sub: 0.25, noise: 0.08, nMul: 7, am: 0.5, amDepth: 0.14, lfo: 'sine', vol: 0.32, det: 1.009 },
  truck: { idle: 28, max: 90, cutLo: 240, cutHi: 1250, q: 1.4, saw: 0.5, sq: 0.45, sub: 0.6, noise: 0.18, nMul: 5, am: 0.25, amDepth: 0.4, lfo: 'sine', vol: 0.4, det: 1.011 },
};

interface EngineGraph {
  srcs: AudioScheduledSourceNode[];
  nodes: AudioNode[];
  lfo: OscillatorNode;
  kind: EngineKind | null;
  f1: PSmooth; f2: PSmooth; fs: PSmooth; fl: PSmooth;
  cut: PSmooth; q: PSmooth; g1: PSmooth; g2: PSmooth; gs: PSmooth;
  gn: PSmooth; nf: PSmooth; amBase: PSmooth; amDepth: PSmooth; out: PSmooth;
}

interface SkidGraph {
  srcs: AudioScheduledSourceNode[];
  nodes: AudioNode[];
  out: PSmooth;
  bp1: PSmooth;
  bp2: PSmooth;
  tf: PSmooth;
  wobbleAt: number;
}

interface SirenGraph {
  srcs: AudioScheduledSourceNode[];
  nodes: AudioNode[];
  oscs: OscillatorNode[];
  out: PSmooth;
  pan: PSmooth | null;
  next: number;
  hi: boolean;
}

interface Graph {
  master: GainNode;
  sfx: GainNode;
  music: GainNode;
  radioIn: GainNode;
  nb: NoiseBank;
}

const STATION_NAMES: readonly string[] = ['Elbwelle 101,3', 'Neustadt Techno', 'Dixieland Dresden', 'Klassik Elbflorenz'];

// ═══════════════════════════════════════════════════════════════════════════
//  Public engine
// ═══════════════════════════════════════════════════════════════════════════

export class AudioEngine {
  /** Car radio station names, index = station id. */
  readonly stations: readonly string[] = STATION_NAMES;

  private ctx: AudioContext | null = null;
  private g: Graph | null = null;
  private unlocking: Promise<void> | null = null;
  private masterVol = 0.8;
  private musicVol = 0.55;
  private isMuted = false;
  private hasPanner = false;

  private voices: Voice[] = [];

  private eng: EngineGraph | null = null;
  private engCall = 0;
  private engOn = 0;
  private skid: SkidGraph | null = null;
  private skidCall = 0;
  private skidOn = 0;
  private siren: SirenGraph | null = null;
  private sirenCall = 0;
  private sirenOn = 0;

  private station: number | null = null;
  private gens: Station[] = [];
  private stGains: GainNode[] = [];
  private musicNext = 0;
  private radioIns: Instr | null = null;

  // ── lifecycle ───────────────────────────────────────────────────────────

  /** Create/resume the AudioContext. Called from a user-gesture handler (click/keydown). Safe to call repeatedly. */
  unlock(): Promise<void> {
    if (this.unlocking) return this.unlocking;
    const p = this.doUnlock().then(
      () => { this.unlocking = null; },
      () => { this.unlocking = null; },
    );
    this.unlocking = p;
    return p;
  }

  private async doUnlock(): Promise<void> {
    try {
      if (!this.ctx) {
        const w = globalThis as unknown as { AudioContext?: typeof AudioContext; webkitAudioContext?: typeof AudioContext };
        const Ctor = w.AudioContext ?? w.webkitAudioContext;
        if (!Ctor) return;
        const ctx = new Ctor();
        try {
          this.build(ctx);
          this.ctx = ctx;
        } catch {
          this.g = null;
          try { void ctx.close(); } catch { /* ignore */ }
          return;
        }
      }
      const ctx = this.ctx;
      const wasLive = this.live;
      if (ctx.state !== 'running') {
        // iOS: a silent buffer started inside the gesture helps unlocking
        try {
          const b = ctx.createBuffer(1, 1, ctx.sampleRate);
          const s = ctx.createBufferSource();
          s.buffer = b;
          s.connect(ctx.destination);
          s.onended = () => s.disconnect();
          s.start(0);
        } catch { /* ignore */ }
        await Promise.race([
          ctx.resume().catch(() => undefined),
          new Promise<void>((res) => setTimeout(res, 800)),
        ]);
      }
      if (!wasLive && this.live) {
        this.applyVolumes();
        if (this.station !== null) this.switchStation(null, this.station, false);
      }
    } catch {
      /* audio unavailable – stay silent */
    }
  }

  private build(c: AudioContext): void {
    const comp = c.createDynamicsCompressor();
    comp.threshold.value = -12;
    comp.knee.value = 10;
    comp.ratio.value = 3.5;
    comp.attack.value = 0.004;
    comp.release.value = 0.25;
    comp.connect(c.destination);

    const master = c.createGain();
    master.gain.value = this.isMuted ? 0 : this.masterVol;
    master.connect(comp);

    const sfx = c.createGain();
    sfx.gain.value = 1;
    sfx.connect(master);

    const music = c.createGain();
    music.gain.value = this.musicVol;
    music.connect(master);

    // car radio: band-limited, a bit dull and squashed
    const radioIn = c.createGain();
    radioIn.gain.value = 0.85;
    const hp = c.createBiquadFilter();
    hp.type = 'highpass';
    hp.frequency.value = 85;
    hp.Q.value = 0.6;
    const shelf = c.createBiquadFilter();
    shelf.type = 'highshelf';
    shelf.frequency.value = 3200;
    shelf.gain.value = -7;
    const lp = c.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.value = 9500;
    lp.Q.value = 0.5;
    const rcomp = c.createDynamicsCompressor();
    rcomp.threshold.value = -20;
    rcomp.knee.value = 12;
    rcomp.ratio.value = 3.5;
    rcomp.attack.value = 0.008;
    rcomp.release.value = 0.25;
    radioIn.connect(hp);
    hp.connect(shelf);
    shelf.connect(lp);
    lp.connect(rcomp);
    rcomp.connect(music);

    const nb = makeNoiseBank(c);
    this.g = { master, sfx, music, radioIn, nb };
    this.hasPanner = typeof c.createStereoPanner === 'function';

    const seed = (Date.now() ^ Math.floor(Math.random() * 0x7fffffff)) >>> 0;
    this.stGains = [];
    this.gens = [];
    const makers = [SynthwaveStation, TechnoStation, DixieStation, BaroqueStation];
    makers.forEach((Make, i) => {
      const sg = c.createGain();
      sg.gain.value = 0;
      sg.connect(radioIn);
      this.stGains.push(sg);
      this.gens.push(new Make(new Instr(c, nb, autoSink(sg)), mulberry32(seed + i * 0x9e3779b1)));
    });
    this.radioIns = new Instr(c, nb, autoSink(radioIn));
  }

  private get live(): boolean {
    return this.ctx !== null && this.g !== null && this.ctx.state === 'running';
  }

  get ready(): boolean {
    try {
      return this.live;
    } catch {
      return false;
    }
  }

  // ── volume ──────────────────────────────────────────────────────────────

  setMasterVolume(v: number): void {
    this.masterVol = clamp(num(v, this.masterVol), 0, 1);
    this.applyVolumes();
  }

  setMusicVolume(v: number): void {
    this.musicVol = clamp(num(v, this.musicVol), 0, 1);
    this.applyVolumes();
  }

  setMuted(m: boolean): void {
    this.isMuted = !!m;
    this.applyVolumes();
  }

  get muted(): boolean {
    return this.isMuted;
  }

  private applyVolumes(): void {
    try {
      const c = this.ctx, g = this.g;
      if (!c || !g) return;
      const now = c.currentTime;
      g.master.gain.setTargetAtTime(this.isMuted ? 0 : this.masterVol, now, 0.03);
      g.music.gain.setTargetAtTime(this.musicVol, now, 0.05);
    } catch {
      /* ignore */
    }
  }

  // ── one-shots ───────────────────────────────────────────────────────────

  /** One-shot sound. volume 0..1 (caller already applied distance attenuation), pan -1..1, pitch multiplier (default 1). */
  play(name: SfxName, opts?: { volume?: number; pan?: number; pitch?: number }): void {
    try {
      if (!this.live || this.isMuted) return;
      const vol = clamp(num(opts?.volume, 1), 0, 1);
      if (vol < 0.003) return;
      const pan = clamp(num(opts?.pan, 0), -1, 1);
      const pitch = clamp(num(opts?.pitch, 1), 0.25, 4);
      const v = this.allocVoice(vol, pan, pitch);
      if (!v) return;
      try {
        this.renderSfx(name, v);
      } finally {
        if (v.last) v.last.onended = () => this.release(v);
        else this.release(v);
      }
    } catch {
      /* never throw into the game loop */
    }
  }

  private allocVoice(vol: number, pan: number, pitch: number): Voice | null {
    const c = this.ctx!, g = this.g!;
    const now = c.currentTime;
    let active = 0;
    let victim: Voice | null = null;
    let worst = Infinity;
    for (const v of this.voices) {
      if (v.stolen) continue;
      active++;
      const life = Math.max(0.05, v.end - v.start);
      const rem = clamp((v.end - now) / life, 0, 1);
      const score = v.vol * (0.15 + rem); // older / quieter → lower
      if (score < worst) {
        worst = score;
        victim = v;
      }
    }
    if (active >= MAX_VOICES && victim) {
      if (vol * 1.15 < worst) return null; // the new sound would be the quietest – drop it
      this.steal(victim, now);
    }
    const out = c.createGain();
    out.gain.value = vol;
    let pn: StereoPannerNode | null = null;
    if (pan !== 0 && this.hasPanner) {
      pn = c.createStereoPanner();
      pn.pan.value = pan;
      out.connect(pn);
      pn.connect(g.sfx);
    } else out.connect(g.sfx);
    const v = new Voice(out, pn, now + 0.004, vol, pitch);
    this.voices.push(v);
    return v;
  }

  private steal(v: Voice, now: number): void {
    v.stolen = true;
    try {
      v.dest.gain.cancelScheduledValues(now);
      v.dest.gain.setValueAtTime(v.vol, now);
      v.dest.gain.linearRampToValueAtTime(0, now + 0.03);
    } catch { /* ignore */ }
    for (const s of v.srcs) {
      try { s.stop(now + 0.04); } catch { /* ignore */ }
    }
    v.end = Math.min(v.end, now + 0.05);
  }

  private release(v: Voice): void {
    if (v.released) return;
    v.released = true;
    disconnectAll(v.nodes);
    try { v.dest.disconnect(); } catch { /* ignore */ }
    if (v.pan) {
      try { v.pan.disconnect(); } catch { /* ignore */ }
    }
    const i = this.voices.indexOf(v);
    if (i >= 0) this.voices.splice(i, 1);
  }

  private T(v: Voice, o: ToneOpts): void {
    tone(this.ctx!, v, v.start, o, v.pitch);
  }
  private N(v: Voice, o: NoiseOpts): void {
    noise(this.ctx!, this.g!.nb, v, v.start, o, v.pitch);
  }
  private glassBits(v: Voice, at: number, count: number, g: number): void {
    for (let i = 0; i < count; i++) {
      this.T(v, { f: 2500 + Math.random() * 5000, at: at + Math.random() * 0.3, a: 0.001, d: 0.04 + Math.random() * 0.12, g: 0.12 * g });
    }
  }
  /** Jingle instrument rendering into the voice. */
  private jin(v: Voice): Instr {
    const ins = new Instr(this.ctx!, this.g!.nb, v);
    ins.tr = 12 * Math.log2(v.pitch);
    return ins;
  }
  /** Brass note with a "wah" filter and optional downward bend. */
  private wah(v: Voice, at: number, f: number, dur: number, g: number, bendTo: number): void {
    const c = this.ctx!;
    const t = v.start + at;
    const ff = f * v.pitch;
    const lp = c.createBiquadFilter();
    lp.type = 'lowpass';
    lp.Q.value = 5;
    lp.frequency.setValueAtTime(300, t);
    lp.frequency.linearRampToValueAtTime(2000, t + 0.08);
    lp.frequency.exponentialRampToValueAtTime(350, t + dur);
    const gn = c.createGain();
    const end = envASR(gn.gain, t, g, 0.03, 0.85, dur, 0.1);
    lp.connect(gn);
    gn.connect(v.dest);
    const nodes: AudioNode[] = [lp, gn];
    for (const det of [-8, 8]) {
      const o = c.createOscillator();
      o.type = 'sawtooth';
      o.detune.value = det;
      o.frequency.setValueAtTime(ff, t);
      if (bendTo > 0) {
        o.frequency.setValueAtTime(ff, t + 0.06);
        o.frequency.exponentialRampToValueAtTime(bendTo * v.pitch, t + dur);
      }
      o.connect(lp);
      o.start(t);
      o.stop(end);
      nodes.push(o);
      v.add(o, [], end);
    }
    v.nodes.push(...nodes);
  }

  private renderSfx(name: SfxName, v: Voice): void {
    const c = this.ctx!;
    const t0 = v.start;
    const jitter = (amt: number): void => {
      v.pitch *= 1 + (Math.random() - 0.5) * amt;
    };
    switch (name) {
      case 'pistol':
        jitter(0.08);
        this.N(v, { ft: 'bandpass', f: 2200, q: 0.8, a: 0.001, d: 0.07, g: 1.0 });
        this.N(v, { ft: 'highpass', f: 5000, a: 0.0005, d: 0.025, g: 0.6 });
        this.T(v, { f: 160, f2: 50, sweep: 0.07, a: 0.001, d: 0.09, g: 0.9 });
        this.N(v, { buf: 'pink', ft: 'lowpass', f: 1400, at: 0.01, a: 0.01, d: 0.22, g: 0.25 });
        break;
      case 'smg':
        jitter(0.1);
        this.N(v, { ft: 'bandpass', f: 2800, q: 0.9, a: 0.001, d: 0.045, g: 0.75 });
        this.T(v, { f: 190, f2: 70, sweep: 0.04, a: 0.001, d: 0.05, g: 0.55 });
        this.N(v, { buf: 'pink', ft: 'lowpass', f: 1800, a: 0.005, d: 0.09, g: 0.15 });
        break;
      case 'shotgun':
        jitter(0.06);
        this.N(v, { ft: 'lowpass', f: 5000, a: 0.001, d: 0.1, g: 1.0 });
        this.N(v, { buf: 'pink', ft: 'lowpass', f: 1100, f2: 300, sweep: 0.5, a: 0.004, d: 0.55, g: 0.8 });
        this.T(v, { f: 120, f2: 38, sweep: 0.14, a: 0.001, d: 0.2, g: 1.0 });
        break;
      case 'rocket':
        this.N(v, { buf: 'pink', ft: 'bandpass', f: 350, f2: 2600, sweep: 0.45, q: 1.6, a: 0.04, hold: 0.12, d: 0.45, g: 0.9 });
        this.N(v, { buf: 'brown', ft: 'lowpass', f: 300, a: 0.02, d: 0.6, g: 0.6 });
        this.T(v, { type: 'triangle', f: 300, f2: 900, sweep: 0.4, a: 0.05, d: 0.35, g: 0.08 });
        break;
      case 'explosion':
        jitter(0.1);
        this.T(v, { f: 120, f2: 40, sweep: 0.6, a: 0.004, hold: 0.05, d: 0.9, g: 0.85 });
        this.N(v, { buf: 'brown', ft: 'lowpass', f: 1200, f2: 180, sweep: 1.2, a: 0.008, d: 1.4, g: 0.95 });
        this.N(v, { ft: 'bandpass', f: 1600, q: 0.7, a: 0.001, d: 0.15, g: 0.5 });
        this.N(v, { buf: 'pink', ft: 'lowpass', f: 2500, f2: 400, sweep: 1, at: 0.05, a: 0.05, d: 1.0, g: 0.3 });
        break;
      case 'crash_light':
        jitter(0.1);
        this.N(v, { ft: 'bandpass', f: 900, q: 1.8, a: 0.002, d: 0.16, g: 0.85 });
        this.N(v, { ft: 'bandpass', f: 2600, q: 7, a: 0.002, d: 0.22, g: 0.3 });
        this.T(v, { f: 95, f2: 50, sweep: 0.1, a: 0.002, d: 0.14, g: 0.7 });
        this.T(v, { type: 'triangle', f: 347, a: 0.002, d: 0.25, g: 0.06 });
        this.T(v, { type: 'triangle', f: 529, a: 0.002, d: 0.2, g: 0.05 });
        break;
      case 'crash_heavy':
        jitter(0.08);
        this.N(v, { ft: 'bandpass', f: 650, q: 1.4, a: 0.002, d: 0.35, g: 1.0 });
        this.N(v, { buf: 'brown', ft: 'lowpass', f: 500, a: 0.004, d: 0.55, g: 0.9 });
        this.T(v, { f: 75, f2: 34, sweep: 0.25, a: 0.002, d: 0.35, g: 1.0 });
        for (const f of [233, 371, 587, 811]) this.T(v, { type: 'triangle', f: f * (0.97 + Math.random() * 0.06), a: 0.002, d: 0.6, g: 0.05 });
        this.glassBits(v, 0.06, 6, 0.6);
        break;
      case 'glass':
        this.N(v, { ft: 'highpass', f: 3500, a: 0.001, d: 0.3, g: 0.45 });
        this.glassBits(v, 0, 8, 1);
        break;
      case 'punch':
        jitter(0.12);
        this.N(v, { buf: 'pink', ft: 'lowpass', f: 700, a: 0.002, d: 0.08, g: 0.9 });
        this.T(v, { f: 130, f2: 55, sweep: 0.08, a: 0.002, d: 0.1, g: 0.9 });
        break;
      case 'scream': {
        jitter(0.25);
        const t = t0;
        const p = v.pitch;
        const o = c.createOscillator();
        o.type = 'sawtooth';
        o.frequency.setValueAtTime(480 * p, t);
        o.frequency.linearRampToValueAtTime(620 * p, t + 0.08);
        o.frequency.exponentialRampToValueAtTime(260 * p, t + 0.62);
        const l = c.createOscillator();
        l.frequency.value = 7;
        const lg = c.createGain();
        lg.gain.value = 35;
        l.connect(lg);
        lg.connect(o.detune);
        const g = c.createGain();
        const end = envPerc(g.gain, t, 0.5, 0.03, 0.25, 0.35) + 0.02;
        const nodes: AudioNode[] = [o, l, lg, g];
        for (const [f1, f2, q, gg] of [[850, 650, 5, 1], [1250, 1050, 7, 0.7], [2600, 2400, 8, 0.25]] as const) {
          const bp = c.createBiquadFilter();
          bp.type = 'bandpass';
          bp.Q.value = q;
          bp.frequency.setValueAtTime(f1, t);
          bp.frequency.linearRampToValueAtTime(f2, t + 0.6);
          const bg = c.createGain();
          bg.gain.value = gg * 2.2;
          o.connect(bp);
          bp.connect(bg);
          bg.connect(g);
          nodes.push(bp, bg);
        }
        g.connect(v.dest);
        o.start(t);
        l.start(t);
        o.stop(end);
        l.stop(end);
        v.add(l, [], end);
        v.add(o, nodes, end);
        break;
      }
      case 'pickup':
        [0, 4, 7, 12].forEach((s, i) => {
          const f = mtof(81 + s);
          this.T(v, { type: 'square', f, at: i * 0.045, a: 0.002, d: 0.07, g: 0.12, ft: 'lowpass', ff: 4000 });
          this.T(v, { type: 'triangle', f, at: i * 0.045, a: 0.002, d: 0.09, g: 0.15 });
        });
        break;
      case 'cash':
        this.N(v, { ft: 'highpass', f: 4000, a: 0.001, d: 0.03, g: 0.4 });
        this.T(v, { type: 'square', f: 1318.5, a: 0.002, d: 0.08, g: 0.12, ft: 'lowpass', ff: 5000 });
        this.T(v, { type: 'square', f: 1975.5, at: 0.06, a: 0.002, d: 0.08, g: 0.12, ft: 'lowpass', ff: 5000 });
        this.T(v, { f: 2637, at: 0.12, a: 0.002, d: 0.6, g: 0.22 });
        this.T(v, { f: 3951, at: 0.12, a: 0.002, d: 0.45, g: 0.1 });
        this.T(v, { f: 5274, at: 0.12, a: 0.002, d: 0.3, g: 0.06 });
        break;
      case 'checkpoint':
        this.T(v, { type: 'triangle', f: 784, a: 0.003, d: 0.1, g: 0.35 });
        this.T(v, { type: 'triangle', f: 1175, at: 0.08, a: 0.003, d: 0.2, g: 0.35 });
        this.T(v, { type: 'square', f: 1175, at: 0.08, a: 0.003, d: 0.15, g: 0.06, ft: 'lowpass', ff: 3000 });
        break;
      case 'ui':
        this.T(v, { type: 'square', f: 1046, a: 0.002, d: 0.045, g: 0.14, ft: 'lowpass', ff: 3500 });
        this.T(v, { f: 2093, a: 0.002, d: 0.04, g: 0.08 });
        break;
      case 'mission_start': {
        const I = this.jin(v);
        I.brass(t0, 62, 0.12, 0.4, false, 0.8);
        I.brass(t0 + 0.14, 69, 0.12, 0.4, false, 0.8);
        I.brass(t0 + 0.28, 74, 0.55, 0.45, false, 0.9);
        I.brass(t0 + 0.28, 69, 0.55, 0.25, false, 0.6);
        this.T(v, { type: 'triangle', f: mtof(50), at: 0.28, a: 0.01, hold: 0.3, d: 0.3, g: 0.3 });
        this.N(v, { buf: 'pink', ft: 'lowpass', f: 900, at: 0.28, a: 0.002, d: 0.25, g: 0.35 });
        break;
      }
      case 'mission_pass': {
        const I = this.jin(v);
        const seq: readonly (readonly [number, number, number])[] = [
          [0, 72, 0.1], [0.1, 76, 0.1], [0.2, 79, 0.1], [0.3, 84, 0.18], [0.5, 81, 0.1], [0.6, 84, 0.1], [0.72, 88, 0.62],
        ];
        for (const [at, m, d] of seq) {
          I.lead(t0 + at, m, d, 0.32, 'square', 4200, at > 0.7 ? 18 : 0);
          I.pluck(t0 + at, m - 12, 0.12, 'triangle', d + 0.1, 3000, 1);
        }
        I.brass(t0 + 0.72, 76, 0.62, 0.22, false, 0.7);
        I.brass(t0 + 0.72, 79, 0.62, 0.22, false, 0.7);
        I.bass(t0, 48, 0.28, 0.4, 'sawtooth', 300, 900, 3, 0.1);
        I.bass(t0 + 0.3, 43, 0.38, 0.4, 'sawtooth', 300, 900, 3, 0.1);
        I.bass(t0 + 0.72, 48, 0.62, 0.45, 'sawtooth', 300, 900, 3, 0.1);
        this.N(v, { ft: 'highpass', f: 5000, at: 0.72, a: 0.001, d: 0.7, g: 0.12 });
        break;
      }
      case 'mission_fail': {
        const I = this.jin(v);
        I.brass(t0, 64, 0.22, 0.35, false, 0.45);
        I.brass(t0 + 0.24, 60, 0.22, 0.35, false, 0.4);
        I.brass(t0 + 0.48, 57, 0.22, 0.35, false, 0.35);
        I.pad(t0 + 0.75, [45, 48, 52], 0.85, 0.5, 900, 0.03);
        I.bass(t0 + 0.75, 33, 0.85, 0.45, 'sawtooth', 200, 500, 2, 0.2);
        break;
      }
      case 'wanted_up':
        this.T(v, { type: 'square', f: 988, f2: 1046, sweep: 0.09, a: 0.003, hold: 0.06, d: 0.03, g: 0.2, ft: 'lowpass', ff: 3500 });
        this.T(v, { type: 'square', f: 1319, f2: 1397, sweep: 0.09, at: 0.13, a: 0.003, hold: 0.06, d: 0.04, g: 0.2, ft: 'lowpass', ff: 3500 });
        break;
      case 'door':
        jitter(0.1);
        this.N(v, { ft: 'highpass', f: 2000, a: 0.001, d: 0.015, g: 0.35 });
        this.N(v, { buf: 'pink', ft: 'lowpass', f: 500, at: 0.01, a: 0.003, d: 0.1, g: 0.8 });
        this.T(v, { f: 140, f2: 75, sweep: 0.08, at: 0.01, a: 0.003, d: 0.1, g: 0.7 });
        this.N(v, { ft: 'bandpass', f: 3000, q: 3, at: 0.07, a: 0.001, d: 0.02, g: 0.2 });
        break;
      case 'horn':
        this.T(v, { type: 'square', f: 400, a: 0.01, hold: 0.3, d: 0.05, g: 0.22, ft: 'lowpass', ff: 2200 });
        this.T(v, { type: 'square', f: 500, a: 0.01, hold: 0.3, d: 0.05, g: 0.2, ft: 'lowpass', ff: 2200 });
        break;
      case 'splash':
        jitter(0.1);
        this.N(v, { buf: 'pink', ft: 'bandpass', f: 700, f2: 2200, sweep: 0.15, q: 0.8, a: 0.05, d: 0.6, g: 0.8 });
        this.N(v, { ft: 'highpass', f: 3500, a: 0.02, d: 0.45, g: 0.3 });
        this.N(v, { buf: 'brown', ft: 'lowpass', f: 400, a: 0.01, d: 0.3, g: 0.5 });
        for (let i = 0; i < 3; i++) this.T(v, { f: 400 + Math.random() * 200, f2: 900 + Math.random() * 400, sweep: 0.05, at: 0.15 + Math.random() * 0.35, a: 0.003, d: 0.06, g: 0.08 });
        break;
      case 'busted':
        this.wah(v, 0, 233, 0.25, 0.32, 0);
        this.wah(v, 0.3, 220, 0.75, 0.34, 147);
        this.T(v, { type: 'triangle', f: 110, f2: 73, sweep: 0.75, at: 0.3, a: 0.02, hold: 0.4, d: 0.3, g: 0.25 });
        break;
      case 'wasted': {
        const t = t0;
        const p = v.pitch;
        const lp = c.createBiquadFilter();
        lp.type = 'lowpass';
        lp.Q.value = 2;
        lp.frequency.setValueAtTime(1400, t);
        lp.frequency.exponentialRampToValueAtTime(250, t + 2.2);
        const g = c.createGain();
        const end = envPerc(g.gain, t, 0.12, 0.08, 0.4, 1.8) + 0.02;
        lp.connect(g);
        g.connect(v.dest);
        const nodes: AudioNode[] = [lp, g];
        for (const m of [38, 50, 53, 57]) {
          for (const det of [-10, 10]) {
            const o = c.createOscillator();
            o.type = 'sawtooth';
            o.frequency.value = mtof(m) * p;
            o.detune.setValueAtTime(det, t);
            o.detune.linearRampToValueAtTime(det - 500, t + 2.2);
            o.connect(lp);
            o.start(t);
            o.stop(end);
            nodes.push(o);
            v.add(o, [], end);
          }
        }
        v.nodes.push(...nodes);
        this.T(v, { f: 80, f2: 38, sweep: 1, a: 0.005, d: 1.1, g: 0.8 });
        break;
      }
      case 'respray':
        this.N(v, { ft: 'bandpass', f: 6000, q: 0.7, a: 0.08, hold: 0.55, d: 0.25, g: 0.4 });
        this.N(v, { ft: 'highpass', f: 3000, a: 0.08, hold: 0.5, d: 0.2, g: 0.15 });
        this.T(v, { f: 1568, at: 0.95, a: 0.002, d: 0.7, g: 0.2 });
        this.T(v, { f: 2093, at: 1.05, a: 0.002, d: 0.8, g: 0.2 });
        this.T(v, { f: 3136, at: 1.05, a: 0.002, d: 0.5, g: 0.08 });
        break;
      case 'flame':
        jitter(0.1);
        this.N(v, { buf: 'pink', ft: 'lowpass', f: 900, f2: 1600, sweep: 0.2, a: 0.04, hold: 0.12, d: 0.35, g: 0.6 });
        this.N(v, { buf: 'brown', ft: 'lowpass', f: 350, a: 0.03, hold: 0.1, d: 0.35, g: 0.55 });
        this.N(v, { ft: 'bandpass', f: 2500, q: 1, a: 0.02, d: 0.25, g: 0.12 });
        break;
      case 'empty':
        this.N(v, { ft: 'highpass', f: 3000, a: 0.0005, d: 0.012, g: 0.55 });
        this.T(v, { type: 'square', f: 2200, a: 0.0005, d: 0.01, g: 0.12 });
        this.N(v, { ft: 'bandpass', f: 1800, q: 4, at: 0.035, a: 0.0005, d: 0.01, g: 0.25 });
        break;
      case 'ricochet': {
        const f0 = 2400 + Math.random() * 1200;
        this.T(v, { f: f0, f2: f0 * 0.35, sweep: 0.28, a: 0.002, d: 0.3, g: 0.3 });
        this.N(v, { ft: 'bandpass', f: 3500, q: 1.5, a: 0.001, d: 0.03, g: 0.45 });
        break;
      }
      default:
        break;
    }
  }

  // ── engine ──────────────────────────────────────────────────────────────

  /** Continuous engine of the player's vehicle; called every frame. rpm 0..1 (idle..redline), throttle 0..1. on=false fades it out. */
  setEngine(state: { on: boolean; rpm: number; throttle: number; kind: EngineKind }): void {
    try {
      if (!this.live || !state) return;
      const c = this.ctx!;
      const now = c.currentTime;
      const on = !!state.on;
      this.engCall = now;
      if (on) {
        this.engOn = now;
        if (!this.eng) this.eng = this.buildEngine(c);
      }
      const e = this.eng;
      if (!e) return;
      if (!on) {
        e.out.to(0, now, 0.15);
        return;
      }
      const rpm = clamp(num(state.rpm, 0), 0, 1);
      const thr = clamp(num(state.throttle, 0), 0, 1);
      const kind: EngineKind = state.kind in ENGINES ? state.kind : 'car';
      const k = ENGINES[kind];
      if (e.kind !== kind) {
        e.kind = kind;
        e.lfo.type = k.lfo;
      }
      const f = lerp(k.idle, k.max, rpm);
      e.f1.to(f, now, 0.04);
      e.f2.to(f * k.det, now, 0.04);
      e.fs.to(f * 0.5, now, 0.04);
      e.fl.to(f * k.am, now, 0.04);
      e.cut.to(lerp(k.cutLo, k.cutHi, clamp(0.3 * rpm + 0.7 * thr, 0, 1)), now, 0.06);
      e.q.to(k.q, now, 0.1);
      e.g1.to(k.saw, now, 0.1);
      e.g2.to(k.sq, now, 0.1);
      e.gs.to(k.sub, now, 0.1);
      e.gn.to(k.noise * (0.35 + 0.65 * thr), now, 0.06);
      e.nf.to(clamp(f * k.nMul, 100, 8000), now, 0.05);
      e.amBase.to(1 - k.amDepth * 0.5, now, 0.1);
      e.amDepth.to(k.amDepth * 0.5, now, 0.1);
      e.out.to(k.vol * (0.45 + 0.3 * thr + 0.25 * rpm), now, 0.07);
    } catch {
      /* ignore */
    }
  }

  private buildEngine(c: AudioContext): EngineGraph {
    const g = this.g!;
    const t = c.currentTime;
    const mkOsc = (type: OscillatorType, f: number): OscillatorNode => {
      const o = c.createOscillator();
      o.type = type;
      o.frequency.value = f;
      return o;
    };
    const mkGain = (v: number): GainNode => {
      const n = c.createGain();
      n.gain.value = v;
      return n;
    };
    const o1 = mkOsc('sawtooth', 40);
    const o2 = mkOsc('square', 40);
    const sub = mkOsc('sine', 20);
    const lfo = mkOsc('sine', 20);
    const ns = c.createBufferSource();
    ns.buffer = g.nb.brown;
    ns.loop = true;
    const g1 = mkGain(0), g2 = mkGain(0), gs = mkGain(0), gn = mkGain(0), lfoG = mkGain(0);
    const lp = c.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.value = 400;
    const nbp = c.createBiquadFilter();
    nbp.type = 'bandpass';
    nbp.frequency.value = 300;
    nbp.Q.value = 1;
    const am = mkGain(1);
    const out = mkGain(0);
    o1.connect(g1);
    o2.connect(g2);
    sub.connect(gs);
    g1.connect(lp);
    g2.connect(lp);
    gs.connect(lp);
    lp.connect(am);
    ns.connect(nbp);
    nbp.connect(gn);
    gn.connect(am);
    lfo.connect(lfoG);
    lfoG.connect(am.gain);
    am.connect(out);
    out.connect(g.sfx);
    const srcs = [o1, o2, sub, lfo, ns];
    for (const s of srcs) s.start(t);
    return {
      srcs,
      nodes: [o1, o2, sub, lfo, ns, g1, g2, gs, gn, lfoG, lp, nbp, am, out],
      lfo,
      kind: null,
      f1: new PSmooth(o1.frequency, 0.05),
      f2: new PSmooth(o2.frequency, 0.05),
      fs: new PSmooth(sub.frequency, 0.05),
      fl: new PSmooth(lfo.frequency, 0.05),
      cut: new PSmooth(lp.frequency, 4),
      q: new PSmooth(lp.Q, 0.01),
      g1: new PSmooth(g1.gain, 0.002),
      g2: new PSmooth(g2.gain, 0.002),
      gs: new PSmooth(gs.gain, 0.002),
      gn: new PSmooth(gn.gain, 0.002),
      nf: new PSmooth(nbp.frequency, 3),
      amBase: new PSmooth(am.gain, 0.002),
      amDepth: new PSmooth(lfoG.gain, 0.002),
      out: new PSmooth(out.gain, 0.002),
    };
  }

  // ── skid ────────────────────────────────────────────────────────────────

  /** Continuous tyre screech loudness 0..1, called every frame. */
  setSkid(amount: number): void {
    try {
      if (!this.live) return;
      const c = this.ctx!;
      const now = c.currentTime;
      const a = clamp(num(amount, 0), 0, 1);
      this.skidCall = now;
      if (a > 0.01) {
        this.skidOn = now;
        if (!this.skid) this.skid = this.buildSkid(c);
      }
      const s = this.skid;
      if (!s) return;
      s.out.to(a > 0.01 ? Math.pow(a, 1.3) * 0.42 : 0, now, a > 0.01 ? 0.04 : 0.08);
      if (a > 0.01 && now >= s.wobbleAt) {
        s.wobbleAt = now + 0.05;
        const w = Math.random() - 0.5;
        s.bp1.to(1900 * (1 + w * 0.16) * (0.9 + a * 0.2), now, 0.04);
        s.bp2.to(2900 * (1 - w * 0.1), now, 0.05);
        s.tf.to(1150 * (1 + w * 0.06) * (0.95 + a * 0.1), now, 0.04);
      }
    } catch {
      /* ignore */
    }
  }

  private buildSkid(c: AudioContext): SkidGraph {
    const g = this.g!;
    const t = c.currentTime;
    const ns = c.createBufferSource();
    ns.buffer = g.nb.white;
    ns.loop = true;
    const bp1 = c.createBiquadFilter();
    bp1.type = 'bandpass';
    bp1.frequency.value = 1900;
    bp1.Q.value = 9;
    const bp2 = c.createBiquadFilter();
    bp2.type = 'bandpass';
    bp2.frequency.value = 2900;
    bp2.Q.value = 6;
    const g1 = c.createGain();
    g1.gain.value = 1.6;
    const g2 = c.createGain();
    g2.gain.value = 0.9;
    const to = c.createOscillator();
    to.type = 'triangle';
    to.frequency.value = 1150;
    const tg = c.createGain();
    tg.gain.value = 0.07;
    const out = c.createGain();
    out.gain.value = 0;
    ns.connect(bp1);
    bp1.connect(g1);
    g1.connect(out);
    ns.connect(bp2);
    bp2.connect(g2);
    g2.connect(out);
    to.connect(tg);
    tg.connect(out);
    out.connect(g.sfx);
    ns.start(t);
    to.start(t);
    return {
      srcs: [ns, to],
      nodes: [ns, bp1, bp2, g1, g2, to, tg, out],
      out: new PSmooth(out.gain, 0.003),
      bp1: new PSmooth(bp1.frequency, 5),
      bp2: new PSmooth(bp2.frequency, 5),
      tf: new PSmooth(to.frequency, 2),
      wobbleAt: 0,
    };
  }

  // ── siren ───────────────────────────────────────────────────────────────

  /** Police siren (German two-tone "Martinshorn"), called every frame: volume 0..1 (0 = off), pan -1..1. */
  setSiren(volume: number, pan: number): void {
    try {
      if (!this.live) return;
      const c = this.ctx!;
      const now = c.currentTime;
      const vol = clamp(num(volume, 0), 0, 1);
      const p = clamp(num(pan, 0), -1, 1);
      this.sirenCall = now;
      if (vol > 0.001) {
        this.sirenOn = now;
        if (!this.siren) this.siren = this.buildSiren(c);
      }
      const s = this.siren;
      if (!s) return;
      s.out.to(vol * 0.3, now, 0.06);
      if (s.pan) s.pan.to(p, now, 0.05);
      this.scheduleSiren(s, now);
    } catch {
      /* ignore */
    }
  }

  private buildSiren(c: AudioContext): SirenGraph {
    const g = this.g!;
    const t = c.currentTime;
    const mix = c.createGain();
    mix.gain.value = 0.22;
    const oscs: OscillatorNode[] = [];
    const nodes: AudioNode[] = [mix];
    for (const [type, det, gain] of [['sawtooth', -7, 1], ['sawtooth', 8, 1], ['square', 3, 0.45]] as const) {
      const o = c.createOscillator();
      o.type = type;
      o.frequency.value = 440;
      o.detune.value = det;
      const og = c.createGain();
      og.gain.value = gain;
      o.connect(og);
      og.connect(mix);
      oscs.push(o);
      nodes.push(o, og);
    }
    const hp = c.createBiquadFilter();
    hp.type = 'highpass';
    hp.frequency.value = 350;
    const bp = c.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.value = 1300;
    bp.Q.value = 0.8;
    const pk = c.createBiquadFilter();
    pk.type = 'peaking';
    pk.frequency.value = 1500;
    pk.Q.value = 1;
    pk.gain.value = 5;
    const lp = c.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.value = 3800;
    const out = c.createGain();
    out.gain.value = 0;
    mix.connect(hp);
    hp.connect(bp);
    bp.connect(pk);
    pk.connect(lp);
    lp.connect(out);
    let pn: StereoPannerNode | null = null;
    if (this.hasPanner) {
      pn = c.createStereoPanner();
      out.connect(pn);
      pn.connect(g.sfx);
      nodes.push(pn);
    } else out.connect(g.sfx);
    nodes.push(hp, bp, pk, lp, out);
    for (const o of oscs) o.start(t);
    return {
      srcs: oscs.slice(),
      nodes,
      oscs,
      out: new PSmooth(out.gain, 0.003),
      pan: pn ? new PSmooth(pn.pan, 0.01) : null,
      next: t + 0.01,
      hi: false,
    };
  }

  private scheduleSiren(s: SirenGraph, now: number): void {
    if (s.next < now - 0.2) s.next = now + 0.01; // stalled
    while (s.next < now + 0.25) {
      const f = s.hi ? 587.33 : 440;
      for (const o of s.oscs) o.frequency.setTargetAtTime(f, s.next, 0.008);
      s.hi = !s.hi;
      s.next += 0.65;
    }
  }

  private teardown(x: { srcs: AudioScheduledSourceNode[]; nodes: AudioNode[] }): void {
    for (const s of x.srcs) {
      try { s.stop(); } catch { /* ignore */ }
    }
    disconnectAll(x.nodes);
  }

  // ── radio ───────────────────────────────────────────────────────────────

  get radioStation(): number | null {
    return this.station;
  }

  /** Switch radio; null = off. Crossfades briefly and plays a tiny tuning-noise burst. */
  setRadio(station: number | null): void {
    try {
      let s: number | null = null;
      if (typeof station === 'number' && Number.isInteger(station) && station >= 0 && station < STATION_NAMES.length) s = station;
      if (s === this.station) return;
      const prev = this.station;
      this.station = s;
      if (!this.live) return; // remembered, starts after unlock()
      this.switchStation(prev, s, true);
    } catch {
      /* ignore */
    }
  }

  private switchStation(prev: number | null, next: number | null, withNoise: boolean): void {
    const c = this.ctx!;
    const now = c.currentTime;
    // fade out every other station (prev normally, but be robust to switches while suspended)
    this.stGains.forEach((g, i) => {
      if (i === next) return;
      g.gain.cancelScheduledValues(now);
      g.gain.setValueAtTime(g.gain.value, now);
      g.gain.setTargetAtTime(0, now, i === prev ? 0.07 : 0.02);
    });
    if (next !== null) {
      const gen = this.gens[next];
      const g = this.stGains[next];
      if (gen && g) {
        gen.restart();
        this.musicNext = now + 0.12;
        g.gain.cancelScheduledValues(now);
        g.gain.setValueAtTime(g.gain.value, now);
        g.gain.setTargetAtTime(1, now + 0.1, 0.08);
      }
    }
    if (withNoise && this.radioIns) this.radioIns.tuning(now + 0.005, next === null ? 0.08 : 0.28, next === null ? 0.12 : 0.22);
  }

  private tickMusic(now: number): void {
    const idx = this.station;
    if (idx === null) return;
    const gen = this.gens[idx];
    if (!gen) return;
    if (this.musicNext < now - 0.25) this.musicNext = now + 0.06; // stalled (hidden tab etc.)
    const horizon = now + 0.2;
    let guard = 0;
    while (this.musicNext < horizon && guard++ < 64) {
      const t = this.musicNext;
      this.musicNext += gen.stepDur;
      try {
        gen.tick(t);
      } catch {
        /* a broken note must not stop the radio */
      }
    }
  }

  // ── frame update ────────────────────────────────────────────────────────

  /** Called every frame with dt in seconds; drives the music look-ahead scheduler. */
  update(dt: number): void {
    try {
      if (!this.live) return;
      const now = this.ctx!.currentTime;
      this.tickMusic(now);

      // continuous sounds: fade out when the game stops calling, free when silent
      const e = this.eng;
      if (e) {
        if (now - this.engCall > 0.35) e.out.to(0, now, 0.12);
        if (now - this.engOn > 1.5 && e.out.target <= 0.0001) {
          this.teardown(e);
          this.eng = null;
        }
      }
      const s = this.skid;
      if (s) {
        if (now - this.skidCall > 0.25) s.out.to(0, now, 0.06);
        if (now - this.skidOn > 1.0 && s.out.target <= 0.0001) {
          this.teardown(s);
          this.skid = null;
        }
      }
      const si = this.siren;
      if (si) {
        if (now - this.sirenCall > 0.35) si.out.to(0, now, 0.1);
        if (now - this.sirenOn > 1.5 && si.out.target <= 0.0001) {
          this.teardown(si);
          this.siren = null;
        } else this.scheduleSiren(si, now);
      }

      // safety net for one-shots whose onended never fired
      for (let i = this.voices.length - 1; i >= 0; i--) {
        const v = this.voices[i];
        if (v && now > v.end + 0.5) this.release(v);
      }
      void dt;
    } catch {
      /* ignore */
    }
  }
}

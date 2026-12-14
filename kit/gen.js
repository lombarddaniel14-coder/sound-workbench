// Create sounds from scratch (CONTRACT-2.md, "kit/gen.js"). Owner: agent gen.
//
// An sfxr-style synthesizer, written from scratch for the kit, plus twelve
// friendly sound categories on top of it.
//
// The synth is the classic sfxr model, in plain units:
//   - one oscillator: square (with a width), saw, sine, triangle or noise
//     (noise is sample-and-hold at 32 steps per cycle, so its "pitch" makes it
//     rumble or hiss, the way sfxr explosions work);
//   - an envelope: attack, sustain with punch, decay (all linear);
//   - a start pitch that slides, a slide that itself changes, vibrato, one
//     arpeggio jump, and a "stop below" pitch;
//   - repeat: every N seconds the pitch, slide, jump and square width restart;
//   - a phaser (a swept short delay mixed with the dry sound, as in sfxr);
//   - a resonant low-pass and a high-pass, each with a sweep.
// Two small additions to the classic model: a gap at the end of each repeat
// (separate blips instead of one tone) and a melody the repeats step through
// (sparkles, climbs, random bubbles).
//
// Each category (coin, jump, laser...) shows 4-6 friendly sliders. generate()
// maps them onto the full synth; toSynth() exposes that mapping, so an
// Advanced panel can open any category sound with every synth parameter.
//
// Every sound comes out mono, at least 50 ms long, with no DC offset, a 1 ms
// fade in, a short fade out that finishes TAIL_QUIET_S before the end (so the
// last 10 ms are silent and kit/checks.js reads it as ending cleanly), and its
// peak scaled to PEAK_DB (under the kit's -1 dBFS ceiling).
//
// Pure ES module: no DOM, no Node built-ins, never Math.random (a seeded
// generator), so the same { type, params, seed } always gives the same samples.

import { mulberry32 } from './voices.js'

export const SAMPLE_RATE = 44100
/** The shortest sound generate() returns, in seconds (shorter ones are padded with silence). */
export const MIN_SECONDS = 0.05
/** Every generated sound is scaled so its peak sits here, in dBFS. */
export const PEAK_DB = -1.2
/** The type of a gen whose params are the full synth (PARAMS), not a category's sliders. */
export const SYNTH = 'synth'
/** Every generated sound is silent for its last this many seconds: kit/checks.js judges a clean ending on the last 10 ms. */
export const TAIL_QUIET_S = 0.01

const PEAK = 10 ** (PEAK_DB / 20)
const TAU = 2 * Math.PI

// --- small helpers ---------------------------------------------------------------

const clamp = (x, lo, hi) => (x < lo ? lo : x > hi ? hi : x)
const midiHz = (m) => 440 * Math.pow(2, (m - 69) / 12)
const lerp = (a, b, t) => a + (b - a) * t
/** Exponential interpolation (for frequencies): a at t = 0, b at t = 1. */
const expLerp = (a, b, t) => a * Math.pow(b / a, t)

const deepFreeze = (o) => {
  for (const v of Object.values(o)) if (v && typeof v === 'object' && !Object.isFrozen(v)) deepFreeze(v)
  return Object.freeze(o)
}

// A few synth knobs are 0..1 or -1..1 sliders with a curve built in (like
// sfxr), so a plain linear slider is fine at both ends. These are the curves:
// value = sign(x) * x^2 * MAX.
const SLIDE_MAX = 60 // octaves per second
const DSLIDE_MAX = 120 // octaves per second, per second
const VIB_DEPTH_MAX = 12 // semitones
const VIB_SPEED_MAX = 60 // Hz
const PHASER_MAX = 10 // ms of delay
const PHASER_SWEEP_MAX = 40 // ms per second
const FILTER_SWEEP_MAX = 24 // octaves per second
const WIDTH_SWEEP_MAX = 1.5 // square width per second

const curve = (x, max) => Math.sign(x) * x * x * max
const uncurve = (y, max) => Math.sign(y) * Math.sqrt(Math.min(1, Math.abs(y) / max))
/** Filter cutoff slider (0..1) to Hz: 20 Hz .. 20 kHz, evenly in octaves. */
const cutHz = (x) => 20 * Math.pow(1000, x)
const cutX = (hz) => clamp(Math.log(hz / 20) / Math.log(1000), 0, 1)
const widthOf = (duty) => 0.5 - 0.45 * duty
const dutyOf = (width) => clamp((0.5 - width) / 0.45, 0, 1)

// A string to a 32-bit number (FNV-1a), to mix the category into a seed.
function hashString(s) {
  let h = 0x811c9dc5
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i)
    h = Math.imul(h, 0x01000193)
  }
  return h >>> 0
}

/** Any seed (number or string) to a whole number; missing or broken -> 1. */
function seedOf(seed) {
  if (typeof seed === 'string' && seed !== '' && !Number.isFinite(Number(seed))) return hashString(seed)
  const n = Number(seed)
  return Number.isFinite(n) ? Math.floor(n) | 0 : 1
}

const mix = (seed, salt) => (hashString(salt) ^ Math.imul(seedOf(seed), 0x9e3779b1)) >>> 0

/** A seeded random source with the helpers the randomizers use. */
function rng(seed) {
  const next = mulberry32(seed)
  return {
    next,
    range: (a, b) => a + (b - a) * next(),
    int: (a, b) => a + Math.floor(next() * (b - a + 1)),
    chance: (p) => next() < p,
    pick: (arr) => arr[Math.floor(next() * arr.length)],
    weighted(pairs) {
      let total = 0
      for (const [, w] of pairs) total += w
      let x = next() * total
      for (const [v, w] of pairs) {
        x -= w
        if (x < 0) return v
      }
      return pairs[pairs.length - 1][0]
    },
  }
}

// --- schemas ---------------------------------------------------------------------
// Same shape as the effect params (kit/fx): { name, min, max, step, default, unit },
// or { name, kind: 'choice', options: [[value, label]], default }. Extra keys:
//   what     one plain sentence for a tooltip
//   group    (PARAMS only) the Advanced panel section
//   display  (PARAMS only) formatParam() shows the real value: Hz, oct/s, ms...
// Units: 's' seconds, '%' a 0..1 (or -1..1) amount shown as a percent,
//        'note' a MIDI note number shown as a note name (69 = A4), 'st' semitones.

const num = (name, min, max, step, def, extra = {}) => ({ name, min, max, step, default: def, ...extra })
const choice = (name, options, def, extra = {}) => ({ name, kind: 'choice', options, default: def, ...extra })

const MELODIES = {
  same: { name: 'Same note', seq: [0] },
  major: { name: 'Major sparkle', seq: [0, 4, 7, 12, 16, 19, 24, 19, 16, 12, 7, 4] },
  minor: { name: 'Minor sparkle', seq: [0, 3, 7, 12, 15, 19, 24, 19, 15, 12, 7, 3] },
  penta: { name: 'Pentatonic run', seq: [0, 2, 4, 7, 9, 12, 14, 16, 19, 21, 24, 21, 19, 16, 14, 12, 9, 7, 4, 2] },
  fifths: { name: 'Fifths', seq: [0, 7, 12, 19, 24, 19, 12, 7] },
  octave: { name: 'Octave hop', seq: [0, 12] },
  climb: { name: 'Climb', seq: [0, 2, 4, 6, 8, 10, 12, 14, 16, 18, 20, 22, 24], hold: true },
  fall: { name: 'Fall', seq: [0, -2, -4, -6, -8, -10, -12, -14, -16, -18, -20, -22, -24], hold: true },
  random: { name: 'Random', random: true },
}

const WAVES = [['square', 'Square'], ['saw', 'Saw'], ['sine', 'Sine'], ['triangle', 'Triangle'], ['noise', 'Noise']]

/** The order of the Advanced panel's sections. */
export const PARAM_GROUPS = deepFreeze(['Wave', 'Envelope', 'Pitch', 'Vibrato', 'Arpeggio', 'Repeat', 'Phaser', 'Filters'])

/** The full synth: every knob, for an "Advanced" panel. A gen with these params has type SYNTH. */
export const PARAMS = deepFreeze({
  wave: choice('Wave', WAVES, 'square', {
    group: 'Wave', what: 'The raw tone: square is retro, saw is buzzy, sine is pure, triangle is soft, noise is hiss and rumble.' }),
  duty: num('Square width', 0, 1, 0.001, 0, {
    unit: '%', group: 'Wave', display: 'width', what: 'Thins the square wave from even to a narrow, nasal pulse.' }),
  dutySweep: num('Width sweep', -1, 1, 0.001, 0, {
    unit: '%', group: 'Wave', what: 'Changes the square width while the sound plays.' }),
  attack: num('Attack', 0, 1.5, 0.001, 0, { unit: 's', group: 'Envelope', what: 'How long the sound takes to fade in.' }),
  sustain: num('Sustain', 0, 1.5, 0.001, 0.12, { unit: 's', group: 'Envelope', what: 'How long it holds at full volume.' }),
  punch: num('Punch', 0, 1, 0.001, 0, {
    unit: '%', group: 'Envelope', what: 'An extra hit of loudness at the start that settles during the sustain.' }),
  decay: num('Decay', 0, 2, 0.001, 0.3, { unit: 's', group: 'Envelope', what: 'How long it takes to fade out.' }),
  pitch: num('Start pitch', 12, 120, 0.01, 69, {
    unit: 'note', group: 'Pitch', what: 'The note the sound starts on. For noise it sets how deep or hissy it is.' }),
  slide: num('Slide', -1, 1, 0.001, 0, {
    unit: '%', group: 'Pitch', display: 'slide', what: 'Makes the pitch fall (left) or rise (right) while it plays.' }),
  deltaSlide: num('Slide change', -1, 1, 0.001, 0, {
    unit: '%', group: 'Pitch', display: 'dslide', what: 'Speeds the slide up or down over time, for curved sweeps.' }),
  pitchLimit: num('Stop below', 0, 120, 0.01, 0, {
    unit: 'note', group: 'Pitch', what: 'The sound stops if its pitch falls below this note. Off at 0.' }),
  vibDepth: num('Vibrato depth', 0, 1, 0.001, 0, {
    unit: '%', group: 'Vibrato', display: 'vibDepth', what: 'How far the pitch wobbles.' }),
  vibSpeed: num('Vibrato speed', 0, 1, 0.001, 0, {
    unit: '%', group: 'Vibrato', display: 'vibSpeed', what: 'How fast the pitch wobbles.' }),
  arpAmount: num('Jump', -24, 24, 1, 0, {
    unit: 'st', group: 'Arpeggio', what: 'Jumps the pitch by this many semitones partway through (12 = an octave).' }),
  arpTime: num('Jump after', 0.005, 1, 0.001, 0.1, { unit: 's', group: 'Arpeggio', what: 'When the jump happens.' }),
  repeat: num('Repeat every', 0, 1, 0.001, 0, {
    unit: 's', group: 'Repeat', display: 'repeat', what: 'Restarts the pitch, slide and jump this often, for trills and stutters. Off at 0.' }),
  repeatGap: num('Gap', 0, 0.9, 0.001, 0, {
    unit: '%', group: 'Repeat', what: 'Silence at the end of each repeat, so the repeats sound like separate blips.' }),
  repeatNotes: choice('Melody', Object.entries(MELODIES).map(([k, m]) => [k, m.name]), 'same', {
    group: 'Repeat', what: 'The notes the repeats step through.' }),
  phaserOffset: num('Phaser offset', -1, 1, 0.001, 0, {
    unit: '%', group: 'Phaser', display: 'phaser', what: 'Mixes in a slightly delayed copy for a hollow, swirling tone.' }),
  phaserSweep: num('Phaser sweep', -1, 1, 0.001, 0, {
    unit: '%', group: 'Phaser', display: 'phaserSweep', what: 'Moves the phaser while the sound plays (a jet-like swoosh).' }),
  lpf: num('Low-pass cutoff', 0, 1, 0.001, 1, {
    unit: '%', group: 'Filters', display: 'lpf', what: 'Cuts the highs: lower is darker and more muffled. Off at 100%.' }),
  lpfSweep: num('Low-pass sweep', -1, 1, 0.001, 0, {
    unit: '%', group: 'Filters', display: 'filterSweep', what: 'Opens (right) or closes (left) the low-pass while it plays.' }),
  lpfResonance: num('Resonance', 0, 1, 0.001, 0, {
    unit: '%', group: 'Filters', what: 'Makes the low-pass ring at its cutoff, a whistle or a wah.' }),
  hpf: num('High-pass cutoff', 0, 1, 0.001, 0, {
    unit: '%', group: 'Filters', display: 'hpf', what: 'Cuts the lows: higher is thinner. Off at 0.' }),
  hpfSweep: num('High-pass sweep', -1, 1, 0.001, 0, {
    unit: '%', group: 'Filters', display: 'filterSweep', what: 'Moves the high-pass while the sound plays.' }),
})

const SYNTH_DEFAULTS = Object.freeze(Object.fromEntries(Object.entries(PARAMS).map(([k, s]) => [k, s.default])))

// Friendly sliders shared by several categories (each category gets its own range).
const pitchP = (min, max, def, what = 'How high or low it sounds.') => num('Pitch', min, max, 1, def, { unit: 'note', what })
const lengthP = (min, max, def, step = 0.01) => num('Length', min, max, step, def, { unit: 's', what: 'How long the sound lasts.' })
const amount = (name, def, what) => num(name, 0, 1, 0.01, def, { unit: '%', what })

// --- the twelve categories ---------------------------------------------------------
// Each: name, what, params (the friendly sliders), random(r) -> params (a
// usable new sound), synth(p) -> the full synth params for those sliders.

const CATS = {
  coin: {
    name: 'Coin',
    what: 'A bright ping that jumps up a note, for pickups and rewards.',
    params: {
      pitch: pitchP(72, 98, 84),
      length: lengthP(0.08, 0.8, 0.35),
      jump: num('Jump', 0, 12, 1, 5, { unit: 'st', what: 'How far the second note leaps up (12 = an octave). 0 is a single ping.' }),
      jumpAt: num('Jump after', 0.02, 0.2, 0.005, 0.07, { unit: 's', what: 'How soon the second note comes in.' }),
      tone: choice('Tone', [['square', 'Retro'], ['triangle', 'Mellow'], ['sine', 'Soft'], ['saw', 'Bright']], 'square', {
        what: 'The colour of the ping.' }),
      punch: amount('Punch', 0.5, 'A harder hit at the start.'),
    },
    random: (r) => ({
      pitch: r.int(76, 94),
      length: r.range(0.18, 0.6),
      jump: r.weighted([[0, 1], [3, 1], [4, 2], [5, 3], [7, 3], [12, 2]]),
      jumpAt: r.range(0.04, 0.1),
      tone: r.weighted([['square', 5], ['triangle', 2], ['sine', 2], ['saw', 1]]),
      punch: r.range(0.25, 0.7),
    }),
    synth: (p) => ({
      wave: p.tone,
      pitch: p.pitch,
      attack: 0,
      sustain: p.length * 0.22,
      punch: p.punch,
      decay: p.length * 0.78,
      arpAmount: p.jump,
      arpTime: Math.min(p.jumpAt, p.length * 0.6),
      hpf: cutX(60),
    }),
  },

  jump: {
    name: 'Jump',
    what: 'A springy rising boing, for jumps and bounces.',
    params: {
      pitch: pitchP(48, 76, 62),
      length: lengthP(0.1, 0.7, 0.3),
      rise: amount('Rise', 0.4, 'How far the pitch climbs.'),
      thin: amount('Thin', 0.3, 'From a round tone to a thin, nasal one.'),
      soft: amount('Softness', 0.2, 'Takes the edge off the top.'),
    },
    random: (r) => ({
      pitch: r.int(52, 70),
      length: r.range(0.18, 0.5),
      rise: r.range(0.25, 0.85),
      thin: r.range(0, 0.6),
      soft: r.chance(0.5) ? r.range(0, 0.5) : 0,
    }),
    synth: (p) => {
      const octaves = 0.3 + p.rise * 1.7
      return {
        wave: 'square',
        duty: p.thin * 0.8,
        pitch: p.pitch,
        attack: 0,
        sustain: p.length * 0.45,
        decay: p.length * 0.55,
        slide: uncurve(octaves / p.length, SLIDE_MAX),
        lpf: p.soft > 0 ? cutX(expLerp(20000, 1500, p.soft)) : 1,
        hpf: cutX(60),
      }
    },
  },

  laser: {
    name: 'Laser',
    what: 'A falling zap, for shots, beams and sci-fi blasts.',
    params: {
      pitch: pitchP(76, 104, 92),
      length: lengthP(0.08, 0.6, 0.25),
      drop: amount('Drop', 0.5, 'How far the pitch falls.'),
      tone: choice('Tone', [['square', 'Retro'], ['saw', 'Harsh'], ['sine', 'Smooth']], 'square', { what: 'The colour of the zap.' }),
      zap: amount('Zap', 0.3, 'A swirling, phased edge.'),
      punch: amount('Punch', 0.2, 'A harder hit at the start.'),
    },
    random: (r) => ({
      pitch: r.int(80, 100),
      length: r.range(0.12, 0.45),
      drop: r.range(0.2, 1),
      tone: r.weighted([['square', 4], ['saw', 3], ['sine', 2]]),
      zap: r.chance(0.5) ? r.range(0.1, 0.8) : 0,
      punch: r.chance(0.5) ? r.range(0, 0.4) : 0,
    }),
    synth: (p) => {
      const octaves = 1 + p.drop * 2.5
      return {
        wave: p.tone,
        pitch: p.pitch,
        attack: 0,
        sustain: p.length * 0.25,
        punch: p.punch,
        decay: p.length * 0.75,
        slide: -uncurve(octaves / (p.length * 0.9), SLIDE_MAX),
        duty: p.tone === 'square' ? 0.2 : 0,
        dutySweep: p.zap * 0.4,
        phaserOffset: p.zap > 0 ? uncurve(0.3 + p.zap * 2.2, PHASER_MAX) : 0,
        phaserSweep: p.zap > 0 ? -uncurve(p.zap * 6, PHASER_SWEEP_MAX) : 0,
        hpf: cutX(80),
      }
    },
  },

  explosion: {
    name: 'Explosion',
    what: 'A noisy boom, for blasts, crashes and big impacts.',
    params: {
      length: lengthP(0.4, 2.5, 1),
      pitch: pitchP(18, 54, 36, 'Deep rumble (low) or a sharper crack (high).'),
      punch: amount('Punch', 0.6, 'A harder hit at the start.'),
      fall: amount('Fall', 0.3, 'How much the boom sinks as it fades.'),
      crunch: amount('Crunch', 0.4, 'From a muffled boom to a crackly blast.'),
      rattle: amount('Rattle', 0, 'A shaky, rolling rumble.'),
    },
    random: (r) => ({
      length: r.range(0.6, 2.0),
      pitch: r.int(20, 48),
      punch: r.range(0.3, 0.8),
      fall: r.range(0, 0.8),
      crunch: r.range(0.1, 0.8),
      rattle: r.chance(0.4) ? r.range(0.1, 0.7) : 0,
    }),
    synth: (p) => ({
      wave: 'noise',
      pitch: p.pitch,
      attack: 0,
      sustain: p.length * 0.2,
      punch: p.punch,
      decay: p.length * 0.8,
      slide: -uncurve((p.fall * 2) / p.length, SLIDE_MAX),
      lpf: cutX(expLerp(700, 16000, p.crunch)),
      lpfSweep: -uncurve(1 / p.length, FILTER_SWEEP_MAX),
      vibDepth: p.rattle > 0 ? uncurve(p.rattle * 8, VIB_DEPTH_MAX) : 0,
      vibSpeed: p.rattle > 0 ? uncurve(6 + p.rattle * 14, VIB_SPEED_MAX) : 0,
      hpf: cutX(30),
    }),
  },

  powerup: {
    name: 'Power-up',
    what: 'A rising, buzzy sweep, for upgrades and level-ups.',
    params: {
      pitch: pitchP(45, 72, 57),
      length: lengthP(0.2, 1.2, 0.5),
      rise: amount('Rise', 0.4, 'How far the pitch climbs.'),
      steps: amount('Steps', 0.5, 'Smooth (0) or climbing in quick steps.'),
      wobble: amount('Wobble', 0, 'A wavy vibrato.'),
      tone: choice('Tone', [['square', 'Retro'], ['saw', 'Buzzy'], ['triangle', 'Soft']], 'square', { what: 'The colour of the sweep.' }),
    },
    random: (r) => ({
      pitch: r.int(48, 66),
      length: r.range(0.3, 0.9),
      rise: r.range(0.2, 0.9),
      steps: r.chance(0.55) ? r.range(0.3, 0.9) : 0,
      wobble: r.chance(0.4) ? r.range(0.1, 0.6) : 0,
      tone: r.weighted([['square', 4], ['saw', 3], ['triangle', 2]]),
    }),
    synth: (p) => {
      const stepped = p.steps >= 0.05
      const rt = stepped ? 0.2 - p.steps * 0.15 : 0
      // Smooth: one long climb. Stepped: each step chirps up while the steps climb.
      const rate = stepped ? (0.3 + p.rise * 0.9) / rt : (0.5 + p.rise * 1.5) / p.length
      return {
        wave: p.tone,
        duty: p.tone === 'square' ? 0.3 : 0,
        pitch: p.pitch,
        attack: 0,
        sustain: p.length * 0.4,
        decay: p.length * 0.6,
        slide: uncurve(rate, SLIDE_MAX),
        repeat: rt,
        repeatNotes: stepped ? 'climb' : 'same',
        vibDepth: p.wobble > 0 ? uncurve(p.wobble * 1.5, VIB_DEPTH_MAX) : 0,
        vibSpeed: p.wobble > 0 ? uncurve(10, VIB_SPEED_MAX) : 0,
        hpf: cutX(60),
      }
    },
  },

  hit: {
    name: 'Hit',
    what: 'A short, punchy thud, for hits, damage and bumps.',
    params: {
      pitch: pitchP(40, 72, 55),
      length: lengthP(0.05, 0.4, 0.15),
      drop: amount('Drop', 0.6, 'How far the pitch falls.'),
      tone: choice('Tone', [['square', 'Thud'], ['saw', 'Buzz'], ['noise', 'Crunch']], 'square', { what: 'What the hit is made of.' }),
      punch: amount('Punch', 0.5, 'A harder hit at the start.'),
    },
    random: (r) => ({
      pitch: r.int(44, 68),
      length: r.range(0.08, 0.28),
      drop: r.range(0.3, 1),
      tone: r.weighted([['square', 3], ['saw', 2], ['noise', 3]]),
      punch: r.range(0.2, 0.7),
    }),
    synth: (p) => ({
      wave: p.tone,
      duty: p.tone === 'square' ? 0.25 : 0,
      pitch: p.pitch,
      attack: 0,
      sustain: p.length * 0.12,
      punch: p.punch,
      decay: p.length * 0.88,
      slide: -uncurve((0.5 + p.drop * 2.5) / p.length, SLIDE_MAX),
      hpf: cutX(80),
    }),
  },

  blip: {
    name: 'Blip',
    what: 'A clean, short beep, for menus and selections.',
    params: {
      pitch: pitchP(60, 96, 76),
      length: lengthP(0.05, 0.3, 0.1),
      tone: choice('Tone', [['square', 'Retro'], ['saw', 'Buzz'], ['triangle', 'Mellow'], ['sine', 'Pure']], 'square', {
        what: 'The colour of the beep.' }),
      thin: amount('Thin', 0.2, 'From a round tone to a thin, nasal one (Retro only).'),
      bend: num('Bend', -1, 1, 0.01, 0, { unit: '%', what: 'Bends the pitch down (left) or up (right).' }),
    },
    random: (r) => ({
      pitch: r.int(64, 90),
      length: r.range(0.06, 0.2),
      tone: r.weighted([['square', 4], ['saw', 1], ['triangle', 2], ['sine', 2]]),
      thin: r.range(0, 0.6),
      bend: r.chance(0.3) ? r.range(-0.5, 0.5) : 0,
    }),
    synth: (p) => ({
      wave: p.tone,
      duty: p.thin * 0.8,
      pitch: p.pitch,
      attack: 0,
      sustain: p.length * 0.5,
      decay: p.length * 0.5,
      slide: uncurve(p.bend / p.length, SLIDE_MAX),
      hpf: cutX(100),
    }),
  },

  click: {
    name: 'Click',
    what: 'A tiny tick, for buttons, toggles and UI taps.',
    params: {
      pitch: pitchP(72, 112, 96),
      length: lengthP(0.008, 0.045, 0.02, 0.001),
      tone: choice('Tone', [['triangle', 'Tick'], ['noise', 'Snap'], ['square', 'Pop'], ['sine', 'Knock']], 'triangle', {
        what: 'What the click sounds like.' }),
      brightness: amount('Brightness', 0.5, 'From a dull tap to a crisp one.'),
    },
    random: (r) => ({
      pitch: r.int(84, 108),
      length: r.range(0.01, 0.035),
      tone: r.weighted([['triangle', 3], ['noise', 3], ['square', 2], ['sine', 2]]),
      brightness: r.range(0.2, 0.9),
    }),
    synth: (p) => {
      const base = { wave: p.tone, attack: 0, sustain: 0, decay: p.length, pitch: p.pitch }
      const lpf = cutX(expLerp(3000, 20000, p.brightness))
      const hpf = cutX(expLerp(100, 2000, p.brightness))
      if (p.tone === 'square') return { ...base, pitch: p.pitch - 12, slide: -uncurve(2 / p.length, SLIDE_MAX), lpf, hpf }
      if (p.tone === 'sine') return { ...base, pitch: p.pitch - 24, slide: -uncurve(0.5 / p.length, SLIDE_MAX), lpf, hpf }
      return { ...base, lpf, hpf }
    },
  },

  whoosh: {
    name: 'Whoosh',
    what: 'A swish of air, for swings, dashes and transitions.',
    params: {
      length: lengthP(0.15, 1.5, 0.5),
      sweep: num('Sweep', -1, 1, 0.01, 0.6, { unit: '%', what: 'The air sweeps down (left) or up (right).' }),
      brightness: amount('Brightness', 0.5, 'A dark rush of air or a bright hiss.'),
      whistle: amount('Whistle', 0.3, 'A ringing, whistling edge.'),
      swell: amount('Swell', 0.5, 'How slowly it builds before it fades.'),
    },
    random: (r) => ({
      length: r.range(0.25, 1.0),
      sweep: (r.chance(0.7) ? 1 : -1) * r.range(0.3, 1),
      brightness: r.range(0.2, 0.8),
      whistle: r.range(0, 0.6),
      swell: r.range(0.3, 0.7),
    }),
    synth: (p) => {
      const attack = p.length * (0.1 + 0.6 * p.swell)
      const center = expLerp(400, 6000, p.brightness)
      const octaves = p.sweep * 3
      // Start so the cutoff passes the centre at the loudest point of the swell.
      const start = clamp(center * Math.pow(2, (-octaves * attack) / p.length), 60, 16000)
      return {
        wave: 'noise',
        pitch: 100,
        attack,
        sustain: 0,
        decay: p.length - attack,
        lpf: cutX(start),
        lpfSweep: uncurve(octaves / p.length, FILTER_SWEEP_MAX),
        lpfResonance: p.whistle * 0.85,
        hpf: cutX(80),
      }
    },
  },

  magic: {
    name: 'Magic',
    what: 'A shimmering run of notes, for spells, sparkles and rewards.',
    params: {
      pitch: pitchP(67, 88, 79),
      length: lengthP(0.3, 2.5, 1),
      notes: choice('Notes', [['major', 'Major'], ['penta', 'Pentatonic'], ['minor', 'Minor'], ['fifths', 'Fifths'], ['octave', 'Octaves']], 'major', {
        what: 'Which notes the sparkle runs through.' }),
      speed: amount('Speed', 0.5, 'How quickly it runs through the notes.'),
      shimmer: amount('Shimmer', 0.5, 'A glittery wobble and swirl.'),
      tone: choice('Tone', [['triangle', 'Glass'], ['sine', 'Soft'], ['square', 'Retro']], 'triangle', { what: 'The colour of the notes.' }),
    },
    random: (r) => ({
      pitch: r.int(70, 86),
      length: r.range(0.6, 1.8),
      notes: r.weighted([['major', 3], ['penta', 3], ['fifths', 1], ['octave', 1], ['minor', 1]]),
      speed: r.range(0.2, 0.8),
      shimmer: r.range(0.2, 0.8),
      tone: r.weighted([['triangle', 3], ['sine', 3], ['square', 1]]),
    }),
    // Shimmer is a fast, shallow vibrato plus shorter, sparklier notes. No
    // phaser here: its comb sits still on steady notes and can null one whole.
    synth: (p) => ({
      wave: p.tone,
      duty: p.tone === 'square' ? 0.2 : 0,
      pitch: p.pitch,
      attack: 0.005,
      sustain: p.length * 0.3,
      punch: 0.15,
      decay: p.length * 0.7 - 0.005,
      repeat: Math.min(0.12 - p.speed * 0.085, p.length / 4), // at least four notes
      repeatGap: 0.05 + p.shimmer * 0.3,
      repeatNotes: p.notes,
      vibDepth: uncurve(0.1 + p.shimmer * 0.5, VIB_DEPTH_MAX),
      vibSpeed: uncurve(9 + p.shimmer * 5, VIB_SPEED_MAX),
      lpf: p.tone === 'square' ? cutX(6000) : 1,
      hpf: cutX(120),
    }),
  },

  alarm: {
    name: 'Alarm',
    what: 'A repeating warning, for alerts, timers and danger.',
    params: {
      pitch: pitchP(64, 88, 76),
      length: lengthP(0.4, 2.5, 1.2),
      style: choice('Style', [['two', 'Two-tone'], ['whoop', 'Whoop'], ['beep', 'Beeps']], 'two', { what: 'How the alarm moves.' }),
      interval: num('Second note', -12, 12, 1, -5, {
        unit: 'st', what: 'How far the other note is from the first (for Whoop, how far it sweeps).' }),
      speed: amount('Speed', 0.5, 'How fast it repeats.'),
      tone: choice('Tone', [['square', 'Retro'], ['saw', 'Harsh'], ['triangle', 'Soft']], 'square', { what: 'The colour of the alarm.' }),
    },
    random: (r) => ({
      pitch: r.int(68, 84),
      length: r.range(0.6, 1.8),
      style: r.weighted([['two', 3], ['whoop', 2], ['beep', 2]]),
      interval: r.pick([-7, -5, -4, -3, 3, 4, 5, 7]),
      speed: r.range(0.2, 0.8),
      tone: r.weighted([['square', 4], ['saw', 2], ['triangle', 2]]),
    }),
    synth: (p) => {
      // At least three rounds fit, so a short alarm still reads as an alarm.
      const rt = Math.min(0.4 - p.speed * 0.32, p.length / 3)
      const decay = Math.min(0.12, p.length * 0.3)
      const base = {
        wave: p.tone,
        pitch: p.pitch,
        attack: 0,
        sustain: p.length - decay,
        decay,
        repeat: rt,
        lpf: p.tone === 'saw' ? 1 : cutX(8000),
        hpf: cutX(150),
      }
      if (p.style === 'whoop') {
        const span = p.interval === 0 ? 7 : p.interval
        return { ...base, slide: uncurve(span / 12 / (rt * 0.85), SLIDE_MAX), repeatGap: 0.15 }
      }
      if (p.style === 'beep') return { ...base, arpAmount: p.interval, arpTime: rt * 0.35, repeatGap: 0.3 }
      return { ...base, arpAmount: p.interval, arpTime: rt / 2 }
    },
  },

  bubble: {
    name: 'Bubble',
    what: 'Rising watery blips, for water, pops and potions.',
    params: {
      pitch: pitchP(55, 84, 70),
      length: lengthP(0.1, 1.2, 0.4),
      fizz: amount('Fizz', 0.5, 'How many bubbles: a few slow ones or a quick fizz.'),
      rise: amount('Rise', 0.5, 'How far each bubble swoops up.'),
      pattern: choice('Pattern', [['random', 'Random'], ['climb', 'Rising'], ['same', 'Steady']], 'random', {
        what: 'How the bubbles move from one to the next.' }),
    },
    random: (r) => ({
      pitch: r.int(60, 80),
      length: r.range(0.2, 0.8),
      fizz: r.range(0.2, 0.9),
      rise: r.range(0.2, 0.9),
      pattern: r.weighted([['random', 4], ['climb', 2], ['same', 1]]),
    }),
    synth: (p) => {
      const rt = 0.16 - p.fizz * 0.11
      const gap = 0.45
      const octaves = 0.4 + p.rise * 1.4
      return {
        wave: 'sine',
        pitch: p.pitch,
        attack: 0,
        sustain: p.length * 0.5,
        decay: p.length * 0.5,
        slide: uncurve(octaves / ((1 - gap) * rt), SLIDE_MAX),
        repeat: rt,
        repeatGap: gap,
        repeatNotes: p.pattern,
        hpf: cutX(100),
      }
    },
  },
}

/** The twelve categories, in tile order: { name, what, params } (params = the friendly sliders). */
export const GENERATORS = deepFreeze(
  Object.fromEntries(Object.entries(CATS).map(([k, c]) => [k, { name: c.name, what: c.what, params: c.params }])),
)

// --- params: schemas, defaults, limits -----------------------------------------------

/** True when params are the full synth's (they carry a `wave`), not a category's sliders. */
const isFull = (params) => !!params && typeof params === 'object' && 'wave' in params

/**
 * The schema a gen's params follow: the full synth (PARAMS) for type SYNTH or
 * when the params carry a `wave` (a category sound opened in Advanced), else
 * the category's sliders. Throws on an unknown type.
 */
export function schemaFor(type, params) {
  if (type === SYNTH || isFull(params)) return PARAMS
  const c = CATS[type]
  if (!c) {
    const known = [...Object.keys(CATS), SYNTH].join(', ')
    throw new Error(`Unknown sound type "${type}". Expected one of: ${known}.`)
  }
  return c.params
}

function clampWith(schema, params) {
  const src = params && typeof params === 'object' ? params : {}
  const out = {}
  for (const [k, s] of Object.entries(schema)) {
    const v = src[k]
    if (s.kind === 'choice') out[k] = s.options.some(([o]) => o === v) ? v : s.default
    else if (s.kind === 'bool') out[k] = v == null ? s.default : Boolean(v)
    else {
      const n = typeof v === 'string' && v.trim() === '' ? NaN : Number(v)
      out[k] = v != null && Number.isFinite(n) ? clamp(n, s.min, s.max) : s.default
    }
  }
  return out
}

const decimals = (step) => {
  const s = String(step)
  const i = s.indexOf('.')
  return i < 0 ? 0 : s.length - i - 1
}

function roundWith(schema, params) {
  const out = { ...params }
  for (const [k, s] of Object.entries(schema)) {
    if (s.kind || typeof out[k] !== 'number') continue
    const v = s.min + Math.round((out[k] - s.min) / s.step) * s.step
    out[k] = clamp(Number(v.toFixed(decimals(s.step))), s.min, s.max)
  }
  return out
}

/** The default params of a category, or of the full synth for SYNTH. */
export function defaults(type) {
  const schema = schemaFor(type)
  return Object.fromEntries(Object.entries(schema).map(([k, s]) => [k, s.default]))
}

/** Params merged over the defaults and held inside the schema's limits (missing or broken values -> default). */
export function clampParams(type, params) {
  return clampWith(schemaFor(type, params), params)
}

/**
 * The full synth params a gen plays with: a category's sliders mapped onto
 * the synth, or the full params as they are. Rounded to the schema's steps.
 * Throws on an unknown type.
 */
function synthParamsOf(type, params) {
  const schema = schemaFor(type, params)
  if (schema === PARAMS) return roundWith(PARAMS, clampWith(PARAMS, params))
  const p = clampWith(schema, params)
  return roundWith(PARAMS, clampWith(PARAMS, { ...SYNTH_DEFAULTS, ...CATS[type].synth(p) }))
}

/**
 * The same sound as full synth params, for an Advanced panel:
 * { type: SYNTH, params, seed }. generate(toSynth(gen)) gives exactly
 * generate(gen). (A category's type can also be kept with the full params:
 * generate() reads any params that carry `wave` as the full synth.)
 */
export function toSynth(gen) {
  if (!gen || typeof gen !== 'object') throw new Error('Nothing to convert: expected { type, params, seed }.')
  return { type: SYNTH, params: synthParamsOf(gen.type, gen.params), seed: seedOf(gen.seed ?? 1) }
}

// --- randomize and mutate ------------------------------------------------------------

/** A new sound in that category (or a random full synth for SYNTH): params, same seed -> same params. */
export function randomize(type, seed = 1) {
  const r = rng(mix(seed, `randomize:${type}`))
  if (type === SYNTH) return randomSynth(r)
  const c = CATS[type]
  if (!c) schemaFor(type) // throws the plain message
  return roundWith(c.params, clampWith(c.params, c.random(r)))
}

// sfxr's "Random" button, kept usable: audible length, a filter pair that
// leaves something to hear, and a pitch that does not run off.
function randomSynth(r) {
  const wave = r.weighted([['square', 3], ['saw', 2], ['sine', 2], ['triangle', 2], ['noise', 2]])
  const p = {
    ...SYNTH_DEFAULTS,
    wave,
    pitch: wave === 'noise' ? r.range(24, 80) : r.range(45, 96),
    duty: wave === 'square' ? r.range(0, 0.8) : 0,
    dutySweep: wave === 'square' && r.chance(0.3) ? r.range(-0.4, 0.4) : 0,
    attack: r.chance(0.7) ? 0 : r.range(0, 0.25),
    sustain: r.range(0.02, 0.4),
    punch: r.chance(0.5) ? r.range(0, 0.7) : 0,
    decay: r.range(0.08, 0.8),
    slide: r.chance(0.6) ? r.range(-0.45, 0.45) : 0,
    deltaSlide: r.chance(0.2) ? r.range(-0.2, 0.2) : 0,
    vibDepth: r.chance(0.3) ? r.range(0, 0.5) : 0,
    vibSpeed: r.range(0.2, 0.7),
    arpAmount: r.chance(0.35) ? r.pick([-12, -7, -5, 3, 4, 5, 7, 12]) : 0,
    arpTime: r.range(0.03, 0.3),
    repeat: r.chance(0.25) ? r.range(0.05, 0.3) : 0,
    repeatGap: r.chance(0.3) ? r.range(0, 0.5) : 0,
    repeatNotes: r.weighted([['same', 6], ['major', 1], ['penta', 1], ['climb', 1], ['random', 1]]),
    phaserOffset: r.chance(0.25) ? r.range(-0.6, 0.6) : 0,
    phaserSweep: r.chance(0.25) ? r.range(-0.5, 0.5) : 0,
    lpf: r.chance(0.5) ? 1 : r.range(0.45, 1),
    lpfSweep: r.chance(0.3) ? r.range(-0.4, 0.4) : 0,
    lpfResonance: r.chance(0.3) ? r.range(0, 0.7) : 0,
    hpf: r.chance(0.6) ? 0 : r.range(0, 0.35),
    hpfSweep: r.chance(0.15) ? r.range(-0.3, 0.3) : 0,
  }
  return roundWith(PARAMS, clampWith(PARAMS, p))
}

/** The category whose sliders exactly match these params' keys (for mutate without a type). */
function typeOfParams(params) {
  if (isFull(params)) return SYNTH
  const keys = Object.keys(params || {}).sort().join(',')
  for (const [type, c] of Object.entries(CATS)) if (Object.keys(c.params).sort().join(',') === keys) return type
  return null
}

/**
 * A close variation: each number moves at most `amount` of its slider's range
 * (a note at most `amount` of two octaves), a choice rarely flips. At least one
 * value always changes (unless amount is 0). Pass `type` when the params may
 * be ambiguous; without it the schema is found from the params' keys.
 * Same params, seed and amount -> same result.
 */
export function mutate(params, seed = 1, amount = 0.15, type) {
  const t = type != null ? (isFull(params) ? SYNTH : type) : typeOfParams(params)
  if (t == null) return { ...(params || {}) }
  const schema = schemaFor(t, params)
  const base = clampWith(schema, params)
  const a = clamp(Number(amount) || 0, 0, 1)
  if (a === 0) return base
  const r = rng(mix(seed, `mutate:${t}`))
  const out = { ...base }
  const numeric = []
  for (const [k, s] of Object.entries(schema)) {
    if (s.kind === 'choice') {
      if (r.chance(a * 0.3)) out[k] = r.pick(s.options.filter(([o]) => o !== base[k]))[0]
      continue
    }
    if (s.kind === 'bool') {
      if (r.chance(a * 0.2)) out[k] = !base[k]
      continue
    }
    numeric.push(k)
    const span = s.unit === 'note' ? Math.min(24, s.max - s.min) : s.max - s.min
    const u = r.range(-1, 1)
    if (r.chance(0.65)) out[k] = clamp(base[k] + u * a * span, s.min, s.max)
  }
  const rounded = roundWith(schema, out)
  const changed = Object.keys(schema).some((k) => rounded[k] !== base[k])
  if (!changed && numeric.length) {
    // Nothing moved after rounding: nudge one value by one step, inside its limits.
    const k = numeric[Math.floor(r.next() * numeric.length)]
    const s = schema[k]
    const up = base[k] + s.step <= s.max
    rounded[k] = roundWith(schema, { [k]: up ? base[k] + s.step : base[k] - s.step })[k]
  }
  return rounded
}

// --- key -----------------------------------------------------------------------------

const PC = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 }

/** 'Eb', 'E♭', 'D#', 'C' or a number 0-11 -> 0-11; anything else -> null. */
function pitchClass(x) {
  if (typeof x === 'number') return Number.isInteger(x) ? ((x % 12) + 12) % 12 : null
  const m = typeof x === 'string' ? /^([A-Ga-g])([b♭#♯]?)$/.exec(x.trim()) : null
  if (!m) return null
  const shift = m[2] === 'b' || m[2] === '♭' ? -1 : m[2] ? 1 : 0
  return (PC[m[1].toUpperCase()] + shift + 12) % 12
}

/** The key note (MIDI) nearest to `m`, inside [lo, hi]; ties go down. null when none fits. */
function nearestInKey(m, set, lo, hi) {
  let best = null
  for (let n = Math.ceil(lo); n <= Math.floor(hi); n++) {
    if (!set.has(((n % 12) + 12) % 12)) continue
    if (best === null || Math.abs(n - m) < Math.abs(best - m) - 1e-9) best = n
  }
  return best
}

/**
 * The base pitch moved to the nearest note of the key (pitchClasses like
 * ['Eb','F','G','Bb','C'], Outposts' key). Jumps that name a second note
 * (Coin's jump, Alarm's second note, the synth's arpeggio jump) move too, so
 * that note lands in the key. Params without a pitch come back unchanged.
 */
export function snapToKey(params, pitchClasses) {
  const out = { ...(params || {}) }
  const set = new Set((Array.isArray(pitchClasses) ? pitchClasses : []).map(pitchClass).filter((x) => x !== null))
  if (!set.size || typeof out.pitch !== 'number' || !Number.isFinite(out.pitch)) return out
  const type = typeOfParams(out)
  const schema = type ? schemaFor(type, out) : null
  const ps = schema?.pitch || { min: 0, max: 127 }
  const pitch = nearestInKey(out.pitch, set, ps.min, ps.max)
  if (pitch === null) return out
  out.pitch = pitch
  // The interval of a second note, kept in its limits and on the same side.
  for (const key of ['jump', 'interval', 'arpAmount']) {
    const s = schema?.[key]
    if (!s || typeof out[key] !== 'number' || out[key] === 0) continue
    const want = pitch + out[key]
    const lo = out[key] > 0 ? pitch + Math.max(1, s.min) : pitch + s.min
    const hi = out[key] > 0 ? pitch + s.max : pitch + Math.min(-1, s.max)
    const target = nearestInKey(want, set, lo, hi)
    if (target !== null) out[key] = target - pitch
  }
  return out
}

// --- the synth -----------------------------------------------------------------------

// Band-limited step correction (polyBLEP) for the square and saw edges.
function blep(t, dt) {
  if (t < dt) {
    t /= dt
    return t + t - t * t - 1
  }
  if (t > 1 - dt) {
    t = (t - 1) / dt
    return t * t + t + t + 1
  }
  return 0
}

/**
 * One sound from full synth params (already clamped). Returns the raw signal:
 * not yet faded, de-DC'd or scaled.
 */
function renderSynth(P, sr, seed) {
  const att = P.attack
  const sus = P.sustain
  const dec = P.decay
  const total = Math.max(0.01, att + sus + dec)
  const N = Math.max(1, Math.round(total * sr))
  const out = new Float32Array(N)
  const noise = mulberry32(mix(seed, 'noise'))
  const melodyRand = mulberry32(mix(seed, 'melody'))

  // Pitch.
  const f0 = midiHz(P.pitch)
  const limitHz = P.pitchLimit > 0 ? midiHz(P.pitchLimit) : 0
  const slide0 = curve(P.slide, SLIDE_MAX) // octaves per second
  const dslide = curve(P.deltaSlide, DSLIDE_MAX) / sr // change of the slide, per sample
  const vibOct = (curve(P.vibDepth, VIB_DEPTH_MAX) / 12) * (P.vibDepth > 0 && P.vibSpeed > 0 ? 1 : 0)
  const vibInc = curve(P.vibSpeed, VIB_SPEED_MAX) / sr
  const arpOct = P.arpAmount / 12
  const arpAt = Math.round(Math.max(0.005, P.arpTime) * sr)
  const fMax = 0.45 * sr
  const fMin = 5

  // Square width.
  const w0 = widthOf(P.duty)
  const dw = (-P.dutySweep * WIDTH_SWEEP_MAX) / sr

  // Repeat.
  const rt = P.repeat > 0 ? Math.max(0.02, P.repeat) : 0
  const rtS = rt ? Math.max(1, Math.round(rt * sr)) : 0
  const gap = rt ? P.repeatGap : 0
  const onS = Math.round((1 - gap) * rtS)
  const rampS = Math.max(1, Math.round(0.002 * sr))
  const melody = MELODIES[P.repeatNotes] || MELODIES.same
  const offsetFor = (cycle) => {
    if (melody.random) return cycle === 0 ? 0 : Math.round(melodyRand() * 14) - 5
    const seq = melody.seq
    return melody.hold ? seq[Math.min(cycle, seq.length - 1)] : seq[cycle % seq.length]
  }

  // Phaser: a swept short delay added to the sound.
  const phOn = P.phaserOffset !== 0 || P.phaserSweep !== 0
  const ph0 = curve(P.phaserOffset, PHASER_MAX) / 1000 // seconds
  const phRate = curve(P.phaserSweep, PHASER_SWEEP_MAX) / 1000 // seconds per second
  const maxDelay = 0.02 * sr
  let size = 1
  while (size < maxDelay + 4) size <<= 1
  const dbuf = phOn ? new Float32Array(size) : null
  const mask = size - 1

  // Low-pass: a resonant state-variable filter (topology-preserving), with a sweep.
  const lpOn = P.lpf < 0.999 || P.lpfSweep !== 0
  const lpK = 1 / (0.707 + P.lpfResonance * P.lpfResonance * 11)
  const lpF0 = cutHz(P.lpf)
  const lpSw = curve(P.lpfSweep, FILTER_SWEEP_MAX)
  let la1 = 0, la2 = 0, la3 = 0, lic1 = 0, lic2 = 0
  const lpCoef = (t) => {
    const fc = clamp(lpF0 * Math.pow(2, lpSw * t), 30, fMax)
    const g = Math.tan((Math.PI * fc) / sr)
    la1 = 1 / (1 + g * (g + lpK))
    la2 = g * la1
    la3 = g * la2
  }
  // High-pass: the same filter, Butterworth damping, its high output.
  const hpOn = P.hpf > 0.001 || P.hpfSweep !== 0
  const hpK = Math.SQRT2
  const hpF0 = cutHz(P.hpf)
  const hpSw = curve(P.hpfSweep, FILTER_SWEEP_MAX)
  let ha1 = 0, ha2 = 0, ha3 = 0, hic1 = 0, hic2 = 0
  const hpCoef = (t) => {
    const fc = clamp(hpF0 * Math.pow(2, hpSw * t), 10, fMax)
    const g = Math.tan((Math.PI * fc) / sr)
    ha1 = 1 / (1 + g * (g + hpK))
    ha2 = g * ha1
    ha3 = g * ha2
  }
  if (lpOn) lpCoef(0)
  if (hpOn) hpCoef(0)
  const lpSweeping = lpOn && lpSw !== 0
  const hpSweeping = hpOn && hpSw !== 0

  // Envelope, in samples.
  const attS = att * sr
  const susS = sus * sr
  const decS = dec * sr
  const punch = P.punch

  const wave = P.wave
  let oct = 0 // octaves above the start pitch, from slides and jumps
  let rate = slide0 / sr // octaves per sample
  let arpDone = arpOct === 0
  let w = w0
  let ph = 0
  let vph = 0
  let nstep = 1 // >= 1 draws a fresh noise value
  let nval = 0
  let ct = 0 // samples since the last repeat
  let cycle = 0
  let wpos = 0
  let end = N

  for (let i = 0; i < N; i++) {
    // Repeat: restart the pitch, slide, jump and width.
    if (rtS && ct >= rtS) {
      ct = 0
      cycle++
      oct = offsetFor(cycle) / 12
      rate = slide0 / sr
      arpDone = arpOct === 0
      w = w0
    }
    if (!arpDone && ct >= arpAt) {
      oct += arpOct
      arpDone = true
    }
    rate += dslide / sr
    oct += rate

    let f = f0 * Math.pow(2, oct)
    if (limitHz && f < limitHz) {
      end = i
      break
    }
    if (vibOct) {
      f *= Math.pow(2, vibOct * Math.sin(TAU * vph))
      vph += vibInc
      if (vph >= 1) vph -= 1
    }
    f = f < fMin ? fMin : f > fMax ? fMax : f
    const dt = f / sr

    // Oscillator.
    ph += dt
    if (ph >= 1) ph -= Math.floor(ph)
    let s
    if (wave === 'square') {
      w += dw
      w = w < 0.03 ? 0.03 : w > 0.5 ? 0.5 : w
      s = ph < w ? 1 : -1
      s += blep(ph, dt)
      let t2 = ph - w
      if (t2 < 0) t2 += 1
      s -= blep(t2, dt)
    } else if (wave === 'saw') {
      s = 1 - 2 * ph + blep(ph, dt)
    } else if (wave === 'sine') {
      s = Math.sin(TAU * ph)
    } else if (wave === 'triangle') {
      s = 4 * Math.abs(ph - 0.5) - 1
    } else {
      nstep += 32 * dt
      if (nstep >= 1) {
        nstep -= Math.floor(nstep)
        nval = noise() * 2 - 1
      }
      s = nval
    }

    // Filters.
    if (lpOn) {
      if (lpSweeping && (i & 15) === 0) lpCoef(i / sr)
      const v3 = s - lic2
      const v1 = la1 * lic1 + la2 * v3
      const v2 = lic2 + la2 * lic1 + la3 * v3
      lic1 = 2 * v1 - lic1
      lic2 = 2 * v2 - lic2
      s = v2
    }
    if (hpOn) {
      if (hpSweeping && (i & 15) === 0) hpCoef(i / sr)
      const v3 = s - hic2
      const v1 = ha1 * hic1 + ha2 * v3
      const v2 = hic2 + ha2 * hic1 + ha3 * v3
      hic1 = 2 * v1 - hic1
      hic2 = 2 * v2 - hic2
      s = s - hpK * v1 - v2
    }

    // Phaser.
    if (phOn) {
      dbuf[wpos] = s
      let d = Math.abs(ph0 + phRate * (i / sr)) * sr
      if (d > maxDelay) d = maxDelay
      const di = Math.floor(d)
      const fr = d - di
      const a = dbuf[(wpos - di) & mask]
      const b = dbuf[(wpos - di - 1) & mask]
      s += a + (b - a) * fr
      wpos = (wpos + 1) & mask
    }

    // Envelope.
    let env
    if (i < attS) env = i / attS
    else if (i < attS + susS) env = 1 + 2 * punch * (1 - (i - attS) / susS)
    else env = decS > 0 ? 1 - (i - attS - susS) / decS : 0
    if (env < 0) env = 0

    // Repeat gap: each repeat sounds only for its first (1 - gap), with 2 ms edges.
    let gate = 1
    if (gap > 0) {
      gate = ct < rampS ? ct / rampS : 1
      const left = (onS - ct) / rampS
      if (left < gate) gate = left < 0 ? 0 : left
    }

    out[i] = s * env * gate
    ct++
  }

  if (end < N) {
    // Stopped by "Stop below": a 4 ms fade where it stops.
    const fade = Math.min(end, Math.round(0.004 * sr))
    for (let j = 0; j < fade; j++) out[end - fade + j] *= 1 - (j + 1) / fade
    return out.slice(0, Math.max(1, end))
  }
  return out
}

/** No DC, soft edges, a silent last TAIL_QUIET_S, at least MIN_SECONDS, peak at PEAK_DB. */
function finish(x, sr) {
  const n = x.length
  // DC blocker (10 Hz one-pole high-pass).
  const R = Math.exp((-TAU * 10) / sr)
  let x1 = 0
  let y1 = 0
  for (let i = 0; i < n; i++) {
    const v = x[i]
    const y = v - x1 + R * y1
    x1 = v
    y1 = y
    x[i] = y
  }
  // The final length (short sounds are padded with silence) and where the sound
  // has to be silent from: TAIL_QUIET_S before the end, or where it ends if that is earlier.
  const len = Math.max(n, Math.ceil(MIN_SECONDS * sr))
  const stop = Math.max(0, Math.min(n, len - Math.ceil(TAIL_QUIET_S * sr)))
  // 1 ms raised-cosine fade in; an 8 ms fade out (at most a fifth of the sound)
  // that reaches silence at `stop`; silence after it.
  const fin = Math.min(Math.round(0.001 * sr), Math.floor(n / 4))
  for (let i = 0; i < fin; i++) x[i] *= 0.5 - 0.5 * Math.cos((Math.PI * i) / fin)
  const fout = Math.max(1, Math.min(Math.round(0.008 * sr), Math.floor(stop / 5)))
  for (let j = 0; j < fout && j < stop; j++) x[stop - 1 - j] *= 0.5 - 0.5 * Math.cos((Math.PI * j) / fout)
  for (let i = stop; i < n; i++) x[i] = 0
  const out = len === n ? x : new Float32Array(len)
  if (out !== x) out.set(x)
  // Whatever mean is left: take it out under a Hann bump over the sounding part,
  // so its ends and the silent tail stay at zero.
  let sum = 0
  for (let i = 0; i < stop; i++) sum += out[i]
  if (sum !== 0 && stop > 2) {
    const k = sum / stop / 0.5 // a Hann window averages 0.5
    for (let i = 0; i < stop; i++) out[i] -= k * (0.5 - 0.5 * Math.cos((TAU * i) / (stop - 1)))
  }
  // Peak to PEAK_DB.
  let peak = 0
  for (let i = 0; i < len; i++) {
    const a = Math.abs(out[i])
    if (a > peak) peak = a
  }
  if (!(peak > 1e-9) || !Number.isFinite(peak)) return new Float32Array(len)
  const g = PEAK / peak
  for (let i = 0; i < len; i++) out[i] *= g
  return out
}

/**
 * The sound of a gen: { type, params, seed } -> Float32Array, mono, at `sr`.
 * type is a category (coin, jump...) or SYNTH; params are that category's
 * sliders or the full synth (missing or broken values -> defaults). Pure and
 * deterministic. Throws a plain Error on an unknown type.
 */
export function generate(gen, sr = SAMPLE_RATE) {
  if (!gen || typeof gen !== 'object') throw new Error('Nothing to generate: expected { type, params, seed }.')
  const rate = Number(sr)
  if (!Number.isFinite(rate) || rate < 8000 || rate > 192000) {
    throw new Error(`Sample rate ${JSON.stringify(sr)} is not usable: expected 8000 to 192000.`)
  }
  const full = synthParamsOf(gen.type, gen.params)
  return finish(renderSynth(full, rate, seedOf(gen.seed ?? 1)), rate)
}

// --- labels --------------------------------------------------------------------------

const FLATS = ['C', 'Db', 'D', 'Eb', 'E', 'F', 'Gb', 'G', 'Ab', 'A', 'Bb', 'B']

/** A MIDI note number as a name with flats: 63 -> 'Eb4', 63.2 -> 'Eb4 +20c'. */
export function noteLabel(m) {
  const n = Math.round(m)
  const cents = Math.round((m - n) * 100)
  const name = FLATS[((n % 12) + 12) % 12] + (Math.floor(n / 12) - 1)
  return cents ? `${name} ${cents > 0 ? '+' : ''}${cents}c` : name
}

const round2 = (v) => (Math.abs(v) >= 100 ? Math.round(v) : Math.abs(v) >= 10 ? Math.round(v * 10) / 10 : Math.round(v * 100) / 100)
const hzLabel = (hz) => (hz >= 1000 ? `${round2(hz / 1000)} kHz` : `${Math.round(hz)} Hz`)
const signed = (v, unit) => (v === 0 ? 'Off' : `${v > 0 ? '+' : ''}${round2(v)} ${unit}`)
const timeLabel = (s) => (s < 1 ? `${Math.round(s * 1000)} ms` : `${round2(s)} s`)

/**
 * A slider value as a person reads it: 84 (unit 'note') -> 'C6', 0.35 s ->
 * '350 ms', a cutoff -> '1.2 kHz', a slide -> '+4.5 oct/s', a choice -> its label.
 */
export function formatParam(spec, value) {
  if (!spec) return String(value)
  if (spec.kind === 'choice') return (spec.options.find(([v]) => v === value) || [value, String(value)])[1]
  if (spec.kind === 'bool') return value ? 'On' : 'Off'
  const v = Number(value)
  if (!Number.isFinite(v)) return String(value)
  switch (spec.display) {
    case 'slide': return signed(curve(v, SLIDE_MAX), 'oct/s')
    case 'dslide': return signed(curve(v, DSLIDE_MAX), 'oct/s²')
    case 'vibDepth': return v === 0 ? 'Off' : `${round2(curve(v, VIB_DEPTH_MAX))} st`
    case 'vibSpeed': return `${round2(curve(v, VIB_SPEED_MAX))} Hz`
    case 'phaser': return v === 0 ? 'Off' : `${round2(Math.abs(curve(v, PHASER_MAX)))} ms`
    case 'phaserSweep': return signed(curve(v, PHASER_SWEEP_MAX), 'ms/s')
    case 'filterSweep': return signed(curve(v, FILTER_SWEEP_MAX), 'oct/s')
    case 'lpf': return v >= 0.999 ? 'Off' : hzLabel(cutHz(v))
    case 'hpf': return v <= 0.001 ? 'Off' : hzLabel(cutHz(v))
    case 'width': return `${Math.round(widthOf(v) * 100)}%`
    case 'repeat': return v === 0 ? 'Off' : timeLabel(Math.max(0.02, v))
    default:
  }
  switch (spec.unit) {
    case 'note': return spec.min === 0 && v === 0 ? 'Off' : noteLabel(v)
    case 's': return timeLabel(v)
    case '%': return `${Math.round(v * 100)}%`
    case 'st': return v === 0 ? '0' : `${v > 0 ? '+' : ''}${v} st`
    default: return `${round2(v)}${spec.unit ? ` ${spec.unit}` : ''}`
  }
}

/** A short label for a gen: "Coin · C6 · 350 ms", "Synth · Square · A4 · 420 ms", "Coin (advanced) · Square · C6 · 350 ms". */
export function describe(gen) {
  if (!gen || typeof gen !== 'object') return 'Nothing'
  const full = isFull(gen.params) || gen.type === SYNTH
  const c = CATS[gen.type]
  if (!c && !full) return `Unknown sound type "${gen.type}"`
  let p
  try {
    p = synthParamsOf(gen.type, gen.params)
  } catch {
    return `Unknown sound type "${gen.type}"`
  }
  const sliders = full ? null : clampWith(c.params, gen.params)
  const len = Math.max(MIN_SECONDS, sliders?.length ?? p.attack + p.sustain + p.decay)
  const bits = [full ? (c ? `${c.name} (advanced)` : 'Synth') : c.name]
  if (full) bits.push(formatParam(PARAMS.wave, p.wave))
  if (p.wave !== 'noise') bits.push(noteLabel(p.pitch))
  bits.push(timeLabel(len))
  return bits.join(' · ')
}

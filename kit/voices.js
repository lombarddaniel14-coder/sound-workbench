// The nine instruments of the sound kit, as sample math.
//
// Each voice adds one note into a Float32Array: `voice(out, note)`, where
// `note` is { at, len, lv, f, f1, mode, detune, sr, rand }:
//   at     start, seconds          len  seconds until the note is down 60 dB
//   lv     level, 0-1              f    pitch in Hz (pitched voices; shifted already)
//   f1     glide target in Hz, or 0                  mode  'up', 'swell'... (unpitched)
//   detune ratio offset of the whole sound (unpitched voices move their filters by it)
//   sr     sample rate             rand a seeded generator (mulberry32), never Math.random
//
// Rules every voice keeps:
//   - a 3 ms attack, so nothing clicks on;
//   - `len` is the time the note takes to fall 60 dB (the decay constants are
//     derived from it: a partial that should last `len` decays with len / ln 1000);
//   - after `len` a 10 ms cosine fade to exactly zero, so nothing is written past
//     at + len + 0.01 and nothing clicks off;
//   - the same note and the same generator give the same samples.
//
// pan, bell, glint, coin, strike, shape and mulberry32 are ported from the game
// repo's scripts/sounds/compose-checkin.mjs, and thump from compose-approved.mjs
// (Outposts, 2026-12-13): the partials, ratios, relative
// decays and levels are theirs. wood, pluck, paper and wave are new.
//
// Pure ES module: no dependencies, no DOM, no Node built-ins.

export const ATTACK = 0.003
export const TAIL = 0.01
const LN1000 = Math.log(1000)

// --- shared helpers ------------------------------------------------------------

/** A small seeded generator (mulberry32), so a render is repeatable. Returns [0, 1). */
export function mulberry32(seed) {
  let s = seed | 0
  return () => {
    s = (s + 0x6d2b79f5) | 0
    let t = Math.imul(s ^ (s >>> 15), 1 | s)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}
/** The repo's name for the same generator. */
export const seeded = mulberry32

/** A 3 ms rise, so nothing clicks, then a fall with time constant `decay` (repo `shape`). */
export const shape = (t, decay) => Math.min(1, t / ATTACK) * Math.exp(-t / decay)

/** 1 until `len`, then a 10 ms half-cosine down to exactly 0. */
export function endFade(t, len) {
  if (t <= len) return 1
  const x = (t - len) / TAIL
  return x >= 1 ? 0 : 0.5 + 0.5 * Math.cos(Math.PI * x)
}

/**
 * The samples a note may touch: from the first sample at or after `at` to the
 * last at or before at + len + 0.01. `t0` is the note time of the first one.
 */
export function span(length, at, len, sr) {
  const from = Math.max(0, Math.ceil(at * sr - 1e-6))
  const last = Math.min(length - 1, Math.floor((at + len + TAIL) * sr + 1e-6))
  const count = Math.max(0, last - from + 1)
  return { from, count, t0: Math.max(0, from / sr - at) }
}

/**
 * Adds one note to `out` (repo `strike`, with the kit's window rules): calls
 * `sample(t, j)` for each sample of the note's window, t in seconds from the
 * start of the note, and fades the end. `sample` supplies its own attack.
 */
export function strike(out, at, len, sr, sample) {
  const { from, count, t0 } = span(out.length, at, len, sr)
  for (let j = 0; j < count; j++) {
    const t = t0 + j / sr
    out[from + j] += sample(t, j) * endFade(t, len)
  }
}

// Scratch space reused between notes (a render is synchronous, one note at a time).
let BUF = new Float64Array(4096)
let PH = new Float64Array(4096)
function scratch(count) {
  if (BUF.length < count) {
    const size = Math.ceil(count * 1.25)
    BUF = new Float64Array(size)
    PH = new Float64Array(size)
  }
  BUF.fill(0, 0, count)
  return BUF
}

// Adds the finished note from the scratch buffer into `out`: the level, the
// 3 ms attack and the end fade (the same rules as `strike`, split into the
// attack, the body and the fade so the long middle is a plain add).
function finish(out, n, gain) {
  const { from, count, t0 } = span(out.length, n.at, n.len, n.sr)
  const { sr, len } = n
  const level = gain * n.lv
  const buf = BUF
  const bodyFrom = Math.min(count, Math.max(0, Math.ceil((ATTACK - t0) * sr)))
  const bodyTo = Math.min(count, Math.max(bodyFrom, Math.floor((len - t0) * sr) + 1))
  const edge = (j) => {
    const t = t0 + j / sr
    out[from + j] += buf[j] * level * (t < ATTACK ? t / ATTACK : 1) * endFade(t, len)
  }
  for (let j = 0; j < bodyFrom; j++) edge(j)
  for (let j = bodyFrom; j < bodyTo; j++) out[from + j] += buf[j] * level
  for (let j = bodyTo; j < count; j++) edge(j)
}

// A sine table with linear interpolation: phase in cycles, error under 1e-6.
const SIN_N = 4096
const SIN = new Float64Array(SIN_N + 1)
for (let i = 0; i <= SIN_N; i++) SIN[i] = Math.sin((2 * Math.PI * i) / SIN_N)

// The phase, in cycles, of the note's fundamental while its pitch moves: a
// glide from f to f1 (a smooth step in log frequency over the first 45% of the
// note) and an optional bend (the pitch `depth` sharp at the start, settling
// with time constant `time`: a steel pan's stick dent). Fills PH[0..moving)
// and returns `moving`, the first sample from which the pitch is steady at
// `fEnd` (at least 2, so the steady part has two samples to start from).
function phaseOf(count, t0, sr, f, f1, len, bendDepth = 0, bendTime = 1) {
  const ph = PH
  const lr = f1 ? Math.log(f1 / f) : 0
  const glide = lr ? 0.45 * len : 0
  const settle = bendDepth ? 8 * bendTime : 0
  const moving = Math.min(count, Math.max(2, Math.ceil((Math.max(glide, settle) - t0) * sr) + 2))
  let eb = bendDepth ? Math.exp(-t0 / bendTime) : 0
  const db = bendDepth ? Math.exp(-1 / (bendTime * sr)) : 0
  let p = f * t0
  for (let j = 0; j < moving; j++) {
    const t = t0 + j / sr
    let fi = f
    if (lr) {
      const x = t >= glide ? 1 : t / glide
      fi *= Math.exp(lr * x * x * (3 - 2 * x))
    }
    if (bendDepth) {
      fi *= 1 + bendDepth * eb
      eb *= db
    }
    ph[j] = p
    p += fi / sr
  }
  return moving
}

// Adds partials [ratio, amplitude, decay relative to `ring`] into the scratch
// buffer. While the pitch moves (PH, up to `moving`) each partial is read from
// the sine table; once it is steady at `fEnd` the partial continues as a
// two-pole recursive oscillator, y[n] = 2 r cos(w) y[n-1] - r^2 y[n-2], which
// is the same decaying sine at two multiplies a sample, picking up from the
// table's last two values so the join is seamless. A partial that would pass
// 0.45 x the sample rate is left out, so a high note shifted up never aliases.
function addPartials(count, t0, sr, moving, fEnd, parts, ring, fmax) {
  const buf = BUF
  const phase = PH
  const limit = 0.45 * sr
  for (let k = 0; k < parts.length; k++) {
    const [ratio, amp, rel] = parts[k]
    if (ratio * fmax >= limit) continue
    const tau = ring * rel
    const d = Math.exp(-1 / (tau * sr))
    let e = amp * Math.exp(-t0 / tau)
    let y1 = 0
    let y2 = 0
    const head = Math.min(moving, count)
    for (let j = 0; j < head; j++) {
      let p = ratio * phase[j]
      p -= Math.floor(p)
      const x = p * SIN_N
      const i = x | 0
      const a = SIN[i]
      const y = e * (a + (SIN[i + 1] - a) * (x - i))
      buf[j] += y
      e *= d
      y2 = y1
      y1 = y
    }
    const c1 = 2 * d * Math.cos((2 * Math.PI * ratio * fEnd) / sr)
    const c2 = d * d
    for (let j = head; j < count; j++) {
      const y = c1 * y1 - c2 * y2
      buf[j] += y
      y2 = y1
      y1 = y
    }
  }
}

// A struck note made of partials of one phase, plus an optional transient
// (`extra(buf, count, t0, ring)`, for stick noise and clicks).
function struck(out, n, parts, gain, { bend = 0, bendTime = 1, extra = null } = {}) {
  const { count, t0 } = span(out.length, n.at, n.len, n.sr)
  if (!count) return
  scratch(count)
  const ring = n.len / LN1000
  const moving = phaseOf(count, t0, n.sr, n.f, n.f1, n.len, bend, bendTime)
  addPartials(count, t0, n.sr, moving, n.f1 || n.f, parts, ring, Math.max(n.f, n.f1 || 0) * (1 + bend))
  if (extra) extra(BUF, count, t0, ring)
  finish(out, n, gain)
}

// White noise in [-1, 1) with a fall, added to the buffer: a stick or a click.
function addNoise(buf, count, t0, sr, rand, amp, decay) {
  let e = amp * Math.exp(-t0 / decay)
  const d = Math.exp(-1 / (decay * sr))
  const stop = Math.min(count, Math.ceil(decay * 12 * sr))
  for (let j = 0; j < stop; j++) {
    buf[j] += (rand() * 2 - 1) * e
    e *= d
  }
}

// A two-pole state-variable filter (Simper's trapezoidal SVF). It stays stable
// and quiet while its cutoff moves, which the pluck, paper and wave all need.
// Outputs: lp, bp (unity gain at the centre), hp.
function makeSvf() {
  return { ic1: 0, ic2: 0, a1: 0, a2: 0, a3: 0, k: 1, lp: 0, bp: 0, hp: 0 }
}
// The prewarped gain of a cutoff, held between 10 Hz and 0.45 x the sample rate.
function tanOf(fc, sr) {
  return Math.tan((Math.PI * Math.min(Math.max(fc, 10), 0.45 * sr)) / sr)
}
function svfSet(s, fc, q, sr) {
  const g = tanOf(fc, sr)
  s.k = 1 / q
  s.a1 = 1 / (1 + g * (g + s.k))
  s.a2 = g * s.a1
  s.a3 = g * s.a2
}
function svfTick(s, v0) {
  const v3 = v0 - s.ic2
  const v1 = s.a1 * s.ic1 + s.a2 * v3
  const v2 = s.ic2 + s.a2 * s.ic1 + s.a3 * v3
  s.ic1 = 2 * v1 - s.ic1
  s.ic2 = 2 * v2 - s.ic2
  s.lp = v2
  s.bp = s.k * v1
  s.hp = v0 - s.k * v1 - v2
}

// Rise (half a sine, squared) from 0 to 1 at `peakAt`, then fall (cosine
// squared) to 0 over `fallFor`: smooth at both ends and down 60 dB just
// before the end. The paper swishes and the waves use it, per BLOCK samples.
const BLOCK = 16
function riseFall(t, peakAt, fallFor) {
  if (t < peakAt) {
    const s = Math.sin((Math.PI / 2) * (t / peakAt))
    return s * s
  }
  const c = Math.cos((Math.PI / 2) * Math.min(1, (t - peakAt) / fallFor))
  return c * c
}

// Level of each voice at lv = 1, measured (A-weighted, loudest 100 ms) so the
// main voices sound about equally loud at the same length, and the two accents
// (glint, coin) sit about 6 dB under them, as in the proposal page's mix.
// A paper swish at len 0.16 is about as loud as a pan note at len 0.5; a sea
// swell at len 1.4 about as loud as a pan note at len 1.4.
export const GAIN = {
  pan: 0.42, bell: 0.47, glint: 0.21, coin: 0.2, thump: 0.42,
  wood: 0.54, pluck: 0.86, paper: 1.13, wave: 1.25,
}
// Mode trims inside paper and wave: a 60 ms tap and a small lap would
// otherwise sit well under their neighbours in a recipe.
const PAPER_TAP = 1.8
const WAVE_LAP = 1.25

// --- ported voices -------------------------------------------------------------

// A steel pan: the note, its octave and its twelfth, a second copy of the note
// a hair sharp (the slow shimmer a pan has), the pitch a touch high for the
// first hundredth of a second (the stick's dent), and the stick itself.
const PAN = [[1, 1, 1], [1.004, 0.28, 1], [2, 0.55, 0.6], [3, 0.22, 0.4], [4, 0.09, 0.28]]
export function pan(out, n) {
  struck(out, n, PAN, GAIN.pan, {
    bend: 0.012,
    bendTime: 0.012,
    // The repo's stick (0.22, 2.5 ms) started at full level; under the kit's
    // 3 ms attack it is a little longer and louder, for about the same energy.
    extra: (buf, count, t0) => addNoise(buf, count, t0, n.sr, n.rand, 0.3, 0.004),
  })
}

// A glockenspiel bar: a free bar's own partials.
const BELL = [[1, 1, 1], [2.756, 0.35, 0.5], [5.404, 0.15, 0.3]]
export function bell(out, n) {
  struck(out, n, BELL, GAIN.bell)
}

// One grain of glitter: a very high, very short sine.
const GLINT = [[1, 1, 1]]
export function glint(out, n) {
  struck(out, n, GLINT, GAIN.glint)
}

// A coin ping: a bright note with a little of its third and fifth harmonics.
// The repo's coin is two pings a fourth apart, 70 ms apart (Bb6 then Eb7);
// in a recipe that is two coin notes.
const COIN = [[1, 1, 1], [3, 0.12, 1], [5, 0.04, 1]]
export function coin(out, n) {
  struck(out, n, COIN, GAIN.coin)
}

// The stamp: a sine whose pitch falls from the note to a third of it as it
// decays (a kick drum's trick, which makes it land rather than ring), a second
// voice three times as high falling with it (the knock: a phone speaker plays
// almost nothing under 300 Hz, so this is the body it can play), and a burst
// of noise between about 400 and 2500 Hz for the slap of rubber on paper.
// `to`, if given, is where the fall ends instead of a third down.
// At len 0.41 s every constant is the repo's (decay 75 ms, knock 45 ms, fall
// 30 ms, slap 20 ms); a shorter len shortens them together, a longer one
// lengthens the two decays only.
const KNOCK = 1.4
const SLAP = 4
export function thump(out, n) {
  const { sr } = n
  const { count, t0 } = span(out.length, n.at, n.len, sr)
  if (!count) return
  scratch(count)
  // The high-pass below takes about 12 dB off the end of the fall, so the body
  // decays a little slower than len / ln 1000 to still reach -60 dB at len.
  const ring = n.len / Math.log(250)
  const fall = Math.min(0.03, 0.4 * ring)
  const slap = Math.min(0.02, 0.27 * ring)
  const top = n.f
  const bottom = n.f1 || n.f / 3
  // Closed-form phase of f(t) = bottom + (top - bottom) e^(-t / fall), for as
  // long as the fall still moves the pitch (12 time constants); steady after.
  const ph = PH
  const moving = Math.min(count, Math.max(2, Math.ceil((12 * fall - t0) * sr) + 2))
  let ef = Math.exp(-t0 / fall)
  const df = Math.exp(-1 / (fall * sr))
  for (let j = 0; j < moving; j++) {
    ph[j] = bottom * (t0 + j / sr) + (top - bottom) * fall * (1 - ef)
    ef *= df
  }
  addPartials(count, t0, sr, moving, bottom, [[1, 1, 1], [3, KNOCK, 0.6]], ring, Math.max(top, bottom))
  // The slap: white noise through a one-pole 400 Hz high-pass and 2500 Hz low-pass.
  const hp = Math.exp((-2 * Math.PI * 400) / sr)
  const lp = Math.exp((-2 * Math.PI * 2500) / sr)
  let low = 0
  let band = 0
  let e = SLAP * Math.exp(-t0 / slap)
  const d = Math.exp(-1 / (slap * sr))
  const stop = Math.min(count, Math.ceil(slap * 12 * sr))
  const buf = BUF
  for (let j = 0; j < stop; j++) {
    const white = n.rand() * 2 - 1
    low = low * hp + white * (1 - hp)
    band = band * lp + (white - low) * (1 - lp)
    buf[j] += band * e
    e *= d
  }
  // The kit's addition: a two-pole high-pass a little under an octave below the
  // note (216 Hz for F4). It trims the bottom of the fall, which a phone cannot
  // play anyway, so the thump keeps three quarters of its energy in the phone
  // band (60% without it) and spends less of the peak on sound nobody hears.
  const floor = makeSvf()
  svfSet(floor, 0.62 * Math.min(top, bottom * 3), 0.707, sr)
  for (let j = 0; j < count; j++) {
    svfTick(floor, buf[j])
    buf[j] = floor.hp
  }
  finish(out, n, GAIN.thump)
}

// --- new voices ----------------------------------------------------------------

// A wood block or marimba tick: the note and the partial two octaves up that a
// bar is tuned to (the repo's marimba `bar`), a faint ninth partial, and a short
// resonant click (noise through a band-pass near three times the note, held
// between 1.5 and 4.5 kHz) that makes it a knock on wood rather than a beep.
const WOOD = [[1, 1, 1], [4, 0.3, 0.35], [9.2, 0.07, 0.15]]
export function wood(out, n) {
  struck(out, n, WOOD, GAIN.wood, {
    extra: (buf, count, t0, ring) => {
      const f = makeSvf()
      svfSet(f, Math.min(4500, Math.max(1500, 3 * n.f)), 2.2, n.sr)
      const decay = Math.min(0.004, 0.5 * ring)
      let e = 0.9 * Math.exp(-t0 / decay)
      const d = Math.exp(-1 / (decay * n.sr))
      const stop = Math.min(count, Math.ceil(decay * 12 * n.sr))
      for (let j = 0; j < stop; j++) {
        svfTick(f, (n.rand() * 2 - 1) * e)
        buf[j] += f.bp
        e *= d
      }
    },
  })
}

// A plucked string, pizzicato: a band-limited sawtooth (PolyBLEP) and a pinch
// of noise for the finger, through a low-pass that starts at 8x the note and
// closes to 1.6x within a few tens of milliseconds, so the attack is bright and
// the ring is round. Two-stage fall: a quick drop, then the ring that reaches
// -60 dB at `len`. The filter follows the pitch, so a glide (`to`) stays the
// same colour all the way.
export function pluck(out, n) {
  const { sr } = n
  const { count, t0 } = span(out.length, n.at, n.len, sr)
  // A string pitched at 0.45 x the sample rate or above has nothing left to
  // play (the other voices drop such partials the same way).
  if (!count || Math.max(n.f, n.f1 || 0) >= 0.45 * sr) return
  const buf = scratch(count)
  const ringAmp = 0.4
  const ring = n.len / Math.log(ringAmp / 0.001)
  const snap = ring * 0.3
  const close = Math.min(0.05, Math.max(0.01, 0.15 * n.len))
  const lr = n.f1 ? Math.log(n.f1 / n.f) : 0
  const glide = 0.45 * n.len
  const kq = 1 // resonance: Q 1
  let z1 = 0
  let z2 = 0
  let a1 = 0
  let a2 = 0
  let a3 = 0
  let p = 0.5
  let eRing = ringAmp * Math.exp(-t0 / ring)
  let eSnap = (1 - ringAmp) * Math.exp(-t0 / snap)
  let eClose = Math.exp(-t0 / close)
  let eFinger = 0.5 * Math.exp(-t0 / 0.0015)
  const dRing = Math.exp(-1 / (ring * sr))
  const dSnap = Math.exp(-1 / (snap * sr))
  const dClose = Math.exp(-1 / (close * sr))
  const dFinger = Math.exp(-1 / (0.0015 * sr))
  const fingerStop = Math.ceil(0.02 * sr)
  let fi = n.f
  // After the glide and once the filter has closed (to 0.01% of its sweep), the
  // cutoff no longer moves, so its coefficients stop being recomputed.
  const settled = Math.ceil((Math.max(lr ? glide : 0, close * Math.log(1e4)) - t0) * sr)
  for (let j = 0; j < count; j++) {
    if (lr) {
      const t = t0 + j / sr
      const x = t >= glide ? 1 : t / glide
      fi = n.f * Math.exp(lr * x * x * (3 - 2 * x))
    }
    if ((j & 3) === 0 && j <= settled + 4) {
      const g = tanOf(fi * (1.6 + 6.4 * eClose), sr)
      a1 = 1 / (1 + g * (g + kq))
      a2 = g * a1
      a3 = g * a2
    }
    const dt = fi / sr
    p += dt
    if (p >= 1) p -= Math.floor(p)
    // PolyBLEP: round off the sawtooth's step so it does not alias.
    let blep = 0
    if (p < dt) {
      const x = p / dt
      blep = x + x - x * x - 1
    } else if (p > 1 - dt) {
      const x = (p - 1) / dt
      blep = x * x + x + x + 1
    }
    let v0 = 2 * p - 1 - blep
    if (j < fingerStop) {
      v0 += (n.rand() * 2 - 1) * eFinger
      eFinger *= dFinger
    }
    const v3 = v0 - z2
    const v1 = a1 * z1 + a2 * v3
    const v2 = z2 + a2 * z1 + a3 * v3
    z1 = 2 * v1 - z1
    z2 = 2 * v2 - z2
    buf[j] = v2 * (eRing + eSnap)
    eRing *= dRing
    eSnap *= dSnap
    eClose *= dClose
  }
  finish(out, n, GAIN.pluck)
}

// Paper. `up` and `down`: a page swish, seeded noise through a band-pass that
// sweeps up (650 Hz to 3.2 kHz) or down (3.2 kHz to 650 Hz), with a slight
// flutter and a sprinkle of grain (the fibres catching), rising and falling.
// `tap`: a short paper tap, a crisp band of noise over a soft low knock.
// A fixed 5.5 kHz low-pass keeps it inside what a phone speaker plays.
export function paper(out, n) {
  const { sr, len, rand } = n
  const { count, t0 } = span(out.length, n.at, len, sr)
  if (!count) return
  const buf = scratch(count)
  const scale = 1 + (n.detune || 0)
  // The fixed 5.5 kHz low-pass (Q 0.7), inline.
  const gT = tanOf(5500 * scale, sr)
  const kT = 1 / 0.7
  const tA1 = 1 / (1 + gT * (gT + kT))
  const tA2 = gT * tA1
  const tA3 = gT * tA2
  let t1 = 0
  let t2 = 0

  if (n.mode === 'tap') {
    const ring = len / LN1000
    const band = makeSvf()
    svfSet(band, 1800 * scale, 1.2, sr)
    // The knock: a 450 Hz sine as a recursive oscillator, decaying a little faster than the noise
    // (450, not lower, so a phone speaker still carries most of it).
    const knockDecay = Math.exp(-1 / (ring * 0.7 * sr))
    const w = (2 * Math.PI * 450 * scale) / sr
    const c1 = 2 * knockDecay * Math.cos(w)
    const c2 = knockDecay * knockDecay
    let y1 = 0.35 * Math.exp(-(t0 - 1 / sr) / (ring * 0.7)) * Math.sin(w * (t0 * sr - 1))
    let y2 = 0.35 * Math.exp(-(t0 - 2 / sr) / (ring * 0.7)) * Math.sin(w * (t0 * sr - 2))
    let e = Math.exp(-t0 / ring)
    const d = Math.exp(-1 / (ring * sr))
    for (let j = 0; j < count; j++) {
      svfTick(band, rand() * 2 - 1)
      const v3 = band.bp - t2
      const v1 = tA1 * t1 + tA2 * v3
      const v2 = t2 + tA2 * t1 + tA3 * v3
      t1 = 2 * v1 - t1
      t2 = 2 * v2 - t2
      const knock = c1 * y1 - c2 * y2
      y2 = y1
      y1 = knock
      buf[j] = v2 * e + knock
      e *= d
    }
    finish(out, n, GAIN.paper * PAPER_TAP)
    return
  }

  const up = n.mode === 'up'
  const from = up ? 650 * scale : 3200 * scale
  const lift = Math.log(up ? 3200 / 650 : 650 / 3200)
  const peakAt = (up ? 0.6 : 0.3) * len
  const fallFor = len - peakAt
  const sweep = 0.85 * len
  const kB = 1 / 1.1
  let b1 = 0
  let b2 = 0
  // Flutter: noise smoothed to about 45 Hz, RMS 0.3, drawn once a block and interpolated.
  const fPole = Math.exp((-2 * Math.PI * 45 * BLOCK) / sr)
  const fNorm = 0.3 * Math.sqrt((3 * (1 + fPole)) / (1 - fPole))
  let flutter = 0
  let grain = 0
  const grainPole = Math.exp(-1 / (0.0006 * sr))
  const grainChance = 260 / sr
  for (let j0 = 0; j0 < count; j0 += BLOCK) {
    const j1 = Math.min(count, j0 + BLOCK)
    const ta = t0 + j0 / sr
    const x = Math.min(1, ta / sweep)
    const g = tanOf(from * Math.exp(lift * x * x * (3 - 2 * x)), sr)
    const a1 = 1 / (1 + g * (g + kB))
    const a2 = g * a1
    const a3 = g * a2
    let env = riseFall(ta, peakAt, fallFor)
    const envStep = (riseFall(t0 + j1 / sr, peakAt, fallFor) - env) / (j1 - j0)
    const next = flutter * fPole + (rand() * 2 - 1) * (1 - fPole)
    let mod = Math.max(0.15, 1 + fNorm * flutter)
    const modStep = (Math.max(0.15, 1 + fNorm * next) - mod) / (j1 - j0)
    flutter = next
    for (let j = j0; j < j1; j++) {
      if (rand() < grainChance) grain += (rand() * 2 - 1) * 1.4
      grain *= grainPole
      const v0 = (rand() * 2 - 1) * mod + grain
      let v3 = v0 - b2
      let v1 = a1 * b1 + a2 * v3
      let v2 = b2 + a2 * b1 + a3 * v3
      b1 = 2 * v1 - b1
      b2 = 2 * v2 - b2
      v3 = kB * v1 - t2
      v1 = tA1 * t1 + tA2 * v3
      v2 = t2 + tA2 * t1 + tA3 * v3
      t1 = 2 * v1 - t1
      t2 = 2 * v2 - t2
      buf[j] = v2 * env
      env += envStep
      mod += modStep
    }
  }
  finish(out, n, GAIN.paper)
}

// A wave. `swell`: the sea rising and falling, seeded noise through a low-pass
// that opens as the swell grows (about 400 Hz to 1.9 kHz at the crest) and a
// high-pass at 260 Hz (a phone plays nothing lower), a slow undulation, and a
// thin hiss of foam at the crest. `lap`: a small lap of water, a quicker rise,
// the low-pass closing from 1.4 kHz to 420 Hz as it draws back, a faster
// slosh, and two or three small bubbles.
export function wave(out, n) {
  const { sr, len, rand } = n
  const { count, t0 } = span(out.length, n.at, len, sr)
  if (!count) return
  const buf = scratch(count)
  const scale = 1 + (n.detune || 0)
  const swell = n.mode === 'swell'
  // Fixed filters, inline: the 260 Hz high-pass (Q 0.7) and the foam band (2.6 kHz, Q 0.8).
  const gH = tanOf(260 * scale, sr)
  const kH = 1 / 0.7
  const hA1 = 1 / (1 + gH * (gH + kH))
  const hA2 = gH * hA1
  const hA3 = gH * hA2
  const gF = tanOf(2600 * scale, sr)
  const kF = 1 / 0.8
  const fA1 = 1 / (1 + gF * (gF + kF))
  const fA2 = gF * fA1
  const fA3 = gF * fA2
  const kL = 1 / 0.75
  let h1 = 0
  let h2 = 0
  let l1 = 0
  let l2 = 0
  let f1 = 0
  let f2 = 0
  const peakAt = (swell ? 0.45 : 0.18) * len
  const fallFor = len - peakAt
  // Undulation: noise smoothed to 3 Hz (swell) or 7 Hz (lap), drawn once a block and interpolated.
  const rate = swell ? 3 : 7
  const uPole = Math.exp((-2 * Math.PI * rate * BLOCK) / sr)
  const uNorm = (swell ? 0.17 : 0.23) * Math.sqrt((3 * (1 + uPole)) / (1 - uPole))
  let undulate = 0

  // The lap's bubbles: start times and pitches drawn once from the seed.
  const bubbles = []
  if (!swell) {
    const k = 2 + Math.floor(rand() * 2)
    for (let i = 0; i < k; i++) {
      bubbles.push({
        at: len * (0.12 + 0.45 * rand()),
        f: (650 + 750 * rand()) * scale,
        lv: 0.22 + 0.12 * rand(),
        decay: Math.min(0.011, len * 0.04),
      })
    }
  }

  for (let j0 = 0; j0 < count; j0 += BLOCK) {
    const j1 = Math.min(count, j0 + BLOCK)
    const ta = t0 + j0 / sr
    let env = riseFall(ta, peakAt, fallFor)
    const envStep = (riseFall(t0 + j1 / sr, peakAt, fallFor) - env) / (j1 - j0)
    const cutoff = swell
      ? 400 + 1500 * env * Math.sqrt(env)
      : 420 * Math.exp(Math.log(1400 / 420) * (1 - Math.min(1, ta / len)))
    const g = tanOf(cutoff * scale, sr)
    const lA1 = 1 / (1 + g * (g + kL))
    const lA2 = g * lA1
    const lA3 = g * lA2
    const next = undulate * uPole + (rand() * 2 - 1) * (1 - uPole)
    let mod = Math.max(0.2, 1 + uNorm * undulate)
    const modStep = (Math.max(0.2, 1 + uNorm * next) - mod) / (j1 - j0)
    undulate = next
    for (let j = j0; j < j1; j++) {
      const w = rand() * 2 - 1
      let v3 = w - h2
      let v1 = hA1 * h1 + hA2 * v3
      let v2 = h2 + hA2 * h1 + hA3 * v3
      h1 = 2 * v1 - h1
      h2 = 2 * v2 - h2
      v3 = w - kH * v1 - v2 - l2
      v1 = lA1 * l1 + lA2 * v3
      v2 = l2 + lA2 * l1 + lA3 * v3
      l1 = 2 * v1 - l1
      l2 = 2 * v2 - l2
      let v = v2 * env * mod
      if (swell) {
        v3 = rand() * 2 - 1 - f2
        v1 = fA1 * f1 + fA2 * v3
        v2 = f2 + fA2 * f1 + fA3 * v3
        f1 = 2 * v1 - f1
        f2 = 2 * v2 - f2
        v += 0.22 * kF * v1 * env * env * env
      }
      buf[j] = v
      env += envStep
      mod += modStep
    }
  }

  // A bubble: a sine rising a quarter as it nears the surface, with its own 3 ms attack.
  for (const b of bubbles) {
    const first = Math.max(0, Math.ceil((b.at - t0) * sr))
    const last = Math.min(count, Math.ceil((b.at + b.decay * 9 - t0) * sr))
    for (let j = first; j < last; j++) {
      const bt = t0 + j / sr - b.at
      if (bt <= 0) continue
      const phase = b.f * (bt + 0.25 * (bt - 0.012 * (1 - Math.exp(-bt / 0.012))))
      buf[j] += b.lv * Math.sin(2 * Math.PI * phase) * shape(bt, b.decay)
    }
  }
  finish(out, n, swell ? GAIN.wave : GAIN.wave * WAVE_LAP)
}

/** Every voice by instrument id. */
export const VOICES = { pan, bell, glint, coin, thump, wood, pluck, paper, wave }

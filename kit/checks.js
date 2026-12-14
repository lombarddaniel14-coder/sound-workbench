// Measurements and checks for a rendered sound.
//
//   measure(samples, sampleRate)          the numbers: length, peak, loudness, phone band, tail
//   normalize(samples, tier, sampleRate)  a new, levelled copy at the tier's loudness
//   check(recipe, samples, sampleRate)    the seven rules, each with a plain sentence
//
// All pure. Input is a Float32Array (any array of numbers works), mono, -1..1.
// Imports only the kit's own rule and moment tables; no DOM, no Node built-ins,
// and never the engine (render.js and friends): a recipe's notes are read here
// with a small parser of its own.
//
// dB values are dBFS with a plain RMS (a full-scale sine reads -3.01 dB RMS),
// the same as the game's `loudest300` (scripts/sounds/compose-approved.mjs).
// Silence reads FLOOR_DB (-120 dB), never -Infinity, so results stay valid JSON.

import { KEY, TIERS, BAND, PEAK_CEILING_DB } from './language.js'
import { MOMENTS } from './moments.js'

const FLOOR_DB = -120
const TAIL_LIMIT_DB = -50
const LOUD_WINDOW_S = 0.3
const TAIL_WINDOW_S = 0.01
// Float rounding headroom for the pass/fail edges.
const EPS_DB = 0.005
const EPS_S = 1e-6

const powerDb = (meanSquare) => (meanSquare > 1e-12 ? 10 * Math.log10(meanSquare) : FLOOR_DB)
const ampDb = (amp) => (amp > 1e-6 ? 20 * Math.log10(amp) : FLOOR_DB)

// ---------------------------------------------------------------------------
// The phone band: a straight energy share from the spectrum.
//
// One radix-2 FFT of the whole sound, zero-padded to the next power of two, no
// window. By Parseval the bins' power adds up to the sound's energy, so the
// share is the power of the bins from BAND.low to BAND.high over the power of
// every bin but DC. The real signal is packed into a half-size complex FFT and
// untangled, which halves the work: 2 s at 44.1 kHz takes a few milliseconds.

// Twiddle and bit-reversal tables per FFT size. A cache of constants, so the
// functions stay pure: the same input always gives the same output.
const PLANS = new Map()

function planFor(N) {
  let plan = PLANS.get(N)
  if (plan) return plan
  const M = N >> 1
  const bits = Math.log2(M)
  const rev = new Uint32Array(M)
  for (let i = 1; i < M; i++) rev[i] = (rev[i >> 1] >> 1) | ((i & 1) << (bits - 1))
  const cosM = new Float64Array(M >> 1 || 1)
  const sinM = new Float64Array(M >> 1 || 1)
  for (let j = 0; j < M >> 1; j++) {
    cosM[j] = Math.cos((2 * Math.PI * j) / M)
    sinM[j] = Math.sin((2 * Math.PI * j) / M)
  }
  const cosN = new Float64Array(M + 1)
  const sinN = new Float64Array(M + 1)
  for (let k = 0; k <= M; k++) {
    cosN[k] = Math.cos((2 * Math.PI * k) / N)
    sinN[k] = Math.sin((2 * Math.PI * k) / N)
  }
  plan = { M, rev, cosM, sinM, cosN, sinN }
  PLANS.set(N, plan)
  return plan
}

/**
 * Power of the sound below `low`, inside [low, high] and above `high`, as
 * shares of all its power except DC. -> { below, inBand, above } (all 0 for
 * silence).
 */
function spectrumShares(samples, sampleRate, low, high) {
  const n = samples.length
  let N = 4
  while (N < n) N <<= 1
  const { M, rev, cosM, sinM, cosN, sinN } = planFor(N)

  // z[m] = x[2m] + i x[2m+1], loaded in bit-reversed order.
  const re = new Float64Array(M)
  const im = new Float64Array(M)
  for (let m = 0; m < M; m++) {
    const a = 2 * m
    if (a >= n) break
    re[rev[m]] = samples[a]
    im[rev[m]] = a + 1 < n ? samples[a + 1] : 0
  }

  // In-place iterative radix-2 FFT of size M (forward, e^-i).
  for (let size = 2; size <= M; size <<= 1) {
    const half = size >> 1
    const step = M / size
    for (let start = 0; start < M; start += size) {
      for (let j = 0, t = 0; j < half; j++, t += step) {
        const wr = cosM[t]
        const wi = -sinM[t]
        const a = start + j
        const b = a + half
        const xr = re[b] * wr - im[b] * wi
        const xi = re[b] * wi + im[b] * wr
        re[b] = re[a] - xr
        im[b] = im[a] - xi
        re[a] += xr
        im[a] += xi
      }
    }
  }

  // Untangle into the real signal's bins X[1..M] and sort their power by frequency.
  const binHz = sampleRate / N
  let below = 0, inBand = 0, above = 0
  for (let k = 1; k <= M; k++) {
    const ka = k % M
    const kb = (M - k) % M
    const ar = re[ka], ai = im[ka], br = re[kb], bi = im[kb]
    const er = (ar + br) / 2, ei = (ai - bi) / 2 // even samples' spectrum
    const or = (ai + bi) / 2, oi = (br - ar) / 2 // odd samples' spectrum
    const c = cosN[k], s = sinN[k]
    const xr = er + c * or + s * oi
    const xi = ei + c * oi - s * or
    const power = (xr * xr + xi * xi) * (k === M ? 1 : 2)
    const hz = k * binHz
    if (hz < low) below += power
    else if (hz > high) above += power
    else inBand += power
  }
  const total = below + inBand + above
  if (!(total > 1e-20)) return { below: 0, inBand: 0, above: 0 }
  return { below: below / total, inBand: inBand / total, above: above / total }
}

// ---------------------------------------------------------------------------
// Levels

/** Peak amplitude and the loudest-window mean square. */
function levels(samples, sampleRate) {
  const n = samples.length
  const prefix = new Float64Array(n + 1)
  let peak = 0
  for (let i = 0; i < n; i++) {
    const v = samples[i]
    const a = v < 0 ? -v : v
    if (a > peak) peak = a
    prefix[i + 1] = prefix[i] + v * v
  }
  // The loudest 300 ms, slid one sample at a time; a shorter sound is one window.
  const win = Math.min(n, Math.max(1, Math.round(LOUD_WINDOW_S * sampleRate)))
  let best = 0
  for (let i = 0; i + win <= n; i++) {
    const e = prefix[i + win] - prefix[i]
    if (e > best) best = e
  }
  return { peak, loudMs: n ? best / win : 0 }
}

/** Everything measure() reports, plus the band's below/above shares for check(). */
function analyze(samples, sampleRate) {
  const n = samples.length
  const { peak, loudMs } = levels(samples, sampleRate)
  const tailN = Math.min(n, Math.max(1, Math.round(TAIL_WINDOW_S * sampleRate)))
  let tail = 0
  for (let i = n - tailN; i < n; i++) tail += samples[i] * samples[i]
  const shares = n ? spectrumShares(samples, sampleRate, BAND.low, BAND.high) : { below: 0, inBand: 0, above: 0 }
  return {
    lengthMs: (n / sampleRate) * 1000,
    peakDb: ampDb(peak),
    loud300Db: powerDb(loudMs),
    bandShare: shares.inBand,
    tailDb: n ? powerDb(tail / tailN) : FLOOR_DB,
    below: shares.below,
    above: shares.above,
  }
}

/**
 * The numbers for a rendered sound.
 * -> { lengthMs, peakDb, loud300Db, bandShare, tailDb }
 *   lengthMs   samples.length in ms
 *   peakDb     the largest sample, dBFS
 *   loud300Db  RMS dBFS of the loudest 300 ms (whole length if shorter)
 *   bandShare  share of energy (DC aside) from BAND.low to BAND.high, 0..1, by FFT
 *   tailDb     RMS dBFS of the last 10 ms
 */
export function measure(samples, sampleRate = 44100) {
  const { lengthMs, peakDb, loud300Db, bandShare, tailDb } = analyze(samples, sampleRate)
  return { lengthMs, peakDb, loud300Db, bandShare, tailDb }
}

// ---------------------------------------------------------------------------
// Normalize

// Just under the ceiling, so Float32 rounding can never land a hair above it.
const CEILING = 10 ** (PEAK_CEILING_DB / 20) * (1 - 1e-6)
// The soft knee starts 6 dB under the ceiling: below it the sound is only
// scaled; above it, tanh bends the peaks towards the ceiling, never past it
// (the repo's composer levels the proof-approved sound the same way).
const KNEE = CEILING * 10 ** (-6 / 20)
const KNEE_ROOM = CEILING - KNEE
const KNEE_TRIES = 4
const KNEE_AIM_DB = 0.02 // stop re-scaling once this close
const KNEE_ACCEPT_DB = 0.3 // otherwise fall back to a plain pull-down

function scaled(samples, gain) {
  const out = new Float32Array(samples.length)
  for (let i = 0; i < out.length; i++) out[i] = samples[i] * gain
  return out
}

function kneed(samples, gain) {
  const out = new Float32Array(samples.length)
  for (let i = 0; i < out.length; i++) {
    const y = samples[i] * gain
    const a = y < 0 ? -y : y
    out[i] = a <= KNEE ? y : Math.sign(y) * (KNEE + KNEE_ROOM * Math.tanh((a - KNEE) / KNEE_ROOM))
  }
  return out
}

/**
 * A new Float32Array whose loudest 300 ms sits at TIERS[tier].db, peaking at
 * or under PEAK_CEILING_DB. The input is never changed.
 *
 * - Peak already fits once scaled: plain scaling, nothing else.
 * - Peak would pass the ceiling: a soft knee (linear to 6 dB under the
 *   ceiling, tanh above it, never reaching the ceiling), then re-measured and
 *   re-scaled, up to 4 times, until the level is on target.
 * - Still more than 0.3 dB off after that (a sound that is almost all spike):
 *   a plain pull-down to the ceiling, and the level check says so.
 *
 * Silence comes back as a silent copy. `sampleRate` (default 44100) sets the
 * 300 ms window.
 */
export function normalize(samples, tier, sampleRate = 44100) {
  const t = TIERS[tier]
  if (!t) throw new Error(`normalize: unknown tier "${tier}"`)
  const { peak, loudMs } = levels(samples, sampleRate)
  if (!(peak > 0) || !(loudMs > 1e-12)) return Float32Array.from(samples)
  let gain = Math.sqrt(10 ** (t.db / 10) / loudMs)
  if (peak * gain <= CEILING) return scaled(samples, gain)

  // Re-scale in dB. Under the knee the level moves less than the gain does, so
  // after the first step the slope is read off the last two tries (a secant).
  let gainDb = 20 * Math.log10(gain)
  let prev = null
  for (let i = 0; i < KNEE_TRIES; i++) {
    const out = kneed(samples, 10 ** (gainDb / 20))
    const loudDb = powerDb(levels(out, sampleRate).loudMs)
    const off = t.db - loudDb
    if (Math.abs(off) <= KNEE_AIM_DB) return out
    if (i === KNEE_TRIES - 1) {
      if (Math.abs(off) <= KNEE_ACCEPT_DB) return out
      break
    }
    let slope = 1
    if (prev && gainDb !== prev.gainDb) slope = (loudDb - prev.loudDb) / (gainDb - prev.gainDb)
    slope = Math.min(1, Math.max(0.1, slope))
    prev = { gainDb, loudDb }
    gainDb += Math.max(-20, Math.min(20, off / slope))
  }
  return scaled(samples, CEILING / peak)
}

// ---------------------------------------------------------------------------
// Notes (a private parser, so the checks never need the engine)

const UNPITCHED = new Set(['paper', 'wave'])
const NOTE_RE = /^([A-G])(b?)(-?\d+)$/
const LETTER = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 }

/** 'Eb5' -> { pc: 3, midi: 75 }; anything else -> null. */
function parseNote(name) {
  const m = NOTE_RE.exec(String(name))
  if (!m) return null
  const semis = LETTER[m[1]] - (m[2] ? 1 : 0)
  return { pc: (semis + 12) % 12, midi: (Number(m[3]) + 1) * 12 + semis }
}

const KEY_PCS = new Set(KEY.pitchClasses.map((p) => parseNote(`${p}4`).pc))
const KEY_SPOKEN = (() => {
  const names = KEY.pitchClasses.map((p) => p.replace('b', '♭'))
  return `${names.slice(0, -1).join(', ')} or ${names[names.length - 1]}`
})()

const isPitched = (note) => note && !UNPITCHED.has(note.v)

// ---------------------------------------------------------------------------
// Words

const MINUS = '−'
const signed = (x, digits) => {
  const s = Math.abs(x).toFixed(digits)
  return (x < 0 && Number(s) !== 0 ? MINUS : '') + s
}
/** A measured dB value: one decimal, two when it sits right at the limit. */
const dbText = (x, limit) =>
  x <= FLOOR_DB ? 'silent' : `${signed(x, limit != null && Math.abs(x - limit) < 0.1 ? 2 : 1)} dB`
/** A limit in dB: whole numbers stay whole. */
const limitText = (x) => `${signed(x, Number.isInteger(x) ? 0 : 1)} dB`
const hzText = (hz) => (hz >= 1000 ? `${+(hz / 1000).toFixed(1)} kHz` : `${hz} Hz`)
const pctText = (share, limit) => {
  const p = share * 100
  return `${Math.abs(p - limit * 100) < 1 ? p.toFixed(1) : Math.round(p)}%`
}
/** Two lengths in the same unit: ms under a second, seconds above. */
const lenPair = (ms, limitMs) => {
  if (Math.max(ms, limitMs) < 1000) return [`${Math.round(ms)} ms`, `${Math.round(limitMs)} ms`]
  const s = (x) => `${+(x / 1000).toFixed(2)} s`
  return [s(ms), s(limitMs)]
}
const semis = (n) => `${n} semitone${n === 1 ? '' : 's'}`
const round = (x, digits) => {
  const f = 10 ** digits
  return Math.round(x * f) / f
}

// ---------------------------------------------------------------------------
// The checks

function lengthCheck(moment, notes, measured) {
  const tier = TIERS[moment.tier]
  const maxLen = moment.maxLen ?? tier.maxLen
  // The recipe's own audible length (each note's `len` is where it reaches
  // -60 dB); with no notes, the render's length.
  const seconds = notes.length
    ? Math.max(0, ...notes.map((n) => (Number(n.at) || 0) + (Number(n.len) || 0)))
    : measured.lengthMs / 1000
  const pass = seconds <= maxLen + EPS_S
  const subject = moment.maxLen == null
    ? `a ${tier.name.toLowerCase()}`
    : moment.family === 'touch' ? 'a touch sound' : 'this moment'
  const [v, l] = lenPair(seconds * 1000, maxLen * 1000)
  return {
    id: 'length', label: 'Length', pass,
    value: round(seconds * 1000, 1), limit: round(maxLen * 1000, 1),
    why: pass ? `Short enough for ${subject}: ${v}, limit ${l}.`
      : `Longer than ${subject} should be: ${v}, limit ${l}.`,
  }
}

function peakCheck(measured) {
  const v = measured.peakDb
  const pass = v <= PEAK_CEILING_DB + EPS_DB
  return {
    id: 'peak', label: 'Peak', pass, value: round(v, 2), limit: PEAK_CEILING_DB,
    why: pass ? `Peaks stay under the ceiling: ${dbText(v, PEAK_CEILING_DB)}, limit ${limitText(PEAK_CEILING_DB)}.`
      : `Peaks too high: ${dbText(v, PEAK_CEILING_DB)}, above the ${limitText(PEAK_CEILING_DB)} ceiling, so it can crackle on a phone.`,
  }
}

function levelCheck(moment, measured) {
  const tier = TIERS[moment.tier]
  const v = measured.loud300Db
  const off = v - tier.db
  const pass = Math.abs(off) <= 1 + EPS_DB
  const who = `a ${tier.name.toLowerCase()}`
  const target = `target ${limitText(tier.db)} (±1 dB)`
  let why
  if (pass) why = `At the right level for ${who}: ${dbText(v)}, ${target}.`
  else if (off < 0) {
    const capped = measured.peakDb >= PEAK_CEILING_DB - 0.05
    why = `Quieter than ${who} should be: ${dbText(v)}, ${target}` +
      (capped ? '; its peaks reach the ceiling first, so it needs to be less spiky to get louder.' : '.')
  } else why = `Louder than ${who} should be: ${dbText(v)}, ${target}.`
  return { id: 'level', label: 'Level', pass, value: round(v, 2), limit: tier.db, why }
}

function bandCheck(measured) {
  const v = measured.bandShare
  const pass = v >= BAND.minShare
  const band = `${hzText(BAND.low)} to ${hzText(BAND.high)}`
  let why
  if (pass) {
    why = `${pctText(v, BAND.minShare)} of its energy is where a phone speaker plays (${band}), above the ${Math.round(BAND.minShare * 100)}% it needs.`
  } else {
    const { below, above } = measured
    const rest = below + above > 0
      ? below >= above
        ? `; most of the rest is under ${hzText(BAND.low)}, too low for a phone to play.`
        : `; most of the rest is over ${hzText(BAND.high)}, too high to count.`
      : '; it is silent.'
    why = `Only ${pctText(v, BAND.minShare)} of its energy is where a phone speaker plays (${band}), and it needs ${Math.round(BAND.minShare * 100)}%${rest}`
  }
  return { id: 'band', label: 'Phone speaker', pass, value: round(v, 3), limit: BAND.minShare, why }
}

function keyCheck(notes) {
  const bad = []
  let pitched = 0
  for (const note of notes) {
    if (!isPitched(note)) continue
    pitched++
    for (const [field, name] of [['n', note.n], ['to', note.to]]) {
      if (field === 'to' && name == null) continue
      const p = parseNote(name)
      if (!p) bad.push(`"${name}" (not a note name)`)
      else if (!KEY_PCS.has(p.pc)) bad.push(field === 'to' ? `${name} (glide)` : String(name))
    }
  }
  const pass = bad.length === 0
  let why
  if (!pitched) why = 'No pitched notes, so nothing can be out of key.'
  else if (pass) why = `Every note is in ${KEY.name}.`
  else why = `${bad.length === 1 ? 'One note is' : `${bad.length} notes are`} outside ${KEY.name}: ${bad.join(', ')}; use ${KEY_SPOKEN}.`
  return { id: 'key', label: 'In key', pass, value: bad.length, limit: 0, why }
}

function tailCheck(measured) {
  const v = measured.tailDb
  const pass = v <= TAIL_LIMIT_DB + EPS_DB
  return {
    id: 'tail', label: 'Clean ending', pass, value: round(v, 2), limit: TAIL_LIMIT_DB,
    why: pass
      ? v <= FLOOR_DB ? 'Fades out cleanly: the last 10 ms are silent.'
        : `Fades out cleanly: the last 10 ms are at ${dbText(v)}, under the ${limitText(TAIL_LIMIT_DB)} limit.`
      : `Still sounding when it ends: the last 10 ms are at ${dbText(v, TAIL_LIMIT_DB)}, limit ${limitText(TAIL_LIMIT_DB)}, so it can click; let the last note fade out.`,
  }
}

function shapeCheck(moment, notes) {
  // Pitched notes grouped by when they start: notes starting within ONSET_GROUP_S
  // of each other are one chord, and a chord's pitch is its top note (a note's
  // final pitch is its glide target when it has one). The first chord's top
  // against the last chord's top, so the order rows are listed in never decides
  // it. value = semitones from first to last; for 'up' it must be >= limit (0),
  // for 'down' <= limit (0); neutral has no limit.
  const ONSET_GROUP_S = 0.015
  const pitched = notes
    .map((note) => {
      const p = isPitched(note) ? parseNote(note.n) : null
      return p ? { at: Number(note.at) || 0, start: p.midi, end: parseNote(note.to)?.midi ?? p.midi } : null
    })
    .filter(Boolean)
    .sort((a, b) => a.at - b.at)
  const mood = moment.mood
  const limit = mood === 'neutral' ? null : 0
  const base = { id: 'shape', label: 'Rise or fall', limit }
  if (!pitched.length) {
    return { ...base, pass: true, value: null, why: 'No pitched notes, so there is no rise or fall to check.' }
  }
  const firstAt = pitched[0].at
  const lastAt = pitched[pitched.length - 1].at
  const first = Math.max(...pitched.filter((x) => x.at - firstAt <= ONSET_GROUP_S).map((x) => x.start))
  const end = Math.max(...pitched.filter((x) => lastAt - x.at <= ONSET_GROUP_S).map((x) => x.end))
  const diff = end - first
  const moved = diff === 0 ? 'it ends on the note it starts on'
    : diff > 0 ? `it ends ${semis(diff)} above where it starts`
      : `it ends ${semis(-diff)} below where it starts`
  if (mood === 'up') {
    const pass = diff >= 0
    return { ...base, pass, value: diff,
      why: pass ? `Rises or holds, as good news should: ${moved}.`
        : `Falls when it should rise: ${moved}, and good news must not fall.` }
  }
  if (mood === 'down') {
    const pass = diff <= 0
    return { ...base, pass, value: diff,
      why: pass ? `Falls or holds, as a miss or refusal should: ${moved}.`
        : `Rises when it should fall: ${moved}, and a miss or refusal must not rise.` }
  }
  return { ...base, pass: true, value: diff, why: `A neutral moment, so it may rise or fall: ${moved}.` }
}

/**
 * The seven rules for one recipe, checked against its NORMALIZED render.
 * The recipe's moment (from MOMENTS) gives the tier, length limit and mood.
 * -> [{ id, label, pass, value, limit, why }] in the order
 *    length, peak, level, band, key, tail, shape.
 * Throws if the recipe names no known moment.
 */
export function check(recipe, samples, sampleRate = 44100) {
  const moment = MOMENTS.find((m) => m.id === recipe?.moment)
  if (!moment) throw new Error(`check: unknown moment "${recipe?.moment}"`)
  const notes = Array.isArray(recipe.notes) ? recipe.notes.filter((n) => n && typeof n === 'object') : []
  const measured = analyze(samples, sampleRate)
  return [
    lengthCheck(moment, notes, measured),
    peakCheck(measured),
    levelCheck(moment, measured),
    bandCheck(measured),
    keyCheck(notes),
    tailCheck(measured),
    shapeCheck(moment, notes),
  ]
}

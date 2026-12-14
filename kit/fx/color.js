// Colour effects: tremolo, distortion, bitcrush and a compressor.
// Owner: agent fx-tone. See CONTRACT-2.md, "kit/fx".
//
// Pure: never mutates its input, no DOM, no Node built-ins, deterministic.
// Same length in as out (region mode 'replace').

import { design, runBiquads, BUTTERWORTH_Q } from './tone.js'

const empty = () => new Float32Array(0)

function peakOf(x) {
  let p = 0
  for (let i = 0; i < x.length; i++) {
    const a = Math.abs(x[i])
    if (a > p) p = a
  }
  return p
}

function rmsOf(x) {
  let s = 0
  for (let i = 0; i < x.length; i++) s += x[i] * x[i]
  return x.length ? Math.sqrt(s / x.length) : 0
}

// --- tremolo -----------------------------------------------------------------

// Ramp time of the choppy shape's on/off edges, so it never clicks.
const TREMOLO_EDGE_S = 0.004

function tremolo(seg, sr, p) {
  const n = seg.length
  if (!n) return empty()
  const w = (2 * Math.PI * p.rate) / sr
  const depth = p.depth
  const square = p.shape === 'square'
  // A sine pushed through a clamp: the edges take about TREMOLO_EDGE_S.
  const k = Math.max(1, 1 / (Math.PI * p.rate * TREMOLO_EDGE_S))
  const out = new Float32Array(n)
  for (let i = 0; i < n; i++) {
    const c = -Math.cos(w * i) // starts at -1: the sound starts at full level
    const lfo = square ? 0.5 + 0.5 * Math.max(-1, Math.min(1, k * c)) : 0.5 + 0.5 * c
    out[i] = seg[i] * (1 - depth * lfo)
  }
  return out
}

// --- distortion --------------------------------------------------------------

function distort(seg, sr, p) {
  const n = seg.length
  if (!n) return empty()
  const peak = peakOf(seg)
  if (peak < 1e-9) return Float32Array.from(seg)
  // Drive is measured from the sound's own peak, so a quiet sound distorts as
  // much as a loud one; 0 dB is a gentle warmth, 40 dB is near square.
  const drive = 0.5 * Math.pow(10, p.drive / 20)
  const g = drive / peak
  const shaped = new Float32Array(n)
  for (let i = 0; i < n; i++) shaped[i] = Math.tanh(g * seg[i])
  const toned = runBiquads(shaped, [design('lowpass', p.tone, sr, BUTTERWORTH_Q)])
  // Back to the input's loudness (RMS) before the blend, so Amount mixes like with like.
  const rIn = rmsOf(seg)
  const rWet = rmsOf(toned)
  const back = rWet > 1e-12 ? rIn / rWet : 0
  const mix = p.mix
  const out = new Float32Array(n)
  for (let i = 0; i < n; i++) out[i] = (1 - mix) * seg[i] + mix * toned[i] * back
  // Denser, not louder: the blend is matched to the input's RMS, and its peak is
  // never let above the input's peak.
  const rOut = rmsOf(out)
  let s = rOut > 1e-12 ? rIn / rOut : 1
  const op = peakOf(out)
  if (op * s > peak) s = peak / op
  for (let i = 0; i < n; i++) out[i] *= s
  return out
}

// --- bitcrush ----------------------------------------------------------------

function bitcrush(seg, sr, p) {
  const n = seg.length
  if (!n) return empty()
  const peak = peakOf(seg)
  if (peak < 1e-9) return Float32Array.from(seg)
  const bits = Math.max(1, Math.min(16, Math.round(p.bits)))
  const hold = Math.max(1, Math.round(p.down))
  // Mid-tread steps measured from the sound's own peak: silence stays silent and
  // the crushed sound never peaks above the original.
  const levels = Math.pow(2, bits - 1)
  const mix = p.mix
  const out = new Float32Array(n)
  let q = 0
  for (let i = 0; i < n; i++) {
    if (i % hold === 0) q = (Math.round((seg[i] / peak) * levels) / levels) * peak
    out[i] = (1 - mix) * seg[i] + mix * q
  }
  return out
}

// --- compressor --------------------------------------------------------------

export const COMPRESS_KNEE_DB = 6

// Feed-forward, log-domain compressor with a smooth decoupled peak detector
// (Giannoulis, Massberg and Reiss, "Digital Dynamic Range Compressor Design",
// JAES 2012). Levels are sample peaks in dBFS.
function compress(seg, sr, p) {
  const n = seg.length
  if (!n) return empty()
  const T = p.threshold
  const R = Math.max(1, p.ratio)
  const W = COMPRESS_KNEE_DB
  const aA = Math.exp(-1 / ((p.attack / 1000) * sr))
  const aR = Math.exp(-1 / ((p.release / 1000) * sr))
  const slope = 1 / R - 1
  const out = new Float32Array(n)
  let y1 = 0
  let yL = 0
  for (let i = 0; i < n; i++) {
    const a = Math.abs(seg[i])
    const xG = a > 1e-9 ? 20 * Math.log10(a) : -180
    const over = xG - T
    let reduce // gain reduction in dB, >= 0
    if (2 * over < -W) reduce = 0
    else if (2 * over > W) reduce = -over * slope
    else {
      const t = over + W / 2
      reduce = (-slope * t * t) / (2 * W)
    }
    y1 = Math.max(reduce, aR * y1 + (1 - aR) * reduce)
    yL = aA * yL + (1 - aA) * y1
    out[i] = seg[i] * Math.pow(10, (p.makeup - yL) / 20)
  }
  return out
}

const amount = (def) => ({ name: 'Amount', min: 0, max: 1, step: 0.01, default: def, unit: '%' })

export const OPS = {
  tremolo: {
    name: 'Tremolo',
    group: 'Colour',
    what: 'Pulses the volume up and down, smooth like a wobble or choppy like a stutter.',
    region: 'replace',
    params: {
      rate: { name: 'Speed', min: 0.5, max: 20, step: 0.1, default: 6, unit: 'Hz' },
      depth: { name: 'Depth', min: 0, max: 1, step: 0.01, default: 0.6, unit: '%' },
      shape: { name: 'Shape', kind: 'choice', options: [['sine', 'Smooth'], ['square', 'Choppy']], default: 'sine' },
    },
    apply: tremolo,
  },
  distort: {
    name: 'Distortion',
    group: 'Colour',
    what: 'Overdrives the sound for grit and crunch, from warm to fuzzy, without making it louder.',
    region: 'replace',
    params: {
      drive: { name: 'Drive', min: 0, max: 40, step: 0.5, default: 18, unit: 'dB' },
      tone: { name: 'Tone', min: 500, max: 20000, step: 1, default: 6000, unit: 'Hz' },
      mix: amount(1),
    },
    apply: distort,
  },
  bitcrush: {
    name: 'Bitcrush',
    group: 'Colour',
    what: 'Makes it sound like an old game console: fewer bits and a lower sample rate.',
    region: 'replace',
    params: {
      bits: { name: 'Bits', min: 1, max: 16, step: 1, default: 6 },
      down: { name: 'Downsample', min: 1, max: 32, step: 1, default: 4 },
      mix: amount(1),
    },
    apply: bitcrush,
  },
  compress: {
    name: 'Compressor',
    group: 'Colour',
    what: 'Evens out the volume: turns the loud parts down so the whole sound sits tighter and punchier.',
    region: 'replace',
    params: {
      threshold: { name: 'Threshold', min: -60, max: 0, step: 0.5, default: -18, unit: 'dB' },
      ratio: { name: 'Ratio', min: 1, max: 20, step: 0.1, default: 4 },
      attack: { name: 'Attack', min: 0.1, max: 100, step: 0.1, default: 5, unit: 'ms' },
      release: { name: 'Release', min: 10, max: 1000, step: 1, default: 120, unit: 'ms' },
      makeup: { name: 'Make-up gain', min: 0, max: 24, step: 0.5, default: 6, unit: 'dB' },
    },
    apply: compress,
  },
}

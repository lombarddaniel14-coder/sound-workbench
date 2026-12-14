// Tone effects: low-pass, high-pass, band-pass and a three-band EQ.
// Owner: agent fx-tone. See CONTRACT-2.md, "kit/fx".
//
// Pure: never mutates its input, no DOM, no Node built-ins, deterministic.
// Every filter is an RBJ "Audio EQ Cookbook" biquad (Robert Bristow-Johnson),
// run in Float64 as a transposed direct form II. `design` and `runBiquads` are
// exported because space.js and color.js reuse them (index.js only reads OPS).

export const BUTTERWORTH_Q = Math.SQRT1_2
// The two section Qs of a 4th-order Butterworth: the "Steep" option cascades them,
// so the cut-off stays at -3 dB while the slope doubles to 24 dB per octave.
const STEEP_Q = [0.5411961001461969, 1.3065629648763766]

// The three-band EQ. Each shelf is two cascaded half-gain RBJ shelves (a steeper,
// 4th-order shelf), centred at 250 Hz and 4 kHz, so 100 Hz and 10 kHz get the gain
// that was asked for and the middle stays put.
export const EQ_LOW_HZ = 250
export const EQ_MID_HZ = 1000
export const EQ_MID_Q = 0.8
export const EQ_HIGH_HZ = 4000

const empty = () => new Float32Array(0)

/**
 * One biquad section, normalised by a0: [b0, b1, b2, a1, a2].
 * kind: 'lowpass' | 'highpass' | 'bandpass' (0 dB at the centre) | 'peak' | 'lowshelf' | 'highshelf'.
 * Shelves read `q` as the shelf Q (BUTTERWORTH_Q is the cookbook's slope S = 1).
 */
export function design(kind, f0, sr, q = BUTTERWORTH_Q, gainDb = 0) {
  const f = Math.min(Math.max(Number(f0) || 1000, 1), sr * 0.49)
  const Q = Math.max(1e-3, Number(q) || BUTTERWORTH_Q)
  const w = (2 * Math.PI * f) / sr
  const cw = Math.cos(w)
  const alpha = Math.sin(w) / (2 * Q)
  const A = Math.pow(10, (Number(gainDb) || 0) / 40)
  let b0, b1, b2, a0, a1, a2
  switch (kind) {
    case 'lowpass':
      b0 = (1 - cw) / 2; b1 = 1 - cw; b2 = b0
      a0 = 1 + alpha; a1 = -2 * cw; a2 = 1 - alpha
      break
    case 'highpass':
      b0 = (1 + cw) / 2; b1 = -(1 + cw); b2 = b0
      a0 = 1 + alpha; a1 = -2 * cw; a2 = 1 - alpha
      break
    case 'bandpass':
      b0 = alpha; b1 = 0; b2 = -alpha
      a0 = 1 + alpha; a1 = -2 * cw; a2 = 1 - alpha
      break
    case 'peak':
      b0 = 1 + alpha * A; b1 = -2 * cw; b2 = 1 - alpha * A
      a0 = 1 + alpha / A; a1 = -2 * cw; a2 = 1 - alpha / A
      break
    case 'lowshelf': {
      const sa = 2 * Math.sqrt(A) * alpha
      b0 = A * ((A + 1) - (A - 1) * cw + sa)
      b1 = 2 * A * ((A - 1) - (A + 1) * cw)
      b2 = A * ((A + 1) - (A - 1) * cw - sa)
      a0 = (A + 1) + (A - 1) * cw + sa
      a1 = -2 * ((A - 1) + (A + 1) * cw)
      a2 = (A + 1) + (A - 1) * cw - sa
      break
    }
    case 'highshelf': {
      const sa = 2 * Math.sqrt(A) * alpha
      b0 = A * ((A + 1) + (A - 1) * cw + sa)
      b1 = -2 * A * ((A - 1) + (A + 1) * cw)
      b2 = A * ((A + 1) + (A - 1) * cw - sa)
      a0 = (A + 1) - (A - 1) * cw + sa
      a1 = 2 * ((A - 1) - (A + 1) * cw)
      a2 = (A + 1) - (A - 1) * cw - sa
      break
    }
    default:
      throw new Error(`Unknown filter kind "${kind}".`)
  }
  return [b0 / a0, b1 / a0, b2 / a0, a1 / a0, a2 / a0]
}

/** Run `x` through a cascade of biquad sections in one pass; returns a new Float32Array. */
export function runBiquads(x, sections, gain = 1) {
  const n = x.length
  const out = new Float32Array(n)
  const m = sections.length
  if (!m) {
    for (let i = 0; i < n; i++) out[i] = x[i] * gain
    return out
  }
  const c = new Float64Array(m * 5)
  sections.forEach((s, k) => c.set(s, k * 5))
  const z = new Float64Array(m * 2)
  for (let i = 0; i < n; i++) {
    let v = x[i]
    for (let s = 0, k = 0, j = 0; s < m; s++, k += 5, j += 2) {
      const y = c[k] * v + z[j]
      z[j] = c[k + 1] * v - c[k + 3] * y + z[j + 1]
      z[j + 1] = c[k + 2] * v - c[k + 4] * y
      v = y
    }
    out[i] = v * gain
    // Flush decaying state before it reaches denormal numbers (slow on most CPUs).
    if ((i & 1023) === 1023) {
      for (let j = 0; j < z.length; j++) if (z[j] < 1e-200 && z[j] > -1e-200) z[j] = 0
    }
  }
  return out
}

// A resonant filter's whole level drops as resonance rises past 1, so a peak of
// +20 dB becomes about +10 dB above the passband: it still sings, it does not blast.
const resonanceTrim = (q) => (q > 1 ? 1 / Math.sqrt(q) : 1)

function passFilter(kind, seg, sr, p) {
  if (!seg.length) return empty()
  const q = p.q
  let sections
  if (kind === 'bandpass') {
    const s = design('bandpass', p.hz, sr, q)
    sections = p.steep ? [s, s] : [s]
    return runBiquads(seg, sections)
  }
  if (p.steep) {
    const k = q / BUTTERWORTH_Q
    sections = [design(kind, p.hz, sr, STEEP_Q[0]), design(kind, p.hz, sr, STEEP_Q[1] * k)]
  } else {
    sections = [design(kind, p.hz, sr, q)]
  }
  return runBiquads(seg, sections, resonanceTrim(q))
}

const freq = (name, def) => ({ name, min: 20, max: 20000, step: 1, default: def, unit: 'Hz' })
const resonance = (def) => ({ name: 'Resonance', min: 0.3, max: 12, step: 0.01, default: def })
const steep = { name: 'Steep', kind: 'bool', default: false }
const band = (name) => ({ name, min: -18, max: 18, step: 0.5, default: 0, unit: 'dB' })

export const OPS = {
  lowpass: {
    name: 'Low-pass',
    group: 'Tone',
    what: 'Muffles the sound: keeps the lows and cuts everything above the frequency, like hearing it through a wall.',
    region: 'replace',
    params: { hz: freq('Frequency', 1200), q: resonance(BUTTERWORTH_Q), steep },
    apply: (seg, sr, p) => passFilter('lowpass', seg, sr, p),
  },
  highpass: {
    name: 'High-pass',
    group: 'Tone',
    what: 'Thins the sound: keeps the highs and cuts the rumble below the frequency.',
    region: 'replace',
    params: { hz: freq('Frequency', 300), q: resonance(BUTTERWORTH_Q), steep },
    apply: (seg, sr, p) => passFilter('highpass', seg, sr, p),
  },
  bandpass: {
    name: 'Band-pass',
    group: 'Tone',
    what: 'Keeps only a band around the frequency, like a phone call or an old radio.',
    region: 'replace',
    params: { hz: freq('Frequency', 1000), q: resonance(1), steep },
    apply: (seg, sr, p) => passFilter('bandpass', seg, sr, p),
  },
  eq3: {
    name: 'EQ',
    group: 'Tone',
    what: 'Turns the bass, the middle and the treble up or down.',
    region: 'replace',
    params: { low: band('Low'), mid: band('Mid'), high: band('High') },
    apply(seg, sr, p) {
      if (!seg.length) return empty()
      const sections = []
      if (p.low) {
        const s = design('lowshelf', EQ_LOW_HZ, sr, BUTTERWORTH_Q, p.low / 2)
        sections.push(s, s)
      }
      if (p.mid) sections.push(design('peak', EQ_MID_HZ, sr, EQ_MID_Q, p.mid))
      if (p.high) {
        const s = design('highshelf', EQ_HIGH_HZ, sr, BUTTERWORTH_Q, p.high / 2)
        sections.push(s, s)
      }
      return runBiquads(seg, sections)
    },
  },
}

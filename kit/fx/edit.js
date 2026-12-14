// Level and edit effects (CONTRACT-2.md, "kit/fx"). Owner: agent fx-edit.
//
//   Level: gain, normalize, fadeIn, fadeOut
//   Edit:  trim, cut, silence, insertSilence, reverse, repeat
//
// Pure ES module: no DOM, no Node built-ins. Every op is deterministic, never
// mutates its input and never returns NaN. Times are seconds, audio is mono
// Float32Array.
//
// Ops that only change samples in place (gain, normalize, reverse) use `apply`
// and let kit/fx/region.js handle a selected part, with its 5 ms blend at each
// edge. Ops that move audio around (fades, trim, cut, silence, insertSilence,
// repeat) use `run`, because what they do depends on what is around the part:
//   * cut never uses any of the audio it removes: the two sides meet as they are
//     when that is no bigger a jump than the audio already makes (cutting between
//     sounds, or at zero crossings), else each side eases to silence over 5 ms at
//     the join (one that already starts from silence is left alone, so an attack
//     right after the cut keeps its punch); the length is exact (a cut of 0.3 s is
//     0.3 s shorter);
//   * silence (Mute part) is silent across the whole part, and the audio just
//     outside it eases down and back up over 5 ms where it would otherwise jump;
//   * fades on a part start from (fade in) or end in (fade out) silence, so the
//     audio right outside the part eases to silence over 5 ms the same way;
//   * repeat joins its copies with a short crossfade into the audio that really
//     led up to the part, so every copy starts exactly as the part does;
//   * insertSilence and repeat's gaps let the audio before a gap ring out for 5 ms
//     and lead into the audio after it for 5 ms, so nothing outside the inserted
//     silence changes and nothing clicks.

import { XFADE, applyRegion, easeIn, easeOut, smoothJoin } from './region.js'

const dbToGain = (db) => Math.pow(10, db / 20)

const num = (v, d) => (Number.isFinite(Number(v)) && v !== null && v !== '' ? Number(v) : d)

function peakOf(x) {
  let p = 0
  for (let i = 0; i < x.length; i++) {
    const a = Math.abs(x[i])
    if (a > p) p = a
  }
  return p
}

// Sample bounds [a, b) of the selected part, or null when no part is given.
// Like region.js regionBounds, except a part that covers the whole sound is still
// a part (a fade over a whole-sound selection spans the whole sound).
function partOf(length, sr, from, to) {
  if (from == null && to == null) return null
  const a = Math.max(0, Math.min(length, Math.round(num(from, 0) * sr)))
  const tb = num(to, NaN)
  const b = Math.max(a, Math.min(length, Number.isFinite(tb) ? Math.round(tb * sr) : length))
  return [a, b]
}

const xfadeOf = (sr) => Math.max(1, Math.round(XFADE * sr))

// Short raised-cosine ramps at the two ends of `out`, in place: fin samples up
// from silence at the start, fout samples down to silence at the end.
function edgeFades(out, fin, fout) {
  const n = out.length
  fin = Math.min(fin, n >> 1)
  fout = Math.min(fout, n >> 1)
  for (let i = 0; i < fin; i++) out[i] *= 0.5 - 0.5 * Math.cos((Math.PI * (i + 0.5)) / fin)
  for (let i = 0; i < fout; i++) out[n - 1 - i] *= 0.5 - 0.5 * Math.cos((Math.PI * (i + 0.5)) / fout)
}

// Fade curves: gain from 0 (t = 0) to 1 (t = 1). A fade out uses 1 - curve(t),
// so 'fast' rises quickly on the way in and drops quickly on the way out.
const CURVES = {
  linear: (t) => t,
  smooth: (t) => 0.5 - 0.5 * Math.cos(Math.PI * t),
  fast: (t) => 1 - (1 - t) * (1 - t) * (1 - t),
}

const SHAPE = {
  name: 'Shape',
  kind: 'choice',
  options: [['linear', 'Even'], ['smooth', 'Smooth'], ['fast', 'Fast']],
  default: 'smooth',
}
const FADE_LENGTH = { name: 'Length', min: 0.005, max: 5, step: 0.005, default: 0.05, unit: 's' }

// [a, b) a fade covers: the selected part, or `length` seconds at the start (in)
// or end (out) of the sound.
function fadeSpan(n, sr, p, from, to, atEnd) {
  const part = partOf(n, sr, from, to)
  if (part) return part
  const L = Math.min(n, Math.max(1, Math.round(num(p.length, FADE_LENGTH.default) * sr)))
  return atEnd ? [n - L, n] : [0, L]
}

export const OPS = {
  gain: {
    name: 'Volume',
    group: 'Level',
    what: 'Makes the sound, or the selected part, louder or quieter.',
    region: 'replace',
    params: {
      db: { name: 'Change', min: -24, max: 24, step: 0.5, default: 0, unit: 'dB' },
    },
    apply(seg, sr, p) {
      const g = dbToGain(num(p.db, 0))
      const out = new Float32Array(seg.length)
      for (let i = 0; i < seg.length; i++) out[i] = seg[i] * g
      return out
    },
  },

  normalize: {
    name: 'Normalize',
    group: 'Level',
    what: 'Turns the sound up or down so its loudest moment hits the level you pick.',
    region: 'replace',
    params: {
      peak: { name: 'Loudest point', min: -24, max: 0, step: 0.5, default: -1, unit: 'dB' },
    },
    apply(seg, sr, p) {
      const pk = peakOf(seg)
      if (pk < 1e-7) return Float32Array.from(seg) // silence stays silence
      const g = dbToGain(num(p.peak, -1)) / pk
      const out = new Float32Array(seg.length)
      for (let i = 0; i < seg.length; i++) out[i] = seg[i] * g
      return out
    },
  },

  fadeIn: {
    name: 'Fade in',
    group: 'Level',
    what: 'Starts from silence and brings the sound up smoothly.',
    region: 'replace',
    params: { length: FADE_LENGTH, shape: SHAPE },
    // With a part selected the fade spans the whole part: silent at its start, full
    // at its end; a part that starts after 0 s gets the 5 ms before it eased down to
    // that silence. Without one it fades in the first `length` seconds.
    run(x, sr, p, from, to) {
      const out = Float32Array.from(x)
      const [a, b] = fadeSpan(x.length, sr, p, from, to, false)
      const L = b - a
      const curve = CURVES[p.shape] || CURVES.smooth
      for (let i = 0; i < L; i++) out[a + i] = x[a + i] * curve(i / L)
      if (L > 0 && a > 0) easeOut(out, a, xfadeOf(sr), out[a])
      return out
    },
  },

  fadeOut: {
    name: 'Fade out',
    group: 'Level',
    what: 'Lets the sound die away smoothly into silence.',
    region: 'replace',
    params: { length: FADE_LENGTH, shape: SHAPE },
    // With a part selected: full at its start, silent at its end; a part that ends
    // before the sound does gets the 5 ms after it eased up from that silence.
    // Without one it fades out the last `length` seconds.
    run(x, sr, p, from, to) {
      const out = Float32Array.from(x)
      const [a, b] = fadeSpan(x.length, sr, p, from, to, true)
      const L = b - a
      const curve = CURVES[p.shape] || CURVES.smooth
      for (let i = 0; i < L; i++) out[a + i] = x[a + i] * (1 - curve((i + 1) / L))
      if (L > 0 && b < x.length) easeIn(out, b, xfadeOf(sr), out[b - 1])
      return out
    },
  },

  trim: {
    name: 'Trim',
    group: 'Edit',
    what: 'Keeps only the selected part, or cuts the silence off both ends.',
    region: 'keep',
    params: {
      threshold: { name: 'Silence below', min: -80, max: -20, step: 1, default: -50, unit: 'dB' },
      pad: { name: 'Keep extra', min: 0, max: 0.5, step: 0.005, default: 0.01, unit: 's' },
    },
    run(x, sr, p, from, to) {
      const n = x.length
      const part = partOf(n, sr, from, to)
      if (part) {
        const [a, b] = part
        if (b - a < 2) return Float32Array.from(x) // nothing to keep: leave the sound alone
        const out = x.slice(a, b)
        // Where the part was cut out of running audio, 2 ms in and 5 ms out stop a click.
        edgeFades(out, a > 0 ? Math.round(0.002 * sr) : 0, b < n ? xfadeOf(sr) : 0)
        return out
      }
      const thr = dbToGain(num(p.threshold, -50))
      let i0 = -1
      for (let i = 0; i < n; i++) {
        if (Math.abs(x[i]) > thr) {
          i0 = i
          break
        }
      }
      if (i0 < 0) return Float32Array.from(x) // all of it is below the line: nothing to trim against
      let i1 = i0
      for (let i = n - 1; i > i0; i--) {
        if (Math.abs(x[i]) > thr) {
          i1 = i
          break
        }
      }
      const pad = Math.max(0, Math.round(num(p.pad, 0.01) * sr))
      const a = Math.max(0, i0 - pad)
      const b = Math.min(n, i1 + 1 + pad)
      const out = x.slice(a, b)
      // Ramp only the quiet padding that was cut out of longer quiet audio.
      const xf = xfadeOf(sr)
      edgeFades(out, a > 0 ? Math.min(i0 - a, xf) : 0, b < n ? Math.min(b - 1 - i1, xf) : 0)
      return out
    },
  },

  cut: {
    name: 'Cut',
    group: 'Edit',
    what: 'Removes the selected part and closes the gap.',
    region: 'replace',
    params: {},
    run(x, sr, p, from, to) {
      const n = x.length
      const part = partOf(n, sr, from, to)
      if (!part) return Float32Array.from(x) // nothing selected, nothing cut
      const [a, b] = part
      if (b <= a) return Float32Array.from(x)
      const out = new Float32Array(n - (b - a))
      out.set(x.subarray(0, a), 0)
      out.set(x.subarray(b), a)
      // Nothing from inside the cut is heard: the two sides meet as they are, or
      // ease to silence over 5 ms each where they would jump (region.js smoothJoin).
      if (out.length) smoothJoin(out, a, xfadeOf(sr))
      return out
    },
  },

  silence: {
    name: 'Mute part',
    group: 'Edit',
    what: 'Makes the selected part silent without changing the length.',
    region: 'replace',
    params: {},
    // Silent across the whole part; the audio just outside eases down and back up
    // over 5 ms, so a click in the part is gone and nothing clicks around it.
    run(x, sr, p, from, to) {
      return applyRegion(x, sr, 'replace', from, to, (seg) => new Float32Array(seg.length), { edges: 'outside' })
    },
  },

  insertSilence: {
    name: 'Insert silence',
    group: 'Edit',
    what: 'Adds a pause where the selection starts, pushing the rest later.',
    region: 'replace',
    params: {
      length: { name: 'Length', min: 0.01, max: 5, step: 0.01, default: 0.25, unit: 's' },
    },
    run(x, sr, p, from, to) {
      const n = x.length
      const part = partOf(n, sr, from, to)
      const a = part ? part[0] : 0
      const L = Math.max(0, Math.round(num(p.length, 0.25) * sr))
      const out = new Float32Array(n + L)
      out.set(x.subarray(0, a), 0)
      out.set(x.subarray(a), a + L)
      if (a > 0 && a < n) ringOutAndLeadIn(out, x, a, a, a, a + L, sr)
      return out
    },
  },

  reverse: {
    name: 'Reverse',
    group: 'Edit',
    what: 'Plays the sound, or the selected part, backwards.',
    region: 'replace',
    params: {},
    apply(seg) {
      const n = seg.length
      const out = new Float32Array(n)
      for (let i = 0; i < n; i++) out[i] = seg[n - 1 - i]
      return out
    },
  },

  repeat: {
    name: 'Repeat',
    group: 'Edit',
    what: 'Plays the sound, or the selected part, several times in a row.',
    region: 'replace',
    params: {
      times: { name: 'Times', min: 2, max: 16, step: 1, default: 2 },
      gap: { name: 'Gap', min: 0, max: 2, step: 0.01, default: 0, unit: 's' },
    },
    run(x, sr, p, from, to) {
      const n = x.length
      const [a, b] = partOf(n, sr, from, to) || [0, n]
      const L = b - a
      const T = Math.max(1, Math.round(num(p.times, 2)))
      const G = Math.max(0, Math.round(num(p.gap, 0) * sr))
      if (L < 1 || T < 2) return Float32Array.from(x)
      const out = new Float32Array(n - L + T * L + (T - 1) * G)
      out.set(x.subarray(0, a), 0)
      const seg = x.subarray(a, b)
      for (let k = 0; k < T; k++) out.set(seg, a + k * (L + G))
      out.set(x.subarray(b), a + T * L + (T - 1) * G)
      const xf = xfadeOf(sr)
      for (let k = 0; k < T - 1; k++) {
        const e = a + k * (L + G) + L // where copy k ends
        if (G === 0) {
          // Back to back: copy k's last 5 ms blend into what led up to the part's
          // start, so the next copy begins exactly as the part does.
          const w = Math.min(xf, a, L)
          for (let i = 0; i < w; i++) {
            const t = (i + 0.5) / w
            out[e - w + i] = out[e - w + i] * (1 - t) + x[a - w + i] * t
          }
        } else {
          ringOutAndLeadIn(out, x, b, a, e, e + G, sr)
        }
      }
      return out
    },
  },
}

// Inside a stretch of silence out[s, e): the audio that followed x[after] rings on
// for up to 5 ms, fading out, and the 5 ms that led up to x[before] fade in at the
// end, so the audio on each side of the silence is untouched and never clicks.
function ringOutAndLeadIn(out, x, after, before, s, e, sr) {
  const xf = xfadeOf(sr)
  const G = e - s
  const wo = Math.min(xf, G, x.length - after)
  for (let i = 0; i < wo; i++) out[s + i] += x[after + i] * (1 - (i + 0.5) / wo)
  const wi = Math.min(xf, G, before)
  for (let i = 0; i < wi; i++) out[e - wi + i] += x[before - wi + i] * ((i + 0.5) / wi)
}

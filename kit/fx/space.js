// Space effects: reverb, echo (delay) and chorus.
// Owner: agent fx-tone. See CONTRACT-2.md, "kit/fx".
//
// Pure: never mutates its input, no DOM, no Node built-ins, deterministic.
// Reverb and echo ring on past the end of what they are given: their output is
// longer than the input, and the ringing is trimmed once it falls 70 dB under
// the output's peak (region mode 'tail', so on a selected part the ring carries
// on over what follows).

export const TAIL_DB = -70
// The longest ring an echo may add (a 1.5 s echo at 95% repeats would otherwise
// ring for minutes). When the cap is reached the last stretch fades out.
export const MAX_TAIL_S = 30
export const CHORUS_BASE_MS = 7

// Freeverb (Jezar at Dreampoint, public domain): the left channel's comb and
// all-pass lengths in samples at 44.1 kHz.
const COMBS = [1116, 1188, 1277, 1356, 1422, 1491, 1557, 1617]
const ALLPASSES = [556, 441, 341, 225]
const ALLPASS_FEEDBACK = 0.5
// Sets the reverb's level: with the default settings its wet output alone has
// about the loudness of the dry sound.
const REVERB_GAIN = 0.07

const empty = () => new Float32Array(0)

// Space mix: the dry sound stays at full level up to 50% and the effect comes in
// on top, so 30% means "the sound plus some room"; at 100% only the effect is left.
const spaceMix = (mix) => [Math.min(1, 2 - 2 * mix), Math.min(1, 2 * mix)]

/** Absolute peak of a buffer. */
function peakOf(x, from = 0, to = x.length) {
  let p = 0
  for (let i = from; i < to; i++) {
    const a = Math.abs(x[i])
    if (a > p) p = a
  }
  return p
}

/**
 * Cut the ring off where it falls TAIL_DB under the peak (never shorter than
 * `minLen`), and fade the last `fadeS` seconds of the ring if it was cut early.
 */
function trimTail(buf, minLen, sr, capped) {
  const peak = peakOf(buf)
  if (peak <= 0) return buf.slice(0, minLen)
  const thr = peak * Math.pow(10, TAIL_DB / 20)
  let last = buf.length - 1
  while (last >= minLen && Math.abs(buf[last]) <= thr) last--
  const len = Math.max(minLen, last + 1)
  const out = buf.slice(0, len)
  const ring = len - minLen
  if (ring > 0) {
    // A cap cut it while still audible: fade the last quarter (at most 2 s).
    // Otherwise a 5 ms fade, so the cut is clean even at -70 dB.
    const f = Math.min(ring, capped && len === buf.length ? Math.round(Math.min(2, ring / sr / 4) * sr) : Math.round(0.005 * sr))
    for (let i = 0; i < f; i++) out[len - 1 - i] *= (i + 0.5) / f
  }
  return out
}

// --- reverb ------------------------------------------------------------------

function reverb(seg, sr, p) {
  const n = seg.length
  if (!n) return empty()
  const scale = (sr / 44100) * (0.4 + 0.9 * p.size)
  const combLen = COMBS.map((t) => Math.max(2, Math.round(t * scale)))
  const apLen = ALLPASSES.map((t) => Math.max(2, Math.round(t * scale)))
  const pre = Math.round((p.predelay / 1000) * sr)
  const decay = Math.max(0.05, p.decay)
  // Each comb loses 60 dB in `decay` seconds: g = 10^(-3 L / (T60 sr)).
  const fb = combLen.map((L) => Math.pow(10, (-3 * L) / (decay * sr)))
  // Long rooms hold more energy; the level is half compensated (in dB), so a long
  // hall is a little louder on held notes and a little softer on clicks.
  const energy = fb.reduce((s, g) => s + 1 / (1 - g * g), 0) / fb.length
  const wetScale = REVERB_GAIN / Math.pow(energy, 0.25)
  const damp = Math.min(0.95, Math.max(0, p.damp) * 0.6)
  const [dryG, wetG0] = spaceMix(p.mix)
  const wetG = wetG0 * wetScale

  const ring = pre + Math.ceil(((decay * -TAIL_DB) / 60) * sr) + Math.max(...combLen) + apLen.reduce((a, b) => a + b, 0)
  const total = n + ring
  const out = new Float32Array(total)

  const combs = combLen.map((L) => new Float64Array(L))
  const combIdx = new Int32Array(8)
  const combStore = new Float64Array(8)
  const aps = apLen.map((L) => new Float64Array(L))
  const apIdx = new Int32Array(4)
  const preBuf = new Float64Array(Math.max(1, pre))
  let preIdx = 0
  // DC blocker (one-pole high-pass near 20 Hz) on the reverb's input.
  const R = Math.exp((-2 * Math.PI * 20) / sr)
  let hpX = 0
  let hpY = 0

  for (let i = 0; i < total; i++) {
    const x = i < n ? seg[i] : 0
    let v = x
    if (pre > 0) {
      v = preBuf[preIdx]
      preBuf[preIdx] = x
      preIdx = preIdx + 1 === pre ? 0 : preIdx + 1
    }
    const h = v - hpX + R * hpY
    hpX = v
    hpY = h
    let s = 0
    for (let c = 0; c < 8; c++) {
      const buf = combs[c]
      const k = combIdx[c]
      const y = buf[k]
      combStore[c] = y * (1 - damp) + combStore[c] * damp
      buf[k] = h + combStore[c] * fb[c]
      combIdx[c] = k + 1 === buf.length ? 0 : k + 1
      s += y
    }
    for (let a = 0; a < 4; a++) {
      const buf = aps[a]
      const k = apIdx[a]
      const b = buf[k]
      buf[k] = s + b * ALLPASS_FEEDBACK
      apIdx[a] = k + 1 === buf.length ? 0 : k + 1
      s = b - s
    }
    out[i] = dryG * x + wetG * s
    if ((i & 4095) === 4095) {
      if (Math.abs(hpY) < 1e-200) hpY = 0
      for (let c = 0; c < 8; c++) if (Math.abs(combStore[c]) < 1e-200) combStore[c] = 0
    }
  }
  return trimTail(out, n, sr, false)
}

// --- echo (delay) ------------------------------------------------------------

function echo(seg, sr, p) {
  const n = seg.length
  if (!n) return empty()
  const D = Math.max(1, Math.round((p.time / 1000) * sr))
  const fb = Math.min(0.95, Math.max(0, p.feedback))
  const [dryG, wetG] = spaceMix(p.mix)
  // One-pole low-pass in the loop (each repeat a little darker) and a DC blocker,
  // so a held low note cannot build up.
  const lpC = Math.exp((-2 * Math.PI * Math.min(p.tone, sr * 0.49)) / sr)
  const R = Math.exp((-2 * Math.PI * 20) / sr)

  const repeats = fb > 1e-6 ? Math.ceil(TAIL_DB / 20 / Math.log10(fb)) + 1 : 1
  const want = repeats * D + Math.round(0.05 * sr)
  const cap = Math.round(MAX_TAIL_S * sr)
  const ring = Math.min(want, cap)
  const total = n + ring
  const out = new Float32Array(total)
  const buf = new Float64Array(D)
  let idx = 0
  let lp = 0
  let hpX = 0
  let hpY = 0
  for (let i = 0; i < total; i++) {
    const x = i < n ? seg[i] : 0
    const d = buf[idx]
    lp = (1 - lpC) * d + lpC * lp
    const h = lp - hpX + R * hpY
    hpX = lp
    hpY = h
    buf[idx] = x + fb * h
    idx = idx + 1 === D ? 0 : idx + 1
    out[i] = dryG * x + wetG * h
    if ((i & 4095) === 4095) {
      if (Math.abs(lp) < 1e-200) lp = 0
      if (Math.abs(hpY) < 1e-200) hpY = 0
    }
  }
  return trimTail(out, n, sr, want > cap)
}

// --- chorus ------------------------------------------------------------------

const CHORUS_VOICES = 3

function chorus(seg, sr, p) {
  const n = seg.length
  if (!n) return empty()
  // Equal-power blend: the voices are summed and scaled by 1/sqrt(3) (they add up
  // like unrelated sounds), and Amount crossfades dry and wet on a quarter circle.
  const dryG = Math.cos((Math.PI / 2) * p.mix)
  const wetG = Math.sin((Math.PI / 2) * p.mix) / Math.sqrt(CHORUS_VOICES)
  const base = (CHORUS_BASE_MS / 1000) * sr
  const depth = (p.depth / 1000) * sr
  const w = (2 * Math.PI * p.rate) / sr
  const out = new Float32Array(n)
  const phases = Array.from({ length: CHORUS_VOICES }, (_, v) => (2 * Math.PI * v) / CHORUS_VOICES)
  for (let i = 0; i < n; i++) {
    let wet = 0
    for (let v = 0; v < CHORUS_VOICES; v++) {
      // Each voice's delay sweeps from `base` to `base + depth` and back.
      const d = base + depth * 0.5 * (1 - Math.cos(w * i + phases[v]))
      const pos = i - d
      if (pos < 0) continue
      const j = Math.floor(pos)
      const f = pos - j
      const a = seg[j]
      const b = j + 1 < n ? seg[j + 1] : 0
      wet += a + (b - a) * f
    }
    out[i] = dryG * seg[i] + wetG * wet
  }
  // As loud as it went in: the result is matched to the input's RMS (the voices
  // drift in and out of step, so the blend alone wanders a dB or two), and never
  // peaks above full scale, or above the input's own peak if that was higher.
  let sIn = 0
  let sOut = 0
  let pIn = 0
  let pOut = 0
  for (let i = 0; i < n; i++) {
    sIn += seg[i] * seg[i]
    sOut += out[i] * out[i]
    pIn = Math.max(pIn, Math.abs(seg[i]))
    pOut = Math.max(pOut, Math.abs(out[i]))
  }
  let g = sOut > 1e-24 ? Math.sqrt(sIn / sOut) : 1
  const ceiling = Math.max(1, pIn)
  if (pOut * g > ceiling) g = ceiling / pOut
  if (g !== 1) for (let i = 0; i < n; i++) out[i] *= g
  return out
}

const amount = (def) => ({ name: 'Amount', min: 0, max: 1, step: 0.01, default: def, unit: '%' })

export const OPS = {
  reverb: {
    name: 'Reverb',
    group: 'Space',
    what: 'Puts the sound in a room, from a small booth to a huge hall; it rings on after the sound ends.',
    region: 'tail',
    params: {
      size: { name: 'Room size', min: 0, max: 1, step: 0.01, default: 0.5, unit: '%' },
      decay: { name: 'Decay', min: 0.2, max: 8, step: 0.1, default: 1.5, unit: 's' },
      damp: { name: 'Damping', min: 0, max: 1, step: 0.01, default: 0.5, unit: '%' },
      predelay: { name: 'Pre-delay', min: 0, max: 200, step: 1, default: 10, unit: 'ms' },
      mix: amount(0.3),
    },
    apply: reverb,
  },
  delay: {
    name: 'Echo',
    group: 'Space',
    what: 'Repeats the sound like an echo off a far wall; each repeat a little quieter and darker.',
    region: 'tail',
    params: {
      time: { name: 'Time', min: 20, max: 1500, step: 1, default: 250, unit: 'ms' },
      feedback: { name: 'Repeats', min: 0, max: 0.95, step: 0.01, default: 0.35, unit: '%' },
      mix: amount(0.35),
      tone: { name: 'Tone', min: 200, max: 20000, step: 1, default: 5000, unit: 'Hz' },
    },
    apply: echo,
  },
  chorus: {
    name: 'Chorus',
    group: 'Space',
    what: 'Thickens the sound into a shimmering group, as if several played it at once.',
    region: 'replace',
    params: {
      rate: { name: 'Speed', min: 0.05, max: 5, step: 0.01, default: 0.8, unit: 'Hz' },
      depth: { name: 'Depth', min: 0, max: 20, step: 0.1, default: 6, unit: 'ms' },
      mix: amount(0.5),
    },
    apply: chorus,
  },
}

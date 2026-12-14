// Pitch and time effects (CONTRACT-2.md, "kit/fx"). Owner: agent fx-edit.
//
//   speed   — like a tape: faster is higher, slower is lower. Band-limited
//             windowed-sinc resampling (Kaiser window, 36 taps at full band and
//             more when speeding up, so nothing folds back as a whistle).
//   stretch — longer or shorter at the same pitch. A phase vocoder with identity
//             phase locking (Laroche & Dolson 1999). Attacks are found first and
//             played at speed 1 from one window before each attack to 30 ms after
//             it, with the phases reset there, so a hit comes out exactly as it went
//             in: crisp, never smeared and never echoing ahead of itself. The parts
//             between attacks stretch a little more to make up the time.
//   pitch   — higher or lower. Keep length: stretch by the pitch ratio, then resample
//             back to the original length. Otherwise: resample, like speed.
//
// Pure ES module: no DOM, no Node built-ins. Deterministic. The only state is a
// cache of constant tables (FFT twiddles, resampling kernels), so the same input
// always gives the same output.

const TAU = 2 * Math.PI

const num = (v, d) => (Number.isFinite(Number(v)) && v !== null && v !== '' ? Number(v) : d)

// ------------------------------------------------------------- resampling ---

const ZEROS = 16 // zero crossings each side of the kernel at full band (36 taps)
const BETA = 8 // Kaiser window shape: about 80 dB of stop band
const CUTOFF = 0.46 // pass band edge, cycles per sample at the lower of the two rates (Nyquist is 0.5)

function bessel0(x) {
  const q = (x * x) / 4
  let s = 1
  let t = 1
  for (let k = 1; k < 60; k++) {
    t *= q / (k * k)
    s += t
    if (t < s * 1e-14) break
  }
  return s
}

const KERNELS = new Map()

// Polyphase table: P fractional positions x K taps, each row summing to 1.
function kernel(fc) {
  const key = fc.toPrecision(4)
  let k = KERNELS.get(key)
  if (k) return k
  fc = Number(key)
  const half = ZEROS / (2 * fc) // kernel half-width in input samples
  const K = 2 * Math.ceil(half)
  const P = K <= 48 ? 4096 : 2048
  const tab = new Float32Array(P * K)
  const row = new Float64Array(K)
  const norm = bessel0(BETA)
  const h = K / 2 - 1
  for (let p = 0; p < P; p++) {
    const frac = p / P
    let sum = 0
    for (let i = 0; i < K; i++) {
      const d = frac + h - i // distance from the output point to input sample base - h + i
      const u = d / half
      let v = 0
      if (u > -1 && u < 1) {
        const s = 2 * fc * d
        const sinc = s === 0 ? 1 : Math.sin(Math.PI * s) / (Math.PI * s)
        v = 2 * fc * sinc * (bessel0(BETA * Math.sqrt(1 - u * u)) / norm)
      }
      row[i] = v
      sum += v
    }
    for (let i = 0; i < K; i++) tab[p * K + i] = row[i] / sum
  }
  k = { tab, K, P }
  if (KERNELS.size >= 8) KERNELS.delete(KERNELS.keys().next().value)
  KERNELS.set(key, k)
  return k
}

/**
 * Band-limited resampling: out[j] = x(j * step), `outLen` samples. step > 1 plays
 * faster (higher, shorter), step < 1 slower. Outside x is silence.
 */
export function resampleBy(x, step, outLen) {
  const n = x.length
  const y = new Float32Array(Math.max(0, outLen | 0))
  if (!n || !y.length) return y
  const { tab, K, P } = kernel(CUTOFF / Math.max(1, step))
  const h = K / 2 - 1
  for (let j = 0; j < y.length; j++) {
    const t = j * step
    let base = Math.floor(t)
    let p = Math.round((t - base) * P)
    if (p === P) {
      p = 0
      base++
    }
    const k0 = base - h
    const r = p * K
    let acc = 0
    if (k0 >= 0 && k0 + K <= n) {
      for (let i = 0; i < K; i++) acc += tab[r + i] * x[k0 + i]
    } else {
      const lo = Math.max(0, -k0)
      const hi = Math.min(K, n - k0)
      for (let i = lo; i < hi; i++) acc += tab[r + i] * x[k0 + i]
    }
    y[j] = acc
  }
  return y
}

/** Speed change: length / rate, pitch x rate. */
export function changeSpeed(x, rate) {
  if (!x.length) return new Float32Array(0)
  if (Math.abs(rate - 1) < 1e-9) return Float32Array.from(x)
  return resampleBy(x, rate, Math.max(1, Math.round(x.length / rate)))
}

// -------------------------------------------------------------------- FFT ---

const FFTS = new Map()

// A real FFT of size N through a complex FFT of size N/2.
function realFFT(N) {
  let f = FFTS.get(N)
  if (f) return f
  const M = N >> 1
  const bits = Math.round(Math.log2(M))
  const rev = new Uint32Array(M)
  for (let i = 1; i < M; i++) rev[i] = (rev[i >> 1] >> 1) | ((i & 1) << (bits - 1))
  const cm = new Float64Array(Math.max(1, M >> 1))
  const sm = new Float64Array(Math.max(1, M >> 1))
  for (let i = 0; i < M >> 1; i++) {
    cm[i] = Math.cos((TAU * i) / M)
    sm[i] = -Math.sin((TAU * i) / M)
  }
  const wr = new Float64Array(M + 1)
  const wi = new Float64Array(M + 1)
  for (let k = 0; k <= M; k++) {
    wr[k] = Math.cos((TAU * k) / N)
    wi[k] = -Math.sin((TAU * k) / N)
  }
  const re = new Float64Array(M)
  const im = new Float64Array(M)

  // In-place complex FFT of (re, im); inverse = conjugate twiddles, no scaling.
  function cfft(inverse) {
    for (let i = 0; i < M; i++) {
      const j = rev[i]
      if (j > i) {
        let t = re[i]
        re[i] = re[j]
        re[j] = t
        t = im[i]
        im[i] = im[j]
        im[j] = t
      }
    }
    const sg = inverse ? -1 : 1
    for (let size = 2; size <= M; size <<= 1) {
      const half = size >> 1
      const step = M / size
      for (let k = 0; k < half; k++) {
        const c = cm[k * step]
        const s = sg * sm[k * step]
        for (let i = k; i < M; i += size) {
          const b = i + half
          const xr = re[b] * c - im[b] * s
          const xi = re[b] * s + im[b] * c
          re[b] = re[i] - xr
          im[b] = im[i] - xi
          re[i] += xr
          im[i] += xi
        }
      }
    }
  }

  f = {
    // x: N real samples -> bins 0..M of (outRe, outIm)
    forward(x, outRe, outIm) {
      for (let m = 0; m < M; m++) {
        re[m] = x[2 * m]
        im[m] = x[2 * m + 1]
      }
      cfft(false)
      for (let k = 0; k <= M; k++) {
        const a = k === M ? 0 : k
        const b = k === 0 ? 0 : M - k
        const zr = re[a]
        const zi = im[a]
        const cr = re[b]
        const ci = -im[b]
        const er = (zr + cr) / 2
        const ei = (zi + ci) / 2
        const or = (zi - ci) / 2
        const oi = -(zr - cr) / 2
        outRe[k] = er + wr[k] * or - wi[k] * oi
        outIm[k] = ei + wr[k] * oi + wi[k] * or
      }
    },
    // bins 0..M -> N real samples in x
    inverse(inRe, inIm, x) {
      for (let k = 0; k < M; k++) {
        const ar = inRe[k]
        const ai = inIm[k]
        const br = inRe[M - k]
        const bi = -inIm[M - k]
        const er = (ar + br) / 2
        const ei = (ai + bi) / 2
        const dr = (ar - br) / 2
        const di = (ai - bi) / 2
        const or = dr * wr[k] + di * wi[k]
        const oi = di * wr[k] - dr * wi[k]
        re[k] = er - oi
        im[k] = ei + or
      }
      cfft(true)
      for (let m = 0; m < M; m++) {
        x[2 * m] = re[m] / M
        x[2 * m + 1] = im[m] / M
      }
    },
  }
  FFTS.set(N, f)
  return f
}

// --------------------------------------------------------------- attacks ---

// Sample positions where a sound suddenly gets louder: the energy of its first
// difference (which favours the clicky top end of an attack over slow swells) in
// ~3 ms frames jumps 9 dB over the ~23 ms before, and is within 45 dB of the
// loudest frame. At most one every 50 ms, unless one comes at least 10 ms later
// and 9 dB stronger than anything since (a hit right after the soft start of a hum).
export function findAttacks(x, sr) {
  const n = x.length
  const hop = Math.max(16, Math.round(sr * 0.0029))
  const F = Math.ceil(n / hop)
  const E = new Float64Array(F)
  let prev = 0
  let max = 0
  for (let f = 0; f < F; f++) {
    let s = 0
    const end = Math.min(n, (f + 1) * hop)
    for (let i = f * hop; i < end; i++) {
      const d = x[i] - prev
      prev = x[i]
      s += d * d
    }
    E[f] = s
    if (s > max) max = s
  }
  const out = []
  if (!(max > 1e-20)) return out
  const floor = max * Math.pow(10, -4.5)
  const HIST = 8
  const GAP = Math.max(1, Math.round((0.05 * sr) / hop))
  const SOON = Math.max(1, Math.round((0.01 * sr) / hop))
  let last = -Infinity
  let since = 0 // the loudest frame since the last attack
  let run = 0
  for (let f = 0; f < F; f++) {
    const ref = run / HIST
    if (E[f] > floor && E[f] > 8 * ref && (f - last >= GAP || (f - last >= SOON && E[f] > 8 * since))) {
      out.push(attackStart(x, f * hop, Math.min(n, (f + 1) * hop)))
      last = f
      since = 0
    }
    if (E[f] > since) since = E[f]
    run += E[f]
    if (f >= HIST) run -= E[f - HIST]
  }
  return out
}

// Where the attack found in [a, b) really starts: the first step from one sample
// to the next, from one frame earlier on, that is a quarter of the frame's
// steepest step.
function attackStart(x, a, b) {
  const step = (i) => Math.abs(x[i] - (i > 0 ? x[i - 1] : 0))
  let top = 0
  for (let i = a; i < b; i++) top = Math.max(top, step(i))
  const lim = top * 0.25
  for (let i = Math.max(0, a - (b - a)); i < b; i++) if (step(i) >= lim) return i
  return a
}

// True when x[0, upTo) stays 40 dB under the loudest sample of x.
function quiet(x, upTo) {
  let top = 0
  for (let i = 0; i < x.length; i++) top = Math.max(top, Math.abs(x[i]))
  for (let i = 0; i < upTo && i < x.length; i++) if (Math.abs(x[i]) > top * 0.01) return false
  return true
}

const fftSizeFor = (sr) => 2 ** Math.max(8, Math.min(14, Math.round(Math.log2(sr * 0.0464))))

// The time map: output sample -> input sample, piecewise linear through anchor
// points [out, in]. Each attack that fits gets a stretch at speed 1 from N samples
// before it (so no analysis window that holds the attack is stretched: nothing
// can smear ahead of it) to `hold` after it; everything else is spread over what
// is left. Attacks are taken in order; one that does not fit first gives up its
// own hold, then the previous attack's hold, and is otherwise left to the vocoder.
// When squeezing, a shorter lead-in (down to N / 4) is still worth having: the
// analysis races through the windows that hold the attack, so few of them smear.
// When stretching it crawls through them, so it is the full window or nothing.
function timeMap(x, sr, alpha, N, outLen) {
  const n = x.length
  const hold = Math.round(0.03 * sr)
  const rMin = alpha < 1 ? alpha / 2 : 1
  const rMax = alpha < 1 ? 1 : Math.min(16, 4 * alpha)
  const end = [outLen, n]
  const ok = (p, q) => {
    if (!p) return true
    const dOut = q[0] - p[0]
    const dIn = q[1] - p[1]
    if (dOut < 1 || dIn < 1) return false
    const r = dOut / dIn
    return r >= rMin - 1e-9 && r <= rMax + 1e-9
  }
  const kept = [] // { oo, o, d, pre }
  let start = true // the anchor [0, 0] is still in
  const fitPre = (before, oo, o) => {
    if (ok(before, [oo - N, o - N])) return N
    if (alpha >= 1) return 0
    for (let pre = N - 16; pre >= N / 4; pre -= 16) if (ok(before, [oo - pre, o - pre])) return pre
    return 0
  }
  for (const o of findAttacks(x, sr)) {
    // In the first 2 ms an attack sits in the frames before output 0, which are
    // played at speed 1 already.
    if (o < 0.002 * sr) continue
    const oo = Math.round((o * outLen) / n)
    const prev = kept[kept.length - 1]
    const prevHolds = prev ? [prev.d, 0].filter((d, i, all) => all.indexOf(d) === i) : [0]
    let done = false
    for (const d of [hold, 0]) {
      if (!ok([oo + d, o + d], end)) continue
      for (const pd of prevHolds) {
        const before = prev ? [prev.oo + pd, prev.o + pd] : start ? [0, 0] : null
        let pre = fitPre(before, oo, o)
        let dropStart = false
        if (pre < N && !prev) {
          // The first attack, within a window of the start. Play the start at
          // speed 1 too, which shifts it: stretching, silence comes first (the
          // attack still lands on time); squeezing, the very beginning is skipped,
          // so only when that is near silence or at most 10 ms.
          const lead = o - oo // the input sample output 0 shows
          if (alpha >= 1 || lead <= 0.01 * sr || quiet(x, lead)) {
            dropStart = true
            pre = N
          }
        }
        if (!pre) continue
        if (dropStart) start = false
        if (prev) prev.d = pd
        kept.push({ oo, o, d, pre })
        done = true
        break
      }
      if (done) break
    }
  }
  const pts = start ? [[0, 0]] : []
  const resets = []
  for (const { oo, o, d, pre } of kept) {
    pts.push([oo - pre, o - pre], [oo + d, o + d])
    resets.push(oo - pre)
  }
  pts.push(end)
  // Output position -> input position. Outside the anchors: speed 1.
  let seg = 0
  const at = (t) => {
    if (t <= pts[0][0]) return pts[0][1] + (t - pts[0][0])
    const last = pts[pts.length - 1]
    if (t >= last[0]) return last[1] + (t - last[0])
    while (seg > 0 && pts[seg][0] > t) seg--
    while (seg < pts.length - 2 && pts[seg + 1][0] <= t) seg++
    const [o0, i0] = pts[seg]
    const [o1, i1] = pts[seg + 1]
    return i0 + ((t - o0) * (i1 - i0)) / (o1 - o0)
  }
  return { at, resets }
}

/**
 * Time stretch at the same pitch: Math.round(n * alpha) samples out.
 */
export function timeStretch(x, sr, alpha) {
  const n = x.length
  if (!n) return new Float32Array(0)
  const outLen = Math.max(1, Math.round(n * alpha))
  if (Math.abs(alpha - 1) < 1e-9) return Float32Array.from(x)

  const N = fftSizeFor(sr)
  const B = N / 2 + 1
  const hs = alpha >= 1 ? N / 4 : Math.max(16, Math.round((N / 4) * alpha))
  const { at, resets } = timeMap(x, sr, alpha, N, outLen)
  const fft = realFFT(N)

  const win = new Float64Array(N)
  for (let i = 0; i < N; i++) win[i] = 0.5 - 0.5 * Math.cos((TAU * i) / N)

  const frame = new Float64Array(N)
  let Xr = new Float64Array(B)
  let Xi = new Float64Array(B)
  let Pr = new Float64Array(B) // previous analysis frame
  let Pi = new Float64Array(B)
  let Yr = new Float64Array(B)
  let Yi = new Float64Array(B)
  let Qr = new Float64Array(B) // previous synthesis frame
  let Qi = new Float64Array(B)
  const mag = new Float64Array(B)
  const peaks = new Int32Array(B)

  const y = new Float64Array(outLen + 2 * N)
  const env = new Float64Array(outLen + 2 * N)

  let first = true
  let prevTa = 0
  let ri = 0
  for (let ts = -N; ts < outLen; ts += hs) {
    const ta = Math.round(at(ts))
    for (let i = 0; i < N; i++) {
      const k = ta + i
      frame[i] = k >= 0 && k < n ? x[k] * win[i] : 0
    }
    fft.forward(frame, Xr, Xi)

    let reset = first
    while (ri < resets.length && ts >= resets[ri]) {
      reset = true
      ri++
    }
    const da = ta - prevTa
    if (reset || da < 1) {
      Yr.set(Xr)
      Yi.set(Xi)
    } else {
      lockPhases(Xr, Xi, Pr, Pi, Qr, Qi, Yr, Yi, mag, peaks, B, N, da, hs)
    }

    fft.inverse(Yr, Yi, frame)
    const o = ts + N
    for (let i = 0; i < N; i++) {
      y[o + i] += frame[i] * win[i]
      env[o + i] += win[i] * win[i]
    }
    let t = Pr
    Pr = Xr
    Xr = t
    t = Pi
    Pi = Xi
    Xi = t
    t = Qr
    Qr = Yr
    Yr = t
    t = Qi
    Qi = Yi
    Yi = t
    prevTa = ta
    first = false
  }

  const out = new Float32Array(outLen)
  for (let j = 0; j < outLen; j++) {
    const e = env[j + N]
    out[j] = e > 1e-9 ? y[j + N] / e : 0
  }
  return out
}

// Identity phase locking: each spectral peak's phase advances by its measured
// frequency over the synthesis hop; every bin around a peak turns with it.
function lockPhases(Xr, Xi, Pr, Pi, Qr, Qi, Yr, Yi, mag, peaks, B, N, da, hs) {
  let max = 0
  for (let k = 0; k < B; k++) {
    const m = Xr[k] * Xr[k] + Xi[k] * Xi[k]
    mag[k] = m
    if (m > max) max = m
  }
  if (!(max > 1e-30)) {
    Yr.set(Xr)
    Yi.set(Xi)
    return
  }
  const floor = max * 1e-10
  let np = 0
  for (let k = 0; k < B; k++) {
    const m = mag[k]
    if (
      m > floor &&
      (k < 1 || m > mag[k - 1]) &&
      (k < 2 || m > mag[k - 2]) &&
      (k > B - 2 || m >= mag[k + 1]) &&
      (k > B - 3 || m >= mag[k + 2])
    ) {
      peaks[np++] = k
    }
  }
  if (!np) {
    Yr.set(Xr)
    Yi.set(Xi)
    return
  }
  let start = 0
  for (let q = 0; q < np; q++) {
    const k = peaks[q]
    // This peak owns bins up to the quietest bin before the next peak.
    let stop = B
    if (q + 1 < np) {
      const k2 = peaks[q + 1]
      stop = k + 1
      for (let j = k + 2; j <= k2; j++) if (mag[j] < mag[stop]) stop = j
    }
    const pa = Math.atan2(Xi[k], Xr[k])
    const pp = Math.atan2(Pi[k], Pr[k])
    const w = (TAU * k) / N
    let dev = pa - pp - w * da
    dev -= TAU * Math.round(dev / TAU)
    const adv = (w + dev / da) * hs
    let sr
    let si
    const qm = Math.sqrt(Qr[k] * Qr[k] + Qi[k] * Qi[k])
    if (qm > 1e-30) {
      const cr = Qr[k] / qm
      const ci = Qi[k] / qm
      const ca = Math.cos(adv)
      const sa = Math.sin(adv)
      sr = cr * ca - ci * sa
      si = cr * sa + ci * ca
    } else {
      sr = Math.cos(pa)
      si = Math.sin(pa)
    }
    const xm = Math.sqrt(mag[k])
    const xr = Xr[k] / xm
    const xi = Xi[k] / xm
    const rr = sr * xr + si * xi // rotation = new phase - analysis phase
    const rim = si * xr - sr * xi
    for (let j = start; j < stop; j++) {
      const a = Xr[j]
      const b = Xi[j]
      Yr[j] = a * rr - b * rim
      Yi[j] = a * rim + b * rr
    }
    start = stop
  }
  // DC and Nyquist stay real.
  Yr[0] = Xr[0]
  Yi[0] = 0
  Yr[B - 1] = Xr[B - 1]
  Yi[B - 1] = 0
}

/** Pitch shift by `semitones` at the same length (stretch, then resample back). */
export function pitchShift(x, sr, semitones) {
  const n = x.length
  if (!n) return new Float32Array(0)
  if (!semitones) return Float32Array.from(x)
  const s = timeStretch(x, sr, Math.pow(2, semitones / 12))
  return resampleBy(s, s.length / n, n)
}

export const OPS = {
  speed: {
    name: 'Speed',
    group: 'Pitch & time',
    what: 'Plays it faster and higher, or slower and lower, like a tape.',
    region: 'replace',
    params: {
      rate: { name: 'Rate', min: 0.25, max: 4, step: 0.01, default: 1, unit: '×' },
    },
    apply(seg, sr, p) {
      return changeSpeed(seg, num(p.rate, 1))
    },
  },

  pitch: {
    name: 'Pitch',
    group: 'Pitch & time',
    what: 'Makes it higher or lower, and can keep the same length.',
    region: 'replace',
    params: {
      semitones: { name: 'Semitones', min: -24, max: 24, step: 1, default: 0 },
      keepLength: { name: 'Keep length', kind: 'bool', default: true },
    },
    apply(seg, sr, p) {
      const st = num(p.semitones, 0)
      if (!st || !seg.length) return Float32Array.from(seg)
      if (p.keepLength !== false) return pitchShift(seg, sr, st)
      return changeSpeed(seg, Math.pow(2, st / 12))
    },
  },

  stretch: {
    name: 'Stretch',
    group: 'Pitch & time',
    what: 'Makes it longer or shorter without changing the pitch.',
    region: 'replace',
    params: {
      factor: { name: 'Length', min: 0.25, max: 4, step: 0.01, default: 1, unit: '×' },
    },
    apply(seg, sr, p) {
      return timeStretch(seg, sr, num(p.factor, 1))
    },
  },
}

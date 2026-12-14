// WAV files in and out, and sample-rate conversion (CONTRACT-2.md, "kit/sound.js + kit/wav.js").
//
//   encodeWav(samples, sampleRate = 44100, { bits = 16 })  -> Uint8Array, a mono WAV file
//        bits 8 / 16 / 24 write integer PCM; bits 32 writes 32-bit float (pass float: false for 32-bit int).
//   decodeWav(bytes) -> { samples, sampleRate, channels, bits, float, duration }
//        reads PCM 8/16/24/32-bit int and 32/64-bit float, any channel count (mixed down to mono by
//        averaging), WAVE_FORMAT_EXTENSIBLE, odd-sized chunks with their pad byte, and the
//        "size unknown" data chunks streaming recorders leave behind.
//   resample(samples, from, to) -> Float32Array at the new rate, the same length in seconds
//        (windowed-sinc band-limited interpolation, Kaiser window; anti-aliased when going down).
//
// Pure ES module: no dependencies, no DOM, no Node built-ins. Never mutates its input.

const FORMAT_PCM = 1
const FORMAT_FLOAT = 3
const FORMAT_EXTENSIBLE = 0xfffe

const NAMES = { 2: 'Microsoft ADPCM', 6: 'A-law', 7: 'mu-law', 17: 'IMA ADPCM', 85: 'MP3' }

function asBytes(bytes) {
  if (bytes instanceof Uint8Array) return bytes
  if (bytes instanceof ArrayBuffer) return new Uint8Array(bytes)
  if (ArrayBuffer.isView(bytes)) return new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  throw new Error('decodeWav needs the file as bytes (a Uint8Array or an ArrayBuffer).')
}

const tag = (u8, at) => String.fromCharCode(u8[at], u8[at + 1], u8[at + 2], u8[at + 3])

// ---------------------------------------------------------------------------
// Encode

/**
 * A mono WAV file of `samples` (-1..1; louder is clipped, NaN is written as 0).
 * `bits`: 8, 16 or 24 for integer PCM, 32 for 32-bit float (or 32-bit int with float: false).
 */
export function encodeWav(samples, sampleRate = 44100, { bits = 16, float } = {}) {
  if (!samples || typeof samples.length !== 'number') throw new Error('encodeWav needs the samples as an array of numbers.')
  if (!Number.isFinite(sampleRate) || sampleRate < 1 || sampleRate > 768000) {
    throw new Error(`encodeWav: the sample rate must be from 1 to 768000 Hz (got ${JSON.stringify(sampleRate)}).`)
  }
  if (![8, 16, 24, 32].includes(bits)) throw new Error(`encodeWav: bits must be 8, 16, 24 or 32 (got ${JSON.stringify(bits)}).`)
  const isFloat = float === undefined ? bits === 32 : Boolean(float)
  if (isFloat && bits !== 32) throw new Error('encodeWav: a float WAV is 32-bit; pass bits: 32.')
  const rate = Math.round(sampleRate)
  const n = samples.length
  const bps = bits / 8
  const dataBytes = n * bps
  const pad = dataBytes & 1
  // Float files carry an 18-byte fmt (with cbSize = 0) and a fact chunk, as the format asks.
  const fmtBytes = isFloat ? 18 : 16
  const factBytes = isFloat ? 12 : 0
  const total = 12 + 8 + fmtBytes + factBytes + 8 + dataBytes + pad
  const buf = new ArrayBuffer(total)
  const view = new DataView(buf)
  const u8 = new Uint8Array(buf)
  const put = (at, s) => { for (let i = 0; i < 4; i++) u8[at + i] = s.charCodeAt(i) }

  put(0, 'RIFF')
  view.setUint32(4, total - 8, true)
  put(8, 'WAVE')
  let p = 12
  put(p, 'fmt ')
  view.setUint32(p + 4, fmtBytes, true)
  view.setUint16(p + 8, isFloat ? FORMAT_FLOAT : FORMAT_PCM, true)
  view.setUint16(p + 10, 1, true) // mono
  view.setUint32(p + 12, rate, true)
  view.setUint32(p + 16, rate * bps, true)
  view.setUint16(p + 20, bps, true)
  view.setUint16(p + 22, bits, true)
  if (isFloat) view.setUint16(p + 24, 0, true)
  p += 8 + fmtBytes
  if (isFloat) {
    put(p, 'fact')
    view.setUint32(p + 4, 4, true)
    view.setUint32(p + 8, n, true)
    p += 12
  }
  put(p, 'data')
  view.setUint32(p + 4, dataBytes, true)
  p += 8

  const clip = (x) => (x > 1 ? 1 : x < -1 ? -1 : x === x ? x : 0) // x === x is false only for NaN
  if (isFloat) {
    for (let i = 0; i < n; i++) {
      const x = +samples[i]
      view.setFloat32(p + i * 4, Number.isFinite(x) ? x : x > 0 ? 1 : x < 0 ? -1 : 0, true)
    }
  } else if (bits === 8) {
    for (let i = 0; i < n; i++) u8[p + i] = Math.min(255, Math.round(clip(+samples[i]) * 128) + 128)
  } else if (bits === 16) {
    for (let i = 0; i < n; i++) view.setInt16(p + i * 2, Math.min(32767, Math.round(clip(+samples[i]) * 32768)), true)
  } else if (bits === 24) {
    for (let i = 0; i < n; i++) {
      const v = Math.min(8388607, Math.round(clip(+samples[i]) * 8388608))
      const o = p + i * 3
      u8[o] = v & 0xff
      u8[o + 1] = (v >> 8) & 0xff
      u8[o + 2] = (v >> 16) & 0xff
    }
  } else {
    for (let i = 0; i < n; i++) view.setInt32(p + i * 4, Math.min(2147483647, Math.round(clip(+samples[i]) * 2147483648)), true)
  }
  return u8
}

// ---------------------------------------------------------------------------
// Decode

/**
 * Reads a WAV file. -> { samples (mono Float32Array, channels averaged), sampleRate,
 * channels, bits, float, duration }. Throws an Error with a plain sentence when the
 * file is not a WAV the app can read.
 */
export function decodeWav(bytes) {
  const u8 = asBytes(bytes)
  if (u8.length < 12) throw new Error('This file is too short to be a WAV file.')
  const head = tag(u8, 0)
  if (head === 'RIFX') throw new Error('This WAV file is big-endian (RIFX), which the app cannot read. Save it again as a normal WAV.')
  if (head === 'RF64' || head === 'BW64') throw new Error('This WAV file is in the 64-bit RF64 format, which the app cannot read. Save it again as a normal WAV.')
  if (head !== 'RIFF' || tag(u8, 8) !== 'WAVE') throw new Error('This is not a WAV file (it does not start with RIFF…WAVE).')
  const view = new DataView(u8.buffer, u8.byteOffset, u8.byteLength)

  let fmt = null
  let data = null
  let p = 12
  while (p + 8 <= u8.length) {
    const id = tag(u8, p)
    let size = view.getUint32(p + 4, true)
    const body = p + 8
    if (id === 'data') {
      // Streaming writers leave 0 or 0xFFFFFFFF here; a cut-off file claims more than it has.
      if (size === 0 || size === 0xffffffff || body + size > u8.length) size = u8.length - body
      data = { at: body, size }
      if (fmt) break
    } else if (id === 'fmt ') {
      if (size < 16 || body + 16 > u8.length) throw new Error('This WAV file has a broken format chunk.')
      fmt = {
        format: view.getUint16(body, true),
        channels: view.getUint16(body + 2, true),
        sampleRate: view.getUint32(body + 4, true),
        blockAlign: view.getUint16(body + 12, true),
        bits: view.getUint16(body + 14, true),
      }
      if (fmt.format === FORMAT_EXTENSIBLE) {
        if (size < 40 || body + 40 > u8.length) throw new Error('This WAV file has a broken extended format chunk.')
        fmt.format = view.getUint16(body + 24, true) // the first two bytes of the sub-format GUID
      }
      if (data) break
    }
    const next = body + size + (size & 1) // chunks are padded to an even size
    if (next <= p) break
    p = next
  }
  if (!fmt) throw new Error('This WAV file has no format chunk, so it cannot be read.')
  if (!data) throw new Error('This WAV file has no sound data in it.')

  const { format, channels, sampleRate, bits } = fmt
  if (format !== FORMAT_PCM && format !== FORMAT_FLOAT) {
    const name = NAMES[format] ? ` (${NAMES[format]})` : ''
    throw new Error(`This WAV file is compressed${name}, which the app cannot read. Upload it as an MP3 or a plain PCM WAV instead.`)
  }
  if (channels < 1) throw new Error('This WAV file says it has no channels.')
  if (!(sampleRate >= 1)) throw new Error('This WAV file says its sample rate is 0.')
  const isFloat = format === FORMAT_FLOAT
  if (isFloat ? bits !== 32 && bits !== 64 : ![8, 16, 24, 32].includes(bits)) {
    throw new Error(`This WAV file uses ${bits}-bit ${isFloat ? 'float' : 'whole-number'} samples, which the app cannot read.`)
  }
  const bps = bits / 8
  const block = fmt.blockAlign >= bps * channels ? fmt.blockAlign : bps * channels
  const frames = Math.floor(data.size / block)
  const out = new Float32Array(frames)
  const scale = 1 / channels
  const base = data.at

  if (isFloat && bits === 32) {
    for (let f = 0, o = base; f < frames; f++, o += block) {
      let s = 0
      for (let c = 0; c < channels; c++) s += view.getFloat32(o + c * 4, true)
      out[f] = s * scale
    }
  } else if (isFloat) {
    for (let f = 0, o = base; f < frames; f++, o += block) {
      let s = 0
      for (let c = 0; c < channels; c++) s += view.getFloat64(o + c * 8, true)
      out[f] = s * scale
    }
  } else if (bits === 8) {
    for (let f = 0, o = base; f < frames; f++, o += block) {
      let s = 0
      for (let c = 0; c < channels; c++) s += u8[o + c] - 128
      out[f] = (s * scale) / 128
    }
  } else if (bits === 16) {
    for (let f = 0, o = base; f < frames; f++, o += block) {
      let s = 0
      for (let c = 0; c < channels; c++) s += view.getInt16(o + c * 2, true)
      out[f] = (s * scale) / 32768
    }
  } else if (bits === 24) {
    for (let f = 0, o = base; f < frames; f++, o += block) {
      let s = 0
      for (let c = 0; c < channels; c++) {
        const k = o + c * 3
        s += ((u8[k] | (u8[k + 1] << 8) | (u8[k + 2] << 16)) << 8) >> 8 // sign-extend 24 bits
      }
      out[f] = (s * scale) / 8388608
    }
  } else {
    for (let f = 0, o = base; f < frames; f++, o += block) {
      let s = 0
      for (let c = 0; c < channels; c++) s += view.getInt32(o + c * 4, true)
      out[f] = (s * scale) / 2147483648
    }
  }
  // A float file can hold NaN or Infinity; the app never passes those on.
  if (isFloat) for (let i = 0; i < frames; i++) if (!Number.isFinite(out[i])) out[i] = 0

  return { samples: out, sampleRate, channels, bits, float: isFloat, duration: frames / sampleRate }
}

// ---------------------------------------------------------------------------
// Resample: band-limited interpolation (J. O. Smith's method). The kernel is a
// Kaiser-windowed sinc, tabulated finely once per (ratio, quality) and read with
// linear interpolation, so any ratio works (44.1 <-> 48 kHz, 22.05, 8 kHz, odd rates).

const ZEROS = 24          // zero crossings of the sinc on each side
const ROLLOFF = 0.96      // cutoff as a share of the lower Nyquist, so the window's edge stays out of the band
const KAISER_BETA = 8.6   // about -90 dB stopband
const DENSITY = 512       // table points per zero crossing
const KERNELS = new Map() // a cache of constants: the same input always gives the same output

function besselI0(x) {
  let sum = 1
  let term = 1
  const q = (x * x) / 4
  for (let k = 1; k < 64; k++) {
    term *= q / (k * k)
    sum += term
    if (term < sum * 1e-17) break
  }
  return sum
}

function kernel() {
  let k = KERNELS.get('k')
  if (k) return k
  const n = ZEROS * DENSITY
  const table = new Float64Array(n + 2)
  const i0b = besselI0(KAISER_BETA)
  for (let j = 0; j <= n; j++) {
    const x = j / DENSITY // in zero crossings
    const r = x / ZEROS
    const w = besselI0(KAISER_BETA * Math.sqrt(Math.max(0, 1 - r * r))) / i0b
    table[j] = (j === 0 ? 1 : Math.sin(Math.PI * x) / (Math.PI * x)) * w
  }
  table[n + 1] = 0
  k = table
  KERNELS.set('k', k)
  return k
}

/**
 * Converts `samples` from `from` Hz to `to` Hz. The length in seconds is kept
 * (round(n * to / from) samples). Going down, everything above the new Nyquist
 * is filtered out first, so nothing folds back as a whistle.
 */
export function resample(samples, from, to) {
  if (!samples || typeof samples.length !== 'number') throw new Error('resample needs the samples as an array of numbers.')
  for (const [name, v] of [['from', from], ['to', to]]) {
    if (!Number.isFinite(v) || v < 1 || v > 768000) throw new Error(`resample: "${name}" must be a sample rate from 1 to 768000 Hz (got ${JSON.stringify(v)}).`)
  }
  const n = samples.length
  if (from === to) return Float32Array.from(samples)
  const outLen = Math.round((n * to) / from)
  const out = new Float32Array(outLen)
  if (!n || !outLen) return out

  const table = kernel()
  const ratio = to / from
  const cutoff = ROLLOFF * Math.min(1, ratio)  // in cycles per input sample, relative to the input Nyquist
  const reach = ZEROS / cutoff                  // kernel half-width in input samples
  const step = cutoff * DENSITY                 // table points per input sample
  const last = table.length - 2
  const x = samples
  for (let i = 0; i < outLen; i++) {
    const t = i / ratio
    const lo = Math.max(0, Math.ceil(t - reach))
    const hi = Math.min(n - 1, Math.floor(t + reach))
    let acc = 0
    for (let k = lo; k <= hi; k++) {
      const pos = Math.abs(t - k) * step
      const j = pos | 0
      if (j >= last) continue
      const f = pos - j
      acc += x[k] * (table[j] + (table[j + 1] - table[j]) * f)
    }
    out[i] = acc * cutoff
  }
  return out
}

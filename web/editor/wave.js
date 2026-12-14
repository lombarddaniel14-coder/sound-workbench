// The waveform editor (CONTRACT-2.md, "Waveform editor"). Owner: agent wave-ui.
//
//   import { mount } from './editor/wave.js'
//   const wave = mount(el, { store, audio, api, kit })   // -> { destroy, zoomIn, zoomOut, fit, act }
//
// Shows store.render().mix: a crisp min/max + RMS waveform (cached per render, drawn per
// device pixel), a time ruler, an optional spectrogram (store view.spectrogram, computed in
// a Worker), zoom and scroll (store view.pxPerSec / view.scroll, scroll = SECONDS at the left
// edge), the playhead, drag-to-select with draggable edges, and a floating toolbar that adds
// master effect steps for the selected part through store.edit. No LLM, no network.

const SR = 44100
const MIN_PPS = 20
const MAX_PPS = 20000
const DRAG_PX = 3
const ZOOM_STEP = 1.6

// ------------------------------------------------------------------ icons ----
const svg = (body, vb = '0 0 20 20') =>
  `<svg viewBox="${vb}" aria-hidden="true" focusable="false">${body}</svg>`
const S = 'fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"'
const SPEAKER = '<path d="M2.8 7.6h2.9l3.9-3.3v11.4l-3.9-3.3H2.8z" fill="currentColor" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"/>'
const ICON = {
  play: svg('<path d="M6 3.8v12.4l10-6.2z" fill="currentColor" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round"/>'),
  stop: svg('<rect x="4.8" y="4.8" width="10.4" height="10.4" rx="2.2" fill="currentColor"/>'),
  cut: svg(`<circle cx="5.6" cy="14.6" r="2.6" ${S}/><circle cx="14.4" cy="14.6" r="2.6" ${S}/><path d="M7.4 12.7L15 3.2M12.6 12.7L5 3.2" ${S}/>`),
  keep: svg(`<path d="M5.8 2.6v11.6h11.6M2.6 5.8h11.6v11.6" ${S}/>`),
  mute: svg(`${SPEAKER}<path d="M12.6 7.6l4.8 4.8M17.4 7.6l-4.8 4.8" ${S}/>`),
  fadeIn: svg(`<path d="M2.6 16.4L11.4 4.6h6" ${S}/><path d="M2.6 16.4h14.8" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" opacity=".45"/>`),
  fadeOut: svg(`<path d="M2.6 4.6h6l8.8 11.8" ${S}/><path d="M2.6 16.4h14.8" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" opacity=".45"/>`),
  reverse: svg(`<path d="M3.4 6.6h12.2M12.4 3.4l3.2 3.2-3.2 3.2M16.6 13.4H4.4M7.6 10.2l-3.2 3.2 3.2 3.2" ${S}/>`),
  louder: svg(`${SPEAKER}<path d="M12.6 10h5M15.1 7.5v5" ${S}/>`),
  quieter: svg(`${SPEAKER}<path d="M12.6 10h5" ${S}/>`),
  effect: svg('<path d="M8.2 2.6l1.6 4.3 4.3 1.6-4.3 1.6-1.6 4.3-1.6-4.3-4.3-1.6 4.3-1.6z" fill="currentColor" stroke="currentColor" stroke-width="1.2" stroke-linejoin="round"/><path d="M15.4 11.6v6M12.4 14.6h6" ' + S + '/>'),
  minus: svg(`<path d="M4.5 10h11" ${S} stroke-width="2.6"/>`),
  plus: svg(`<path d="M10 4.5v11M4.5 10h11" ${S} stroke-width="2.6"/>`),
  fit: svg(`<path d="M2.8 6.6V3.4h3.4M17.2 6.6V3.4h-3.4M2.8 13.4v3.2h3.4M17.2 13.4v3.2h-3.4" ${S}/><path d="M6 10h8" ${S}/>`),
  drag: svg(`<path d="M3 10h14M3 10l2.8-2.8M3 10l2.8 2.8M17 10l-2.8-2.8M17 10l-2.8 2.8" ${S}/><path d="M10 4.5v11" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-dasharray="1.5 2.6"/>`),
  warn: svg('<path d="M10 4v7" fill="none" stroke="currentColor" stroke-width="2.8" stroke-linecap="round"/><circle cx="10" cy="15" r="1.7" fill="currentColor"/>'),
  scissors: svg(`<circle cx="5.6" cy="14.6" r="2.4" ${S} stroke-width="2"/><circle cx="14.4" cy="14.6" r="2.4" ${S} stroke-width="2"/><path d="M7.3 12.8L15 3.2M12.7 12.8L5 3.2" ${S} stroke-width="2"/>`),
}

// The toolbar. `type` = the kit/fx step it appends to the master chain.
const ACTIONS = [
  { id: 'play', label: 'Play part', icon: 'play', title: 'Hear just this part' },
  { id: 'cut', label: 'Cut', icon: 'cut', type: 'cut', title: 'Remove this part. The rest closes up the gap. (Delete)' },
  { id: 'keep', label: 'Keep only', icon: 'keep', type: 'trim', title: 'Keep this part and drop everything around it' },
  { id: 'mute', label: 'Mute part', icon: 'mute', type: 'silence', title: 'Make this part silent. The length stays the same.' },
  { id: 'fadeIn', label: 'Fade in', icon: 'fadeIn', type: 'fadeIn', title: 'Let this part rise in from silence' },
  { id: 'fadeOut', label: 'Fade out', icon: 'fadeOut', type: 'fadeOut', title: 'Let this part die away to silence' },
  { id: 'reverse', label: 'Reverse', icon: 'reverse', type: 'reverse', title: 'Play this part backwards' },
  { id: 'louder', label: 'Louder', icon: 'louder', type: 'gain', db: 3, title: 'Turn this part up by 3 dB' },
  { id: 'quieter', label: 'Quieter', icon: 'quieter', type: 'gain', db: -3, title: 'Turn this part down by 3 dB' },
  { id: 'effect', label: 'Effect', icon: 'effect', title: 'Add any effect (echo, reverb, pitch, filter...) to just this part' },
]
const EDIT_LABEL = { cut: 'Cut part', trim: 'Keep only part', silence: 'Mute part', fadeIn: 'Fade in', fadeOut: 'Fade out', reverse: 'Reverse part' }

// Loudness tiers by the names the sound header's Loudness menu uses (kit/language.js TIERS gives the dB).
const TIER_UI = { big: 'Big moment', small: 'Smaller moment', notice: 'Notice', tap: 'Tap or click' }

// A drag that ends this close to either end of the sound snaps to it, so Cut leaves no sliver.
const SNAP_PX = 6

// Why the mix is silent, in words (see silentCause).
const SILENT_MSG = {
  empty: 'Nothing to hear yet. Add notes, a generator or an audio file as a layer.',
  missing: "Its audio file didn't load. It will retry when the server answers.",
  silent: "It's silent: an effect or the layer volumes mute it.",
  gone: "It's empty: an edit cut all of it. Undo (Ctrl+Z) brings it back.",
}
const MISSING_SHOW_MS = 700 // a file still loading is not a failure yet
const RETRY_FIRST_MS = 2000
const RETRY_MAX_MS = 10000

// Band colours per effect group (kit/fx GROUPS).
const GROUP_COLOR = {
  Level: '#ffc93c', Edit: '#ef7455', 'Pitch & time': '#b79cf0', Tone: '#9ee85f', Space: '#77c8e8', Colour: '#f59ac0',
}

// Spectrogram palette: a warm magma, dark wood to gold to cream.
const PALETTE = [
  [0.00, [18, 9, 5]], [0.14, [44, 17, 12]], [0.30, [88, 26, 24]], [0.47, [150, 48, 24]],
  [0.63, [207, 90, 26]], [0.78, [244, 152, 42]], [0.90, [255, 204, 82]], [1.00, [255, 246, 222]],
]

const clamp = (v, a, b) => Math.min(b, Math.max(a, v))
const round4 = (v) => Math.round(v * 10000) / 10000
const reducedMotion = () => typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches

/** "0.25" / "1.250" / "12.5" seconds, decimals by zoom. */
function fmtTime(t, pps = 400) {
  const d = pps >= 3000 ? 3 : 2
  return (Math.max(0, t) || 0).toFixed(d)
}

function lut() {
  const out = new Uint8Array(256 * 3)
  for (let i = 0; i < 256; i++) {
    const v = i / 255
    let k = 0
    while (k < PALETTE.length - 2 && v > PALETTE[k + 1][0]) k++
    const [a, ca] = PALETTE[k]
    const [b, cb] = PALETTE[k + 1]
    const t = clamp((v - a) / (b - a), 0, 1)
    const s = t * t * (3 - 2 * t)
    for (let c = 0; c < 3; c++) out[i * 3 + c] = Math.round(ca[c] + (cb[c] - ca[c]) * s)
  }
  return out
}

// ------------------------------------------------------------- peaks --------
// A min / max / sum-of-squares pyramid: level 0 = blocks of 16 samples, each level 4x.
const BASE = 16

function buildPeaks(x) {
  const levels = []
  let size = BASE
  let n = Math.ceil(x.length / size)
  let mn = new Float32Array(n)
  let mx = new Float32Array(n)
  let sq = new Float32Array(n)
  let peak = 0
  for (let b = 0; b < n; b++) {
    const i0 = b * size
    const i1 = Math.min(x.length, i0 + size)
    let lo = Infinity
    let hi = -Infinity
    let s = 0
    for (let i = i0; i < i1; i++) {
      const v = x[i]
      if (v < lo) lo = v
      if (v > hi) hi = v
      s += v * v
    }
    mn[b] = lo
    mx[b] = hi
    sq[b] = s
    const a = Math.max(Math.abs(lo), Math.abs(hi))
    if (a > peak) peak = a
  }
  levels.push({ size, mn, mx, sq })
  while (n > 4) {
    const m = Math.ceil(n / 4)
    const mn2 = new Float32Array(m)
    const mx2 = new Float32Array(m)
    const sq2 = new Float32Array(m)
    for (let b = 0; b < m; b++) {
      let lo = Infinity
      let hi = -Infinity
      let s = 0
      for (let j = b * 4, e = Math.min(n, j + 4); j < e; j++) {
        if (mn[j] < lo) lo = mn[j]
        if (mx[j] > hi) hi = mx[j]
        s += sq[j]
      }
      mn2[b] = lo
      mx2[b] = hi
      sq2[b] = s
    }
    size *= 4
    n = m
    mn = mn2
    mx = mx2
    sq = sq2
    levels.push({ size, mn, mx, sq })
  }
  return { levels, peak, length: x.length }
}

// lo, hi, rms of samples [i0, i1) into `out` (reused); false when the range is empty.
function stats(pk, x, i0, i1, out) {
  i0 = Math.max(0, i0)
  i1 = Math.min(x.length, i1)
  const n = i1 - i0
  if (n <= 0) return false
  let lo = Infinity
  let hi = -Infinity
  let s = 0
  let cnt = 0
  if (n < BASE * 4) {
    for (let i = i0; i < i1; i++) {
      const v = x[i]
      if (v < lo) lo = v
      if (v > hi) hi = v
      s += v * v
    }
    cnt = n
  } else {
    let L = 0
    while (L + 1 < pk.levels.length && pk.levels[L + 1].size * 4 <= n) L++
    const { size, mn, mx, sq } = pk.levels[L]
    // whole blocks inside the range, raw samples at the ragged ends
    const b0 = Math.ceil(i0 / size)
    const b1 = Math.floor(i1 / size)
    for (let i = i0, e = Math.min(i1, b0 * size); i < e; i++) {
      const v = x[i]
      if (v < lo) lo = v
      if (v > hi) hi = v
      s += v * v
    }
    for (let b = b0; b < b1; b++) {
      if (mn[b] < lo) lo = mn[b]
      if (mx[b] > hi) hi = mx[b]
      s += sq[b]
    }
    for (let i = Math.max(i0, b1 * size); i < i1; i++) {
      const v = x[i]
      if (v < lo) lo = v
      if (v > hi) hi = v
      s += v * v
    }
    cnt = n
  }
  out.lo = lo
  out.hi = hi
  out.rms = Math.sqrt(s / cnt)
  return true
}

// ---------------------------------------------------------- spectrogram ----
// Both functions are closure-free: they run in the Worker (stringified) and, if a
// Worker cannot start, on the main thread in small chunks.

/** dB magnitude of frames [k0, k1) into db (rows x frames, row 0 = highest pitch). */
function specFrames(x, sr, N, hop, rows, fmin, fmax, k0, k1, frames, db) {
  const half = N >> 1
  const win = new Float32Array(N)
  let wsum = 0
  for (let i = 0; i < N; i++) { win[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (N - 1)); wsum += win[i] }
  const bits = Math.round(Math.log2(N))
  const rev = new Uint32Array(N)
  for (let i = 0; i < N; i++) {
    let r = 0
    for (let b = 0; b < bits; b++) r |= ((i >> b) & 1) << (bits - 1 - b)
    rev[i] = r
  }
  const cs = new Float64Array(half)
  const sn = new Float64Array(half)
  for (let i = 0; i < half; i++) { cs[i] = Math.cos((2 * Math.PI * i) / N); sn[i] = -Math.sin((2 * Math.PI * i) / N) }
  const top = Math.min(fmax, sr / 2)
  const rb0 = new Float32Array(rows)
  const rb1 = new Float32Array(rows)
  const rbc = new Float32Array(rows)
  const fAt = (r) => fmin * Math.pow(top / fmin, (rows - 1 - r) / (rows - 1))
  for (let r = 0; r < rows; r++) {
    rbc[r] = (fAt(r) / sr) * N
    rb0[r] = (fAt(r + 0.5) / sr) * N
    rb1[r] = (fAt(r - 0.5) / sr) * N
  }
  const re = new Float64Array(N)
  const im = new Float64Array(N)
  const mag = new Float32Array(half + 1)
  const scale = 2 / wsum
  for (let k = k0; k < k1; k++) {
    const c = k * hop - half
    for (let i = 0; i < N; i++) {
      const j = c + i
      re[rev[i]] = j >= 0 && j < x.length ? x[j] * win[i] : 0
      im[rev[i]] = 0
    }
    for (let size = 2; size <= N; size <<= 1) {
      const h = size >> 1
      const step = N / size
      for (let s = 0; s < N; s += size) {
        for (let j = 0; j < h; j++) {
          const wr = cs[j * step]
          const wi = sn[j * step]
          const a = s + j
          const b = a + h
          const tr = re[b] * wr - im[b] * wi
          const ti = re[b] * wi + im[b] * wr
          re[b] = re[a] - tr
          im[b] = im[a] - ti
          re[a] += tr
          im[a] += ti
        }
      }
    }
    for (let b = 0; b <= half; b++) mag[b] = Math.sqrt(re[b] * re[b] + im[b] * im[b]) * scale
    for (let r = 0; r < rows; r++) {
      let m
      const lo = rb0[r]
      const hi = rb1[r]
      if (hi - lo < 1.5) {
        const p = Math.min(half - 1, Math.max(0, rbc[r]))
        const i = Math.floor(p)
        const f = p - i
        m = mag[i] * (1 - f) + mag[i + 1] * f
      } else {
        m = 0
        for (let b = Math.max(0, Math.floor(lo)), e = Math.min(half, Math.ceil(hi)); b <= e; b++) if (mag[b] > m) m = mag[b]
      }
      db[r * frames + k] = 20 * Math.log10(m + 1e-9)
    }
  }
}

/** Colour a dB grid with the palette; auto-ranged to the loudest 72 dB. */
function specColor(db, frames, rows, pal) {
  let top = -200
  for (let i = 0; i < db.length; i++) if (db[i] > top) top = db[i]
  top = Math.max(top, -50)
  const floor = top - 72
  const data = new Uint8ClampedArray(frames * rows * 4)
  for (let i = 0, n = frames * rows; i < n; i++) {
    let v = (db[i] - floor) / 72
    v = v < 0 ? 0 : v > 1 ? 1 : v
    const c = Math.round(v * 255) * 3
    const o = i * 4
    data[o] = pal[c]
    data[o + 1] = pal[c + 1]
    data[o + 2] = pal[c + 2]
    data[o + 3] = 255
  }
  return data
}

const SPEC = { N: 1024, rows: 192, fmin: 40, fmax: 20000, maxFrames: 3000 }
// short sounds need sharp timing, longer ones sharper pitch
const fftFor = (len) => (len >= SR * 1.2 ? 2048 : 1024)
const hopFor = (len) => {
  let hop = 64
  while (len / hop > SPEC.maxFrames) hop *= 2
  return hop
}

const WORKER_SRC = `${specFrames.toString()}
${specColor.toString()}
self.onmessage = (e) => {
  const { id, samples, sr, N, hop, rows, fmin, fmax, pal } = e.data
  const frames = Math.max(1, Math.ceil(samples.length / hop))
  const db = new Float32Array(frames * rows)
  specFrames(samples, sr, N, hop, rows, fmin, fmax, 0, frames, frames, db)
  const data = specColor(db, frames, rows, pal)
  self.postMessage({ id, width: frames, height: rows, hop, data }, [data.buffer])
}`

// ---------------------------------------------------------------- bands -----
// Where each master step with a region sits on the displayed mix: its region is in the
// time frame of the chain at that step, so later cuts, trims and inserted silence move it.
function mapThrough(op, a, b) {
  if (!op || op.on === false || op.from == null || op.to == null) {
    if (op && op.on !== false && op.type === 'insertSilence' && op.from != null) {
      const L = Number((op.params || {}).length ?? (op.params || {}).seconds ?? 0) || 0
      const f = (t) => (t >= op.from ? t + L : t)
      return [f(a), f(b)]
    }
    return [a, b]
  }
  const ca = Number(op.from)
  const cb = Number(op.to)
  if (op.type === 'cut') {
    const f = (t) => (t < ca ? t : t < cb ? ca : t - (cb - ca))
    return [f(a), f(b)]
  }
  if (op.type === 'trim') {
    const f = (t) => clamp(t, ca, cb) - ca
    return [f(a), f(b)]
  }
  if (op.type === 'insertSilence') {
    const L = Number((op.params || {}).length ?? (op.params || {}).seconds ?? 0) || 0
    const f = (t) => (t >= ca ? t + L : t)
    return [f(a), f(b)]
  }
  if (op.type === 'reverse') {
    const f = (t) => (t >= ca && t <= cb ? ca + cb - t : t)
    const x = f(a)
    const y = f(b)
    return [Math.min(x, y), Math.max(x, y)]
  }
  return [a, b]
}

function bandsOf(sound, OPS) {
  const ops = (sound && sound.fx) || []
  const out = []
  ops.forEach((op, i) => {
    if (!op || (op.from == null && op.to == null)) return
    if (op.type === 'trim') return // keep only: the whole result is its region
    let a = Number(op.from) || 0
    let b = op.to == null ? Infinity : Number(op.to)
    const marker = op.type === 'cut'
    if (marker) b = a
    for (let j = i + 1; j < ops.length; j++) [a, b] = mapThrough(ops[j], a, b)
    if (!marker && !(b > a)) return
    const d = OPS[op.type]
    out.push({ op, a, b, marker, name: d ? d.name : op.type, group: d ? d.group : 'Edit', index: i })
  })
  return out
}

// ------------------------------------------------------------------ mount ---
let lastFitted = null // survives remounts: a sound is auto-fitted once, when it is first shown

export function mount(el, ctx) {
  const { store, audio, kit } = ctx
  const OPS = (kit && kit.fx && kit.fx.OPS) || {}

  // ---- DOM
  const root = document.createElement('div')
  root.className = 'wv'
  root.dataset.empty = 'true'
  root.dataset.layout = 'side'
  root.innerHTML = `
<div class="wv-title"><h3>Mix</h3><span class="wv-sub">Every layer mixed, then the master effects</span></div>
<div class="wv-side">
  <div class="wv-read">
    <div class="wv-tile wv-tile-len"><span class="wv-k">Length</span><span class="wv-v"><b class="wv-num" data-r="len">0.00</b><i>s</i></span></div>
    <div class="wv-tile wv-tile-ph"><span class="wv-k">Playhead</span><span class="wv-v"><b class="wv-num" data-r="ph">0.00</b><i>s</i></span></div>
    <div class="wv-tile wv-tile-sel" data-on="false" aria-live="polite">
      <span class="wv-k">Part</span>
      <span class="wv-long"><b class="wv-num" data-r="dur">0.00</b><i>s long</i></span>
      <span class="wv-v wv-v-sel"><b class="wv-num" data-r="from">0.00</b><i class="wv-dash">–</i><b class="wv-num" data-r="to">0.00</b><i>s</i></span>
      <span class="wv-v wv-v-none">None picked</span>
    </div>
  </div>
  <div class="wv-ctrl">
    <button type="button" class="wv-switch" role="switch" aria-checked="false" title="Show where the sound's energy sits, low to high (a spectrogram)"><span class="wv-track" aria-hidden="true"><span class="wv-knob"></span></span><span>Frequencies</span></button>
    <div class="wv-zoom" role="group" aria-label="Zoom">
      <button type="button" data-z="out" aria-label="Zoom out" title="Zoom out (−)">${ICON.minus}</button>
      <button type="button" data-z="fit" title="Show the whole sound (0)">${ICON.fit}<span>Fit</span></button>
      <button type="button" data-z="in" aria-label="Zoom in" title="Zoom in (+)">${ICON.plus}</button>
    </div>
  </div>
</div>
<div class="wv-tbrow">
  <p class="wv-hint">${ICON.drag}<span>Drag across the sound to pick a part. Double-click picks all of it.</span></p>
  <div class="wv-tb" role="toolbar" aria-label="Edit the picked part" data-show="false" inert>
    <span class="wv-caret" aria-hidden="true"></span>
    ${ACTIONS.map((a) => `<button type="button" class="wv-act" data-act="${a.id}" title="${a.title}" aria-label="${a.label}"><span class="wv-ic">${ICON[a.icon]}</span><span class="wv-lb">${a.label}</span></button>`).join('')}
  </div>
</div>
<div class="wv-stage">
  <p class="wv-err" role="status" hidden></p>
  <canvas class="wv-ruler" aria-hidden="true"></canvas>
  <div class="wv-lane" tabindex="0" role="application" aria-label="Waveform. Drag to pick a part, double-click to pick all, plus and minus to zoom.">
    <canvas class="wv-wave" aria-hidden="true"></canvas>
    <canvas class="wv-spec" aria-hidden="true"></canvas>
    <div class="wv-hz" aria-hidden="true"></div>
    <div class="wv-dim wv-dim-l" aria-hidden="true"></div>
    <div class="wv-dim wv-dim-r" aria-hidden="true"></div>
    <div class="wv-bands"></div>
    <div class="wv-sel" hidden><span class="wv-edge wv-edge-l" title="Drag to move the start"></span><span class="wv-edge wv-edge-r" title="Drag to move the end"></span></div>
    <div class="wv-hover" hidden><span class="wv-bubble"></span></div>
    <p class="wv-msg" hidden></p>
  </div>
  <div class="wv-ph" aria-hidden="true"><span class="wv-ph-head"></span></div>
</div>
<div class="wv-over" title="The whole sound. Drag the window to move around.">
  <canvas aria-hidden="true"></canvas>
  <div class="wv-over-sel" hidden></div>
  <div class="wv-win"></div>
  <div class="wv-over-ph"></div>
</div>
<div class="wv-empty">
  <div class="wv-empty-art" aria-hidden="true">${svg('<path d="M6 40h8l4-14 6 30 6-44 6 52 6-38 6 22 5-8h9" fill="none" stroke="currentColor" stroke-width="4" stroke-linecap="round" stroke-linejoin="round"/><path d="M78 10l2.2 5.8 5.8 2.2-5.8 2.2L78 26l-2.2-5.8-5.8-2.2 5.8-2.2z" fill="#ffc93c" stroke="#2e1a0c" stroke-width="2" stroke-linejoin="round"/>', '0 0 92 80')}</div>
  <h3>Open a sound to shape it</h3>
  <p>Pick one from the library, drop in an audio file, or make a new one from scratch. Its waveform lands here, ready to cut, fade and dress up with effects.</p>
</div>`
  el.appendChild(root)

  const $ = (s) => root.querySelector(s)
  const els = {
    side: $('.wv-side'), err: $('.wv-err'), sw: $('.wv-switch'),
    len: $('[data-r="len"]'), selTile: $('.wv-tile-sel'), from: $('[data-r="from"]'), to: $('[data-r="to"]'),
    dur: $('[data-r="dur"]'), ph: $('[data-r="ph"]'),
    tbrow: $('.wv-tbrow'), hint: $('.wv-hint'), tb: $('.wv-tb'), caret: $('.wv-caret'),
    stage: $('.wv-stage'), ruler: $('.wv-ruler'), lane: $('.wv-lane'), wave: $('.wv-wave'), spec: $('.wv-spec'),
    hz: $('.wv-hz'), dimL: $('.wv-dim-l'), dimR: $('.wv-dim-r'), bands: $('.wv-bands'),
    sel: $('.wv-sel'), hover: $('.wv-hover'), bubble: $('.wv-bubble'), msg: $('.wv-msg'),
    phLine: $('.wv-ph'), over: $('.wv-over'), overCv: $('.wv-over canvas'), overSel: $('.wv-over-sel'),
    win: $('.wv-win'), overPh: $('.wv-over-ph'),
  }
  const actBtn = Object.fromEntries([...root.querySelectorAll('.wv-act')].map((b) => [b.dataset.act, b]))

  // ---- state local to this view
  let destroyed = false
  let C = {} // resolved colours
  let laneW = 0
  let laneH = 0
  let dpr = window.devicePixelRatio || 1
  let mix = null // Float32Array being shown
  let peaks = null
  let dur = 0
  let dg = 1 // display gain (fixed per sound, shrinks only when the sound outgrows it)
  let dgFor = null
  let bands = []
  let drag = null
  let hoverX = null
  let anim = 0
  let playingPart = false
  let spec = { forMix: null, img: null, hop: 0, frames: 0, busy: false, wantFor: null, timer: 0, id: 0 }
  let worker = null
  let workerUrl = null
  let workerFailed = false
  const pal = lut()
  const tmp = { lo: 0, hi: 0, rms: 0 }

  // ---- colours (CSS custom properties may hold light-dark(); a probe resolves them)
  const probe = document.createElement('span')
  probe.style.display = 'none'
  root.appendChild(probe)
  function col(expr, fb) {
    probe.style.color = fb
    probe.style.color = expr
    return getComputedStyle(probe).color
  }
  function readColors() {
    C = {
      peak: col('var(--wv-peak)', '#b98a58'),
      rms: col('var(--wv-rms)', '#5e3413'),
      selBg: col('var(--wv-sel-bg)', 'rgba(255,201,60,.5)'),
      selPeak: col('var(--wv-sel-peak)', '#7a4416'),
      selRms: col('var(--wv-sel-rms)', '#2e1a0c'),
      center: col('var(--wv-center)', 'rgba(94,52,19,.35)'),
      grid: col('var(--wv-grid)', 'rgba(94,52,19,.10)'),
      past: col('var(--wv-past)', 'rgba(46,26,12,.06)'),
      tick: col('var(--wv-tick)', '#7a5533'),
      tickText: col('var(--wv-tick-text)', '#7a5533'),
      selRuler: col('var(--wv-sel-ruler)', '#ffc93c'),
      over: col('var(--wv-over-wave)', '#a07345'),
      clip: col('var(--wv-clip)', '#e2452b'),
      font: getComputedStyle(root).getPropertyValue('--wv-font').trim() || 'Nunito, "Segoe UI", system-ui, sans-serif',
    }
  }
  readColors()
  const mq = typeof matchMedia === 'function' ? matchMedia('(prefers-color-scheme: dark)') : null
  const onScheme = () => { readColors(); queue('all') }
  if (mq && mq.addEventListener) mq.addEventListener('change', onScheme)

  // ---- view helpers
  const st = () => store.get()
  const view = () => st().view || { pxPerSec: 400, scroll: 0, spectrogram: false }
  const pps = () => clamp(Number(view().pxPerSec) || 400, MIN_PPS, MAX_PPS)
  const maxScroll = (p = pps()) => Math.max(0, dur - laneW / p)
  const scroll = (p = pps()) => clamp(Number(view().scroll) || 0, 0, maxScroll(p))
  const timeAt = (x) => scroll() + x / pps()
  const xAt = (t) => (t - scroll()) * pps()
  const selection = () => {
    const s = st().selection
    if (!s || !(s.to > s.from)) return null
    return s
  }
  const hasSound = () => Boolean(st().sound) && dur > 0

  function setView(patch) {
    store.set({ view: { ...view(), ...patch } })
  }
  function setScroll(s, p = pps()) {
    if (anim) stopAnim()
    setView({ scroll: round4(clamp(s, 0, maxScroll(p))) })
  }
  function capture(node, id) {
    try { node.setPointerCapture(id) } catch { /* the pointer is already gone */ }
  }

  // ---- frame scheduler
  let dirty = new Set()
  let raf = 0
  function queue(...flags) {
    for (const f of flags) dirty.add(f)
    if (!raf && !destroyed) raf = requestAnimationFrame(frame)
  }
  function frame() {
    raf = 0
    if (destroyed) return
    const d = dirty
    dirty = new Set()
    const all = d.has('all')
    if (all) readColors() // the stylesheet may have arrived after mount
    if (all || d.has('data')) syncData()
    if (all || d.has('wave')) drawWave()
    if (all || d.has('ruler')) drawRuler()
    if (all || d.has('spec')) drawSpec()
    if (all || d.has('over')) drawOverview()
    if (all || d.has('dom')) placeDom()
    if (all || d.has('read')) readout()
    if (all || d.has('ph')) placePlayhead()
  }

  // ---- data: the render being shown
  function syncData() {
    const s = st().sound
    const r = s ? store.render() : null
    root.dataset.empty = s ? 'false' : 'true'
    const next = r && r.mix ? r.mix : null
    if (next !== mix) {
      const oldDur = dur
      const oldId = dgFor
      // a view that showed the whole sound keeps showing all of it when the length changes
      const keepFit = oldDur > 0 && isFitted(oldDur) && !drag
      mix = next
      peaks = mix && mix.length ? buildPeaks(mix) : null
      dur = mix ? mix.length / SR : 0
      if (peaks) {
        if (dgFor !== st().soundId || dg == null) {
          dgFor = st().soundId
          dg = peaks.peak > 1e-4 ? clamp(0.86 / peaks.peak, 1, 6) : 1
        } else if (peaks.peak * dg > 0.97) {
          dg = Math.max(1, 0.94 / peaks.peak)
        }
      }
      requestSpec()
      if (keepFit && dur > 0 && Math.abs(dur - oldDur) > 1e-6 && oldId === st().soundId && lastFitted === st().soundId) {
        fit(Math.abs(dur - oldDur) / oldDur > 0.08)
      }
    }
    bands = s ? bandsOf(s, OPS) : []
    renderBands()
    // messages over the lane
    const err = r && r.error
    els.err.hidden = !err
    if (err) {
      els.err.innerHTML = `${ICON.warn}<span>This edit did not work: ${esc(err)}</span>`
      els.err.title = `This edit did not work: ${err}`
    }
    const silent = s && (!mix || !mix.length || (peaks && peaks.peak < 1e-5))
    setSilent(silent ? silentCause(s) : null)
    // a sound shown for the first time fits the window
    if (s && laneW > 0 && dur > 0 && lastFitted !== st().soundId) {
      lastFitted = st().soundId
      fit(false)
    }
    updateButtons()
  }

  // The shown render (mix, peaks, dur, bands) is refreshed once a frame. A caller that opens or
  // edits a sound and acts in the same tick (a demo script, a global shortcut) would otherwise
  // see the old length, 0 before the first frame. Bring it up to date now when it is stale.
  function freshen() {
    if (destroyed) return
    const s = st().sound
    const r = s ? store.render() : null
    if ((r && r.mix ? r.mix : null) === mix) return
    syncData()
    queue('wave', 'ruler', 'spec', 'over', 'dom', 'read', 'ph')
  }

  const esc = (t) => String(t).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c])

  // ---- why a sound is silent, and the message over the lane
  // 'missing': a layer you hear is an audio file that is not loaded (the server was down, or it
  // is still loading); 'empty': nothing that could make a sound (no layers, no notes); 'gone': an
  // edit cut all of it; 'silent': there is content, but a mute, a volume or an effect silences it.
  function silentCause(s) {
    const layers = (s && s.layers) || []
    const anySolo = layers.some((l) => l && l.solo)
    const heard = layers.filter((l) => l && (anySolo ? l.solo : !l.mute))
    const has = typeof store.getAudio === 'function'
    if (has && heard.some((l) => l.kind === 'audio' && l.audio && l.audio.file && !store.getAudio(s.project, l.audio.file))) return 'missing'
    const content = layers.some((l) => l && (
      l.kind === 'gen' || (l.kind === 'audio' && l.audio && l.audio.file) || (l.kind === 'notes' && Array.isArray(l.notes) && l.notes.length)))
    if (!content) return 'empty'
    if (mix && !mix.length) return 'gone'
    return 'silent'
  }

  let cause = null
  let msgTimer = 0
  let retry = { timer: 0, sid: null, wait: RETRY_FIRST_MS, note: '', busy: false }
  function showMsg(text, kind) {
    els.msg.textContent = text
    els.msg.dataset.cause = kind
    els.msg.hidden = false
  }
  function setSilent(next) {
    cause = next
    if (next !== 'missing') { clearTimeout(msgTimer); msgTimer = 0; stopRetry() }
    if (!next) { els.msg.hidden = true; delete els.msg.dataset.cause; return }
    if (next !== 'missing') { showMsg(SILENT_MSG[next], next); return }
    startRetry()
    if (!els.msg.hidden && els.msg.dataset.cause === 'missing') return
    // a file that is still on its way is not a failure: say so only if it is still missing shortly
    els.msg.hidden = true
    if (!msgTimer) {
      msgTimer = setTimeout(() => {
        msgTimer = 0
        if (!destroyed && cause === 'missing') showMsg(retry.note || SILENT_MSG.missing, 'missing')
      }, MISSING_SHOW_MS)
    }
  }
  // The audio cache only fills when a load succeeds, so ask the store again, slower each time,
  // for as long as the file is missing. A success re-renders, and the message goes.
  function startRetry() {
    const sid = st().soundId
    if (retry.sid === sid && (retry.timer || retry.busy)) return
    stopRetry()
    const run = { timer: 0, sid, wait: RETRY_FIRST_MS, note: '', busy: false }
    retry = run
    const tick = () => {
      run.timer = 0
      if (destroyed || retry !== run || cause !== 'missing' || st().soundId !== sid || typeof store.ensureAudio !== 'function') return
      run.busy = true
      Promise.resolve()
        .then(() => store.ensureAudio(st().sound))
        .then(() => { run.note = '' }, (e) => {
          // the server answered but could not send it: retrying still helps if the file comes back
          const m = e && e.message ? String(e.message) : ''
          run.note = m && !/not answering/i.test(m) ? `Its audio file didn't load: ${m}` : ''
          if (retry === run && !els.msg.hidden && els.msg.dataset.cause === 'missing') showMsg(run.note || SILENT_MSG.missing, 'missing')
        })
        .finally(() => {
          run.busy = false
          if (destroyed || retry !== run || cause !== 'missing' || st().soundId !== sid) return
          run.wait = Math.min(RETRY_MAX_MS, run.wait * 1.6)
          run.timer = setTimeout(tick, run.wait)
        })
    }
    run.timer = setTimeout(tick, run.wait)
  }
  function stopRetry() {
    clearTimeout(retry.timer)
    retry = { timer: 0, sid: null, wait: RETRY_FIRST_MS, note: '', busy: false }
  }

  // ---- canvases
  function sizeCanvas(cv) {
    const w = cv.clientWidth
    const h = cv.clientHeight
    const W = Math.max(1, Math.round(w * dpr))
    const H = Math.max(1, Math.round(h * dpr))
    if (cv.width !== W || cv.height !== H) { cv.width = W; cv.height = H }
    return { w, h, W, H, g: cv.getContext('2d') }
  }

  // nice tick spacing for the ruler and the grid
  const STEPS = [0.001, 0.002, 0.005, 0.01, 0.02, 0.05, 0.1, 0.2, 0.25, 0.5, 1, 2, 5, 10, 15, 30, 60, 120, 300]
  function ticks(p) {
    const minPx = 74
    let major = STEPS[STEPS.length - 1]
    for (const s of STEPS) if (s * p >= minPx) { major = s; break }
    const str = String(major)
    const minor = str.startsWith('2') ? major / 4 : str.startsWith('25') ? major / 5 : major / 5
    return { major, minor }
  }
  const tickLabel = (t, major) => {
    const d = (String(major).split('.')[1] || '').length
    const v = Math.abs(t) < 1e-9 ? 0 : t
    return `${v.toFixed(d)}${v === 0 ? ' s' : ''}`
  }

  function drawWave() {
    const { W, H, g } = sizeCanvas(els.wave)
    g.setTransform(1, 0, 0, 1, 0, 0)
    g.clearRect(0, 0, W, H)
    if (!mix || !peaks) return
    const p = pps()
    const sc = scroll(p)
    const pd = p * dpr
    const mid = Math.round(H / 2)
    const half = H / 2 - 5 * dpr
    const endX = Math.min(W, Math.ceil((dur - sc) * pd))
    const sel = selection()
    let sx0 = 0
    let sx1 = 0
    if (sel) {
      sx0 = Math.round((sel.from - sc) * pd)
      sx1 = Math.round((sel.to - sc) * pd)
      g.fillStyle = C.selBg
      g.fillRect(sx0, 0, Math.max(dpr, sx1 - sx0), H)
    }
    if (endX < W) {
      g.fillStyle = C.past
      g.fillRect(Math.max(0, endX), 0, W - Math.max(0, endX), H)
    }
    // grid on the ruler's major ticks
    const { major } = ticks(p)
    g.fillStyle = C.grid
    for (let t = Math.ceil(sc / major) * major; t <= sc + W / pd; t += major) {
      g.fillRect(Math.round((t - sc) * pd), 0, Math.max(1, Math.round(dpr)), H)
    }
    g.fillStyle = C.center
    g.fillRect(0, mid - Math.round(dpr / 2), Math.max(0, endX), Math.max(1, Math.round(dpr)))

    const y = (v) => mid - clamp(v * dg, -1, 1) * half
    const spp = SR / pd
    const outer = new Path2D()
    const inner = new Path2D()
    const clipCols = []
    if (spp < 3) {
      // zoomed right in: a line through the samples (and dots when they are far apart)
      const i0 = Math.max(0, Math.floor(sc * SR) - 1)
      const i1 = Math.min(mix.length, Math.ceil((sc + W / pd) * SR) + 2)
      const line = new Path2D()
      for (let i = i0; i < i1; i++) {
        const xx = (i / SR - sc) * pd
        if (i === i0) line.moveTo(xx, y(mix[i]))
        else line.lineTo(xx, y(mix[i]))
        if (Math.abs(mix[i]) >= 0.999) clipCols.push(xx)
      }
      const draw = (stroke) => {
        g.strokeStyle = stroke
        g.lineWidth = 1.6 * dpr
        g.lineJoin = 'round'
        g.stroke(line)
        if (spp < 0.12) {
          g.fillStyle = stroke
          for (let i = i0; i < i1; i++) {
            g.beginPath()
            g.arc((i / SR - sc) * pd, y(mix[i]), 2.2 * dpr, 0, Math.PI * 2)
            g.fill()
          }
        }
      }
      draw(C.rms)
      if (sel) { g.save(); g.beginPath(); g.rect(sx0, 0, sx1 - sx0, H); g.clip(); draw(C.selRms); g.restore() }
    } else {
      const x0 = Math.max(0, Math.floor(-sc * pd))
      for (let xx = x0; xx < endX; xx++) {
        const a = Math.floor((sc + xx / pd) * SR)
        const b = Math.max(a + 1, Math.floor((sc + (xx + 1) / pd) * SR))
        if (!stats(peaks, mix, a, b, tmp)) continue
        const top = y(tmp.hi)
        const bot = y(tmp.lo)
        const minH = dpr
        outer.rect(xx, Math.min(top, mid - minH / 2), 1, Math.max(minH, bot - top))
        const r = Math.min(tmp.rms, Math.max(Math.abs(tmp.hi), Math.abs(tmp.lo)))
        const rt = y(Math.min(r, tmp.hi > 0 ? tmp.hi : r))
        const rbm = y(-Math.min(r, tmp.lo < 0 ? -tmp.lo : r))
        if (rbm - rt > 0.5) inner.rect(xx, rt, 1, rbm - rt)
        if (tmp.hi >= 0.999 || tmp.lo <= -0.999) clipCols.push(xx)
      }
      g.fillStyle = C.peak
      g.fill(outer)
      g.fillStyle = C.rms
      g.fill(inner)
      if (sel) {
        g.save()
        g.beginPath()
        g.rect(sx0, 0, sx1 - sx0, H)
        g.clip()
        g.fillStyle = C.selPeak
        g.fill(outer)
        g.fillStyle = C.selRms
        g.fill(inner)
        g.restore()
      }
    }
    if (clipCols.length) {
      g.fillStyle = C.clip
      const ch = Math.round(3 * dpr)
      for (const cx of clipCols) { g.fillRect(cx, 0, Math.max(1, dpr), ch); g.fillRect(cx, H - ch, Math.max(1, dpr), ch) }
    }
  }

  function drawRuler() {
    const { w, W, H, g } = sizeCanvas(els.ruler)
    g.setTransform(1, 0, 0, 1, 0, 0)
    g.clearRect(0, 0, W, H)
    if (!hasSound()) return
    g.setTransform(dpr, 0, 0, dpr, 0, 0)
    const h = H / dpr
    const p = pps()
    const sc = scroll(p)
    const sel = selection()
    if (sel) {
      g.fillStyle = C.selRuler
      const a = (sel.from - sc) * p
      const b = (sel.to - sc) * p
      g.globalAlpha = 0.85
      g.fillRect(a, h - 6, Math.max(1, b - a), 6)
      g.globalAlpha = 1
    }
    const { major, minor } = ticks(p)
    g.fillStyle = C.tick
    const endT = Math.min(dur, sc + w / p)
    for (let i = Math.ceil(sc / minor - 1e-6), t = i * minor; t <= endT + 1e-9; i++, t = i * minor) {
      const isMajor = Math.abs(t / major - Math.round(t / major)) < 1e-6
      const x = Math.round((t - sc) * p) + 0.5
      g.globalAlpha = isMajor ? 0.9 : 0.45
      g.fillRect(x - 0.5, isMajor ? h - 11 : h - 6, 1, isMajor ? 11 : 6)
    }
    g.globalAlpha = 1
    g.fillStyle = C.tickText
    g.font = `800 11.5px ${C.font}`
    g.textBaseline = 'middle'
    // the playhead's handle sits on the ruler's left edge at 0: the first label starts clear of it
    // (the handle spans 8 px each side of its line); a label that would not fit whole is left out
    const firstX = 19
    for (let i = Math.ceil(sc / major - 1e-6), t = i * major; t <= endT + 1e-9; i++, t = i * major) {
      const x = Math.round((t - sc) * p)
      const text = tickLabel(t, major)
      const lx = x < firstX - 4 ? firstX : x + 4
      if (lx + g.measureText(text).width > w - 3) continue
      g.fillText(text, lx, h / 2 - 3)
    }
  }

  function drawOverview() {
    const { w, W, H, g } = sizeCanvas(els.overCv)
    g.setTransform(1, 0, 0, 1, 0, 0)
    g.clearRect(0, 0, W, H)
    if (!mix || !peaks || !dur) { els.win.hidden = true; els.overSel.hidden = true; return }
    const mid = Math.round(H / 2)
    const half = H / 2 - 3 * dpr
    const per = mix.length / W
    const path = new Path2D()
    for (let x = 0; x < W; x++) {
      if (!stats(peaks, mix, Math.floor(x * per), Math.max(Math.floor(x * per) + 1, Math.floor((x + 1) * per)), tmp)) continue
      const a = clamp(Math.max(Math.abs(tmp.hi), Math.abs(tmp.lo)) * dg, 0, 1) * half
      if (a > dpr / 2) path.rect(x, mid - a, 1, a * 2)
    }
    g.fillStyle = C.over
    g.fillRect(0, mid - Math.round(dpr / 2), W, Math.max(1, Math.round(dpr)))
    g.fill(path)
    // the visible window
    const p = pps()
    const sc = scroll(p)
    const vis = laneW / p
    const whole = vis >= dur - 1e-6
    els.win.hidden = false
    els.win.dataset.whole = whole ? 'true' : 'false'
    const L = (sc / dur) * w
    const Wd = Math.max(8, Math.min(w, (Math.min(vis, dur) / dur) * w))
    els.win.style.transform = `translateX(${Math.min(L, w - Wd).toFixed(1)}px)`
    els.win.style.width = `${Wd.toFixed(1)}px`
    const sel = selection()
    els.overSel.hidden = !sel
    if (sel) {
      els.overSel.style.transform = `translateX(${((sel.from / dur) * w).toFixed(1)}px)`
      els.overSel.style.width = `${Math.max(2, ((sel.to - sel.from) / dur) * w).toFixed(1)}px`
    }
  }

  // ---- spectrogram
  function requestSpec() {
    if (!view().spectrogram || !mix || !mix.length) return
    if (spec.forMix === mix || spec.wantFor === mix) return
    spec.wantFor = mix
    clearTimeout(spec.timer)
    // slider drags re-render many times a second: wait until it settles
    spec.timer = setTimeout(runSpec, spec.img ? 140 : 0)
    root.dataset.specBusy = 'true'
  }
  function startWorker() {
    if (worker || workerFailed) return worker
    try {
      workerUrl = URL.createObjectURL(new Blob([WORKER_SRC], { type: 'text/javascript' }))
      worker = new Worker(workerUrl)
      worker.onmessage = (e) => specDone(e.data)
      worker.onerror = (e) => {
        e.preventDefault()
        workerFailed = true
        try { worker.terminate() } catch { /* gone */ }
        worker = null
        spec.busy = false
        runSpec()
      }
    } catch {
      workerFailed = true
      worker = null
    }
    return worker
  }
  function runSpec() {
    if (destroyed || spec.busy) return
    const target = spec.wantFor
    if (!target || target === spec.forMix) return
    spec.busy = true
    const id = ++spec.id
    const hop = hopFor(target.length)
    const N = fftFor(target.length)
    const job = { id, sr: SR, N, hop, rows: SPEC.rows, fmin: SPEC.fmin, fmax: SPEC.fmax, pal }
    spec.jobFor = target
    const w = startWorker()
    if (w) {
      w.postMessage({ ...job, samples: Float32Array.from(target) })
      return
    }
    // main thread, a few frames at a time so nothing stutters
    const frames = Math.max(1, Math.ceil(target.length / hop))
    const db = new Float32Array(frames * SPEC.rows)
    let k = 0
    const chunk = () => {
      if (destroyed || id !== spec.id) return
      const t0 = performance.now()
      while (k < frames && performance.now() - t0 < 8) {
        const k1 = Math.min(frames, k + 24)
        specFrames(target, SR, N, hop, SPEC.rows, SPEC.fmin, SPEC.fmax, k, k1, frames, db)
        k = k1
      }
      if (k < frames) { setTimeout(chunk, 0); return }
      specDone({ id, width: frames, height: SPEC.rows, hop, data: specColor(db, frames, SPEC.rows, pal) })
    }
    setTimeout(chunk, 0)
  }
  function specDone(res) {
    spec.busy = false
    if (destroyed || res.id !== spec.id) { runSpec(); return }
    const cv = document.createElement('canvas')
    cv.width = res.width
    cv.height = res.height
    cv.getContext('2d').putImageData(new ImageData(res.data, res.width, res.height), 0, 0)
    spec.img = cv
    spec.hop = res.hop
    spec.frames = res.width
    spec.forMix = spec.jobFor
    if (spec.wantFor === spec.forMix) { spec.wantFor = null; root.dataset.specBusy = 'false' }
    queue('spec')
    if (spec.wantFor && spec.wantFor !== spec.forMix) runSpec()
  }
  function drawSpec() {
    const on = Boolean(view().spectrogram) && hasSound()
    root.dataset.spec = on ? 'true' : 'false'
    els.sw.setAttribute('aria-checked', on ? 'true' : 'false')
    if (!on) return
    requestSpec()
    const { W, H, g } = sizeCanvas(els.spec)
    g.setTransform(1, 0, 0, 1, 0, 0)
    g.fillStyle = `rgb(${PALETTE[0][1].join(',')})`
    g.fillRect(0, 0, W, H)
    if (!spec.img) return
    const p = pps()
    const sc = scroll(p)
    const pd = p * dpr
    const fps = SR / spec.hop // image columns per second
    // column k is centred on k * hop: time t sits at source x = t * fps + 0.5
    let t0 = sc
    let t1 = Math.min(dur, sc + W / pd)
    if (t1 <= t0) return
    const sx = t0 * fps + 0.5
    const sw = (t1 - t0) * fps
    const dx = (t0 - sc) * pd
    const dw = (t1 - t0) * pd
    g.imageSmoothingEnabled = true
    g.imageSmoothingQuality = 'high'
    g.drawImage(spec.img, clamp(sx, 0, spec.frames), 0, Math.max(0.01, Math.min(sw, spec.frames - sx)), spec.img.height, dx, 0, dw, H)
  }
  function placeHz() {
    // labels for 100 Hz, 1 kHz, 10 kHz on the log scale the image uses
    const top = Math.min(SPEC.fmax, SR / 2)
    const rows = SPEC.rows
    const marks = [[100, '100 Hz'], [1000, '1 kHz'], [10000, '10 kHz']]
    els.hz.innerHTML = marks.map(([f, label]) => {
      const r = (rows - 1) - (Math.log(f / SPEC.fmin) / Math.log(top / SPEC.fmin)) * (rows - 1)
      const pct = ((r + 0.5) / rows) * 100
      return `<span style="top:${pct.toFixed(2)}%">${label}</span>`
    }).join('')
  }
  placeHz()

  // ---- bands for master steps with a region
  function renderBands() {
    els.bands.innerHTML = bands.map((b, i) => {
      const color = GROUP_COLOR[b.group] || GROUP_COLOR.Edit
      const off = b.op.on === false
      return `<div class="wv-band${b.marker ? ' wv-mark' : ''}${off ? ' wv-off' : ''}" data-i="${i}" style="--band:${color}">
        <button type="button" class="wv-tag" data-i="${i}" title="${esc(b.name)}${off ? ' (switched off)' : ''}. Click to pick this part.">${b.marker ? ICON.scissors : ''}<span>${esc(b.name)}</span></button></div>`
    }).join('')
    placeBands()
  }
  function placeBands() {
    const nodes = els.bands.children
    const p = pps()
    const sc = scroll(p)
    // tags of overlapping bands stack on rows, left to right; each tag needs about 100 px
    const order = bands.map((b, i) => i).sort((i, j) => bands[i].a - bands[j].a || i - j)
    const rowsEnd = []
    for (const i of order) {
      const b = bands[i]
      const n = nodes[i]
      if (!n) continue
      const x0 = (b.a - sc) * p
      const x1 = b.marker ? x0 : (Math.min(b.b, dur) - sc) * p
      // `left`, not a transform: a transform would trap each tag under the next band
      n.style.left = `${x0.toFixed(1)}px`
      n.style.width = `${Math.max(0, x1 - x0).toFixed(1)}px`
      const tagW = (n.firstElementChild && n.firstElementChild.offsetWidth) || 96
      let row = 0
      while (row < rowsEnd.length && rowsEnd[row] > x0 - 4) row++
      rowsEnd[row] = x0 + tagW + 6
      n.style.setProperty('--row', String(Math.min(row, 5)))
      n.hidden = x1 < -160 || x0 > laneW + 4
    }
  }

  // ---- DOM overlays: selection, dims, toolbar, hover
  function placeDom() {
    const p = pps()
    const sc = scroll(p)
    const sel = selection()
    els.sel.hidden = !sel || !hasSound()
    const specOn = Boolean(view().spectrogram) && hasSound()
    if (sel && hasSound()) {
      const a = (sel.from - sc) * p
      const b = (sel.to - sc) * p
      els.sel.style.transform = `translateX(${a.toFixed(1)}px)`
      els.sel.style.width = `${Math.max(1, b - a).toFixed(1)}px`
      els.dimL.hidden = !specOn
      els.dimR.hidden = !specOn
      if (specOn) {
        els.dimL.style.width = `${clamp(a, 0, laneW).toFixed(1)}px`
        els.dimR.style.left = `${clamp(b, 0, laneW).toFixed(1)}px`
      }
    } else {
      els.dimL.hidden = true
      els.dimR.hidden = true
    }
    placeBands()
    placeToolbar()
    placeHover()
  }

  let tbFullW = 0 // the toolbar's width with its words, measured while they show
  function placeToolbar() {
    const sel = selection()
    const show = Boolean(sel) && hasSound() && !(drag && (drag.kind === 'select' || drag.kind === 'edge'))
    if (!show && els.tb.contains(document.activeElement)) els.lane.focus({ preventScroll: true })
    els.tb.dataset.show = show ? 'true' : 'false'
    // hidden keys are out of the Tab order and out of reach of screen readers
    els.tb.inert = !show
    els.hint.dataset.show = !sel && hasSound() ? 'true' : 'false'
    if (!sel) return
    if (levelKeys(sel)) delete els.tb.dataset.compact // its words changed: measure again
    const rowW = els.tbrow.clientWidth
    // the toolbar may reach left over the side column (to the editor's own left edge), never past
    // the right edge; when even that is too narrow, the keys drop their words (each keeps its tooltip)
    const minLeft = -els.tbrow.offsetLeft
    const room = rowW - minLeft
    if (els.tb.dataset.compact !== 'true') {
      tbFullW = els.tb.offsetWidth
      if (tbFullW > room) els.tb.dataset.compact = 'true'
    } else if (tbFullW && tbFullW <= room) {
      delete els.tb.dataset.compact
    }
    const tw = els.tb.offsetWidth
    const laneX = els.lane.getBoundingClientRect().left - els.tbrow.getBoundingClientRect().left
    const p = pps()
    const cx = laneX + ((sel.from + sel.to) / 2 - scroll(p)) * p
    const left = Math.max(minLeft, Math.min(cx - tw / 2, rowW - tw))
    els.tb.style.left = `${left.toFixed(1)}px`
    const inView = cx >= laneX && cx <= laneX + laneW
    els.caret.hidden = !inView
    els.caret.style.left = `${clamp(cx - left, 18, tw - 18).toFixed(1)}px`
  }

  function placeHover() {
    const dragging = Boolean(drag && (drag.kind === 'select' || drag.kind === 'edge'))
    const x = dragging ? drag.lastX : drag ? null : hoverX
    if (x == null || !hasSound()) { els.hover.hidden = true; return }
    const cx = clamp(x, 0, laneW)
    const p = pps()
    els.hover.hidden = false
    els.hover.style.transform = `translateX(${cx.toFixed(1)}px)`
    const sel = selection()
    if (dragging && sel) els.bubble.textContent = `${fmtTime(sel.to - sel.from, p)} s long`
    else els.bubble.textContent = `${fmtTime(clamp(timeAt(cx), 0, dur), p)} s`
    els.hover.dataset.side = cx > laneW - 110 ? 'left' : 'right'
  }

  function placePlayhead() {
    const ph = Number(st().playhead) || 0
    const show = hasSound()
    els.phLine.hidden = !show
    els.overPh.hidden = !show
    els.ph.textContent = fmtTime(ph, pps())
    if (!show) return
    const x = (ph - scroll()) * pps()
    els.phLine.style.transform = `translateX(${(els.lane.offsetLeft + x).toFixed(1)}px)`
    els.phLine.dataset.out = x < -2 || x > laneW + 2 ? 'true' : 'false'
    const w = els.overCv.clientWidth
    els.overPh.style.transform = `translateX(${(dur ? (ph / dur) * w : 0).toFixed(1)}px)`
  }

  function readout() {
    const p = pps()
    els.len.textContent = fmtTime(dur, p)
    const sel = selection()
    els.selTile.dataset.on = sel ? 'true' : 'false'
    if (sel) {
      els.from.textContent = fmtTime(sel.from, p)
      els.to.textContent = fmtTime(sel.to, p)
      els.dur.textContent = fmtTime(sel.to - sel.from, p)
    }
    els.ph.textContent = fmtTime(Number(st().playhead) || 0, p)
  }

  // ---- Louder / Quieter on a leveled sound
  // A sound with a loudness tier is leveled to it after the master chain (kit/sound.js renderSound),
  // so a gain step on ALL of it changes nothing you hear, and one on a part turns the rest down.
  function levelInfo() {
    const s = st().sound
    const tier = s && s.tier
    if (!tier) return null
    const T = kit && kit.language && kit.language.TIERS ? kit.language.TIERS[tier] : null
    const name = TIER_UI[tier] || (T && T.name) || String(tier)
    const db = T && Number.isFinite(T.db) ? T.db : null
    return { label: db == null ? name : `${name} (${db} dB)`, slot: Boolean(s.slot) }
  }
  function coversAll(sel) {
    if (!sel || !(dur > 0)) return false
    const tol = Math.max(0.0005, 1 / pps())
    return sel.from <= tol && sel.to >= dur - tol
  }
  /** Words, tooltips and state of Louder and Quieter for this selection; true when the words changed. */
  function levelKeys(sel = selection()) {
    if (!OPS.gain) return false
    const lv = levelInfo()
    const whole = Boolean(lv && sel && coversAll(sel))
    const part = Boolean(lv && sel && !whole)
    let changed = false
    for (const a of ACTIONS) {
      if (a.type !== 'gain') continue
      const b = actBtn[a.id]
      if (!b) continue
      const up = a.db > 0
      const label = part ? (up ? 'Louder than the rest' : 'Quieter than the rest') : a.label
      const title = whole
        ? `Leveled to ${lv.label}. Set Loudness to No leveling to change its overall volume.`
        : part
          ? `${up ? 'Turn this part up' : 'Turn this part down'} by 3 dB against the rest. The sound stays leveled to ${lv.label}, so ${lv.slot ? "the slot's level is kept" : 'its overall level is kept'}.`
          : a.title
      const lb = b.querySelector('.wv-lb')
      if (lb.textContent !== label) { lb.textContent = label; b.setAttribute('aria-label', label); changed = true }
      if (b.title !== title) b.title = title
      b.disabled = !hasSound() || whole
      b.dataset.level = whole ? 'leveled' : part ? 'part' : 'free'
    }
    return changed
  }

  function updateButtons() {
    for (const a of ACTIONS) {
      const b = actBtn[a.id]
      if (!b) continue
      const missing = a.type && !OPS[a.type]
      b.disabled = Boolean(missing) || !hasSound()
      if (missing) b.title = `${a.label}: this effect is not in the kit yet`
    }
    if (levelKeys()) delete els.tb.dataset.compact // its words changed: measured again when placed
    const pb = actBtn.play
    pb.classList.toggle('wv-on', playingPart)
    pb.querySelector('.wv-ic').innerHTML = playingPart ? ICON.stop : ICON.play
    pb.querySelector('.wv-lb').textContent = playingPart ? 'Stop' : 'Play part'
    pb.setAttribute('aria-label', playingPart ? 'Stop' : 'Play part')
  }

  // ---- zoom and scroll
  // where an animated zoom is heading, so quick presses compound instead of restarting
  let animTarget = null
  const viewTarget = () => animTarget || { p: pps(), s: scroll() }
  function stopAnim() {
    cancelAnimationFrame(anim)
    anim = 0
    animTarget = null
  }
  function zoomTo(np, anchorX, animate) {
    if (!hasSound() || !laneW) return
    animate = animate && !reducedMotion()
    if (!animate) stopAnim()
    const cur = viewTarget()
    np = clamp(np, MIN_PPS, MAX_PPS)
    const t = cur.s + anchorX / cur.p
    const ns = clamp(t - anchorX / np, 0, Math.max(0, dur - laneW / np))
    if (animate) animateView(np, ns, { t, x: anchorX })
    else store.set({ view: { ...view(), pxPerSec: Math.round(np * 100) / 100, scroll: round4(ns) } })
  }
  function animateView(np, ns, anchor = null) {
    cancelAnimationFrame(anim)
    const p0 = pps()
    const s0 = scroll(p0)
    const t0 = performance.now()
    const D = 180
    const lp0 = Math.log(p0)
    const lp1 = Math.log(np)
    animTarget = { p: np, s: ns }
    // log zoom; with an anchor, the time under it stays where it is on screen
    const step = (now) => {
      if (destroyed) return
      const k = clamp((now - t0) / D, 0, 1)
      const e = 1 - Math.pow(1 - k, 3)
      const p = k >= 1 ? np : Math.exp(lp0 + (lp1 - lp0) * e)
      const s = k >= 1 ? ns
        : anchor ? clamp(anchor.t - anchor.x / p, 0, Math.max(0, dur - laneW / p))
          : s0 + (ns - s0) * e
      store.set({ view: { ...view(), pxPerSec: Math.round(p * 100) / 100, scroll: round4(Math.max(0, s)) } })
      if (k < 1) anim = requestAnimationFrame(step)
      else { anim = 0; animTarget = null }
    }
    anim = requestAnimationFrame(step)
  }
  function zoomAnchor() {
    const sel = selection()
    const p = pps()
    const sc = scroll(p)
    if (sel) {
      const x = ((sel.from + sel.to) / 2 - sc) * p
      if (x >= 0 && x <= laneW) return x
    }
    const ph = (Number(st().playhead) || 0)
    const x = (ph - sc) * p
    if (x >= 0 && x <= laneW && ph > 0) return x
    return laneW / 2
  }
  function isFitted(len = dur) {
    if (!laneW || !len) return false
    const want = clamp(laneW / (len * 1.015), MIN_PPS, MAX_PPS)
    const t = animTarget || { p: pps(), s: Number(view().scroll) || 0 } // mid-animation: where it is going
    return Math.abs(t.p - want) / want < 0.02 && t.s < 1e-3
  }
  function zoomIn() { zoomTo(viewTarget().p * ZOOM_STEP, zoomAnchor(), true) }
  function zoomOut() { zoomTo(viewTarget().p / ZOOM_STEP, zoomAnchor(), true) }
  function fit(animate = true) {
    if (!laneW || !dur) return
    const np = clamp(laneW / (dur * 1.015), MIN_PPS, MAX_PPS)
    if (animate && !reducedMotion()) animateView(np, 0)
    else { stopAnim(); setView({ pxPerSec: Math.round(np * 100) / 100, scroll: 0 }) }
  }

  // ---- edits (master steps through store.edit)
  const newId = (sound) => {
    const taken = new Set((sound.fx || []).map((o) => o.id))
    for (const l of sound.layers || []) for (const o of l.fx || []) taken.add(o.id)
    let id
    do id = `o_${Math.random().toString(36).slice(2, 8)}`
    while (taken.has(id))
    return id
  }
  function gainKey() {
    const sch = (OPS.gain && OPS.gain.params) || {}
    return ['db', 'gainDb', 'gain', 'amount'].find((k) => sch[k]) || Object.keys(sch).find((k) => !sch[k].kind) || 'db'
  }
  function defaultsOf(type) {
    try { return kit.fx.defaults(type) } catch { return {} }
  }
  // A part's ends as a step's region. One that reaches the end of the sound is rounded UP, so the
  // step covers the last sample (rounded down, a Cut to the end would leave a sliver).
  const regionFrom = (t) => (t <= 1e-9 ? 0 : round4(clamp(t, 0, dur)))
  const regionTo = (t) => (t >= dur - 1e-9 ? Math.ceil(dur * 10000 - 1e-6) / 10000 : round4(clamp(t, 0, dur)))
  function sameRegion(op, sel) {
    return op && Math.abs((op.from ?? -1) - sel.from) < 1e-4 && Math.abs((op.to ?? -1) - sel.to) < 1e-4
  }

  function act(id) {
    freshen() // the current duration, even in the tick the sound was opened or edited
    const a = ACTIONS.find((x) => x.id === id)
    const sel = selection()
    if (!a || !sel || !hasSound()) return false
    if (id === 'play') { playPart(); return true }
    if (id === 'effect') {
      store.set({ detailTab: 'effects', fxTarget: 'master', fxRegion: { from: regionFrom(sel.from), to: regionTo(sel.to) } })
      return true
    }
    if (!OPS[a.type]) return false
    // a leveled sound is leveled again after this step: on all of it, a gain step does nothing
    if (a.type === 'gain' && levelInfo() && coversAll(sel)) return false
    const from = regionFrom(sel.from)
    const to = regionTo(sel.to)
    if (!(to > from)) return false
    let ok
    if (a.type === 'gain') {
      const key = gainKey()
      const sch = OPS.gain.params[key] || { min: -60, max: 24 }
      ok = store.edit(a.db > 0 ? 'Louder' : 'Quieter', (d) => {
        d.fx = d.fx || []
        const last = d.fx[d.fx.length - 1]
        // pressing Louder again on the same part turns one step up instead of stacking steps
        if (last && last.type === 'gain' && last.on !== false && sameRegion(last, { from, to })) {
          const v = clamp((Number(last.params && last.params[key]) || 0) + a.db, sch.min ?? -60, sch.max ?? 24)
          if (Math.abs(v) < 1e-9) d.fx.pop()
          else last.params = { ...last.params, [key]: v }
          return
        }
        d.fx.push({ id: newId(d), type: 'gain', on: true, from, to, params: { ...defaultsOf('gain'), [key]: a.db } })
      })
    } else {
      ok = store.edit(EDIT_LABEL[a.type] || a.label, (d) => {
        d.fx = d.fx || []
        d.fx.push({ id: newId(d), type: a.type, on: true, from, to, params: defaultsOf(a.type) })
      })
    }
    if (ok && (a.type === 'cut' || a.type === 'trim')) {
      store.set({ selection: null, playhead: a.type === 'cut' ? from : 0 })
    }
    if (ok) flash(actBtn[id])
    return ok
  }
  function flash(b) {
    if (!b || reducedMotion()) return
    b.classList.remove('wv-hit')
    void b.offsetWidth
    b.classList.add('wv-hit')
  }

  function playPart() {
    if (playingPart) { audio.stop(); playingPart = false; updateButtons(); return }
    const sel = selection()
    if (!sel || !mix || !audio) return
    const s = st().sound
    // play() first stops whatever was playing (and says so); only then is this part the one playing
    const handle = audio.play(mix, {
      from: sel.from,
      to: sel.to,
      label: `${s && s.name ? s.name : 'Sound'} (part)`,
      onTick: (t) => store.set({ playhead: round4(t) }),
      onEnd: () => {
        playingPart = false
        updateButtons()
        const cur = selection()
        if (cur) store.set({ playhead: round4(cur.from) })
      },
    })
    playingPart = Boolean(handle) && audio.playing
    updateButtons()
  }
  const offAudio = audio && audio.onState
    ? audio.onState((s) => { if (!s.playing && playingPart) { playingPart = false; updateButtons() } })
    : null

  // ---- pointer: the lane
  const localX = (e, node = els.lane) => e.clientX - node.getBoundingClientRect().left
  const tClamp = (t) => clamp(t, 0, dur)

  // Ends within SNAP_PX of the start or the end of the sound snap to it (to exactly 0 and to the
  // exact duration), so a drag from the edge picks from the very first sample.
  function snapT(t) {
    const p = pps()
    t = tClamp(t)
    if (t * p <= SNAP_PX) return 0
    if ((dur - t) * p <= SNAP_PX) return dur
    return round4(t)
  }
  function setSel(a, b) {
    const from = snapT(Math.min(a, b))
    const to = snapT(Math.max(a, b))
    store.set({ selection: to - from > 0.5 / SR ? { from, to } : null })
  }

  function onLaneDown(e) {
    if (e.button !== 0 || !hasSound()) return
    if (e.target.closest('.wv-tag')) return
    els.lane.focus({ preventScroll: true, focusVisible: false })
    const edge = e.target.closest('.wv-edge')
    const x = localX(e)
    const sel = selection()
    e.preventDefault()
    capture(els.lane, e.pointerId)
    if (edge && sel) {
      const left = edge.classList.contains('wv-edge-l')
      drag = { kind: 'edge', id: e.pointerId, anchor: left ? sel.to : sel.from, lastX: x }
      root.dataset.drag = 'edge'
    } else if (e.shiftKey && (sel || st().playhead)) {
      const t = tClamp(timeAt(x))
      const anchor = sel ? (Math.abs(t - sel.from) < Math.abs(t - sel.to) ? sel.to : sel.from) : Number(st().playhead) || 0
      drag = { kind: 'select', id: e.pointerId, anchor, lastX: x }
      setSel(anchor, t)
      root.dataset.drag = 'select'
    } else {
      drag = { kind: 'pending', id: e.pointerId, x0: x, t0: tClamp(timeAt(x)), lastX: x }
    }
    queue('dom')
  }
  function onLaneMove(e) {
    const x = localX(e)
    if (!drag) {
      hoverX = hasSound() ? x : null
      queue('dom')
      return
    }
    if (e.pointerId !== drag.id) return
    drag.lastX = x
    if (drag.kind === 'pending' && Math.abs(x - drag.x0) > DRAG_PX) {
      drag.kind = 'select'
      drag.anchor = drag.t0
      root.dataset.drag = 'select'
    }
    if (drag.kind === 'select' || drag.kind === 'edge') {
      setSel(drag.anchor, timeAt(clamp(x, 0, laneW)))
      edgeScroll()
    }
    queue('dom')
  }
  function onLaneUp(e) {
    if (!drag || e.pointerId !== drag.id) return
    const d = drag
    drag = null
    delete root.dataset.drag
    cancelAnimationFrame(d.scrollRaf || 0)
    try { els.lane.releasePointerCapture(e.pointerId) } catch { /* released */ }
    if (d.kind === 'pending') {
      store.set({ selection: null, playhead: round4(d.t0) })
    } else {
      const sel = selection()
      if (sel && (sel.to - sel.from) * pps() < 2) store.set({ selection: null })
    }
    queue('dom', 'read')
  }
  // while dragging past either end of the lane, the view follows
  function edgeScroll() {
    if (!drag || drag.scrollRaf) return
    const stepFn = () => {
      if (!drag || destroyed) return
      drag.scrollRaf = 0
      const x = drag.lastX
      const over = x < 0 ? x : x > laneW ? x - laneW : 0
      if (!over) return
      const p = pps()
      const s = scroll(p)
      const ns = clamp(s + (clamp(over, -80, 80) * 0.35) / p, 0, maxScroll(p))
      if (ns !== s) {
        setView({ scroll: round4(ns) })
        setSel(drag.anchor, scroll(p) + clamp(x, 0, laneW) / p)
      }
      drag.scrollRaf = requestAnimationFrame(stepFn)
    }
    drag.scrollRaf = requestAnimationFrame(stepFn)
  }
  function onLaneLeave() { hoverX = null; queue('dom') }
  function onDbl(e) {
    if (!hasSound() || e.target.closest('.wv-tag')) return
    e.preventDefault()
    store.set({ selection: { from: 0, to: dur } })
  }

  // band tags pick their region
  function onBandClick(e) {
    const tag = e.target.closest('.wv-tag')
    if (!tag) return
    e.stopPropagation()
    const b = bands[Number(tag.dataset.i)]
    if (!b) return
    const patch = { opId: b.op.id, fxTarget: 'master' }
    if (b.marker) patch.playhead = round4(tClamp(b.a))
    else patch.selection = { from: round4(tClamp(b.a)), to: round4(tClamp(b.b)) }
    store.set(patch)
  }

  // ---- the ruler scrubs the playhead
  let rulerDrag = null
  function onRulerDown(e) {
    if (e.button !== 0 || !hasSound()) return
    e.preventDefault()
    capture(els.ruler, e.pointerId)
    rulerDrag = e.pointerId
    store.set({ playhead: round4(tClamp(timeAt(localX(e, els.ruler)))) })
  }
  function onRulerMove(e) {
    if (rulerDrag !== e.pointerId) return
    store.set({ playhead: round4(tClamp(timeAt(clamp(localX(e, els.ruler), 0, laneW)))) })
  }
  function onRulerUp(e) {
    if (rulerDrag !== e.pointerId) return
    rulerDrag = null
    try { els.ruler.releasePointerCapture(e.pointerId) } catch { /* released */ }
  }

  // ---- the overview strip moves the view
  let overDrag = null
  function onOverDown(e) {
    if (e.button !== 0 || !hasSound()) return
    e.preventDefault()
    const w = els.over.clientWidth
    const p = pps()
    const vis = laneW / p
    if (vis >= dur) return
    const x = localX(e, els.over)
    const onWin = e.target === els.win
    if (!onWin) setScroll((x / w) * dur - vis / 2, p) // jump there, centred
    capture(els.over, e.pointerId)
    overDrag = { id: e.pointerId, x0: x, s0: scroll(p), w }
    root.dataset.drag = 'over'
  }
  function onOverMove(e) {
    if (!overDrag || overDrag.id !== e.pointerId) return
    const x = localX(e, els.over)
    setScroll(overDrag.s0 + ((x - overDrag.x0) / overDrag.w) * dur)
  }
  function onOverUp(e) {
    if (!overDrag || overDrag.id !== e.pointerId) return
    overDrag = null
    delete root.dataset.drag
    try { els.over.releasePointerCapture(e.pointerId) } catch { /* released */ }
  }

  // ---- wheel: Ctrl / pinch zooms around the pointer, otherwise scrolls in time
  function onWheel(e) {
    if (!hasSound() || !laneW) return
    const unit = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? laneW : 1
    const dy = e.deltaY * unit
    const dx = e.deltaX * unit
    // over the overview strip, zoom around the middle of the view
    const x = e.currentTarget === els.over ? laneW / 2 : clamp(localX(e), 0, laneW)
    if (e.ctrlKey || e.metaKey) {
      e.preventDefault()
      const k = Math.abs(dy) < 40 ? 0.012 : 0.0022 // pinch sends small deltas
      zoomTo(pps() * Math.exp(-dy * k), x, false)
      return
    }
    const p = pps()
    if (maxScroll(p) <= 0) return // the whole sound fits: let the page scroll
    const d = Math.abs(dx) > Math.abs(dy) ? dx : dy
    if (!d) return
    e.preventDefault()
    setScroll(scroll(p) + d / p, p)
  }

  // ---- keys (when focus is inside the waveform)
  function onKey(e) {
    if (!hasSound()) return
    if (e.target.closest && e.target.closest('input, textarea, select, [contenteditable="true"]')) return
    const k = e.key
    const sel = selection()
    let handled = true
    if ((k === '+' || k === '=') && !e.ctrlKey && !e.metaKey && !e.altKey) zoomIn()
    else if ((k === '-' || k === '_') && !e.ctrlKey && !e.metaKey && !e.altKey) zoomOut()
    else if (k === '0' && !e.ctrlKey && !e.metaKey) fit(true)
    else if (k === 'Escape' && sel) store.set({ selection: null })
    else if ((k === 'Delete' || k === 'Backspace') && sel) act('cut')
    else if ((k === 'a' || k === 'A') && (e.ctrlKey || e.metaKey)) store.set({ selection: { from: 0, to: dur } })
    else if ((k === 'ArrowLeft' || k === 'ArrowRight') && !e.altKey) {
      const step = (e.ctrlKey ? 60 : 8) / pps()
      const dir = k === 'ArrowLeft' ? -1 : 1
      if (e.shiftKey) {
        // Shift + arrows grow or shrink the part from its end (from the playhead when there is none)
        const ph = Number(st().playhead) || 0
        setSel(sel ? sel.from : ph, (sel ? sel.to : ph) + dir * step)
      } else {
        const t = round4(tClamp((Number(st().playhead) || 0) + dir * step))
        store.set({ playhead: t })
        follow(t, true)
      }
    } else if (k === 'Home') { store.set({ playhead: 0 }); follow(0, true) }
    else if (k === 'End') { store.set({ playhead: round4(dur) }); follow(dur, true) }
    else handled = false
    if (handled) { e.preventDefault(); e.stopPropagation() }
  }

  // keep the playhead in view: while playing, page along; on a jump, bring it in
  function follow(t, always = false) {
    if (drag || overDrag || !laneW) return
    const p = pps()
    const sc = scroll(p)
    const vis = laneW / p
    if (vis >= dur) return
    if (t > sc + vis * 0.96 || t < sc) {
      if (!always && !(audio && audio.playing)) return
      setScroll(t - vis * 0.08, p)
    }
  }

  // ---- buttons
  function onHeadClick(e) {
    const z = e.target.closest('[data-z]')
    if (z) {
      if (z.dataset.z === 'in') zoomIn()
      else if (z.dataset.z === 'out') zoomOut()
      else fit(true)
      return
    }
    if (e.target.closest('.wv-switch')) {
      setView({ spectrogram: !view().spectrogram })
    }
  }
  function onTbClick(e) {
    const b = e.target.closest('[data-act]')
    if (!b || b.disabled) return
    act(b.dataset.act)
  }
  // a click on the toolbar must not start a selection drag or steal the lane's focus forever
  const stopDown = (e) => e.stopPropagation()

  // ---- wire
  els.lane.addEventListener('pointerdown', onLaneDown)
  els.lane.addEventListener('pointermove', onLaneMove)
  els.lane.addEventListener('pointerup', onLaneUp)
  els.lane.addEventListener('pointercancel', onLaneUp)
  els.lane.addEventListener('pointerleave', onLaneLeave)
  els.lane.addEventListener('dblclick', onDbl)
  els.bands.addEventListener('click', onBandClick)
  els.bands.addEventListener('pointerdown', (e) => { if (e.target.closest('.wv-tag')) e.stopPropagation() })
  els.ruler.addEventListener('pointerdown', onRulerDown)
  els.ruler.addEventListener('pointermove', onRulerMove)
  els.ruler.addEventListener('pointerup', onRulerUp)
  els.ruler.addEventListener('pointercancel', onRulerUp)
  els.over.addEventListener('pointerdown', onOverDown)
  els.over.addEventListener('pointermove', onOverMove)
  els.over.addEventListener('pointerup', onOverUp)
  els.over.addEventListener('pointercancel', onOverUp)
  els.stage.addEventListener('wheel', onWheel, { passive: false })
  els.over.addEventListener('wheel', onWheel, { passive: false })
  els.side.addEventListener('click', onHeadClick)
  els.tb.addEventListener('click', onTbClick)
  els.tb.addEventListener('pointerdown', stopDown)
  root.addEventListener('keydown', onKey)
  // a focus ring for the keyboard only
  const onAnyDown = () => { root.dataset.input = 'pointer' }
  const onAnyKey = () => { root.dataset.input = 'key' }
  root.addEventListener('pointerdown', onAnyDown, true)
  root.addEventListener('keydown', onAnyKey, true)

  const offStore = store.on('change', (keys) => {
    if (destroyed) return
    if (keys.has('sound') || keys.has('audio') || keys.has('soundId')) queue('data', 'wave', 'ruler', 'spec', 'over', 'dom', 'read', 'ph')
    if (keys.has('view')) queue('wave', 'ruler', 'spec', 'over', 'dom', 'read', 'ph')
    if (keys.has('selection')) queue('wave', 'ruler', 'over', 'dom', 'read')
    if (keys.has('playhead')) {
      placePlayhead() // straight away: playback ticks arrive in their own animation frame
      follow(Number(st().playhead) || 0)
    }
  })

  // Wide enough, the readouts and view keys stack in a side column beside the timeline (lined up
  // with the tracks' lane headers by --wv-gutter); narrow, they sit in a row above it.
  const SIDE_MIN = 600
  function setLayout() {
    const w = root.clientWidth
    if (!w) return
    const next = w >= SIDE_MIN ? 'side' : 'top'
    if (root.dataset.layout !== next) root.dataset.layout = next
  }
  setLayout()
  const ro = typeof ResizeObserver === 'function'
    ? new ResizeObserver(() => {
      setLayout()
      const w = els.lane.clientWidth
      const h = els.lane.clientHeight
      const nd = window.devicePixelRatio || 1
      if (w === laneW && h === laneH && nd === dpr) return
      // a view that showed the whole sound keeps showing all of it at the new width
      const refit = w !== laneW && laneW > 0 && isFitted()
      laneW = w
      laneH = h
      dpr = nd
      if (refit) fit(false)
      queue('all')
    })
    : null
  if (ro) { ro.observe(root); ro.observe(els.lane); ro.observe(els.tbrow) }
  laneW = els.lane.clientWidth
  laneH = els.lane.clientHeight
  queue('all')

  function destroy() {
    if (destroyed) return
    destroyed = true
    cancelAnimationFrame(raf)
    cancelAnimationFrame(anim)
    clearTimeout(spec.timer)
    clearTimeout(msgTimer)
    stopRetry()
    if (drag) cancelAnimationFrame(drag.scrollRaf || 0)
    if (playingPart && audio) audio.stop()
    offStore && offStore()
    offAudio && offAudio()
    if (ro) ro.disconnect()
    if (mq && mq.removeEventListener) mq.removeEventListener('change', onScheme)
    if (worker) { try { worker.terminate() } catch { /* gone */ } }
    if (workerUrl) URL.revokeObjectURL(workerUrl)
    root.remove()
  }

  return {
    destroy,
    zoomIn: () => { freshen(); zoomIn() },
    zoomOut: () => { freshen(); zoomOut() },
    fit: () => { freshen(); fit(true) },
    act,
  }
}

// For tests: the pure helpers.
export const _test = { buildPeaks, stats, specFrames, specColor, bandsOf, mapThrough, hopFor, fftFor, lut, SPEC }

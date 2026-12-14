// The layer lanes, a small multitrack view (CONTRACT-2.md, "Layer lanes (tracks)"). Owner: agent tracks-ui.
//
//   import { mount } from './editor/tracks.js'
//   const tracks = mount(el, { store, audio, api, kit })
//     -> { destroy, fit, zoomIn, zoomOut, addLayer(kind), addFiles(files, startSeconds), mixTimeOf(t) }
//
// One lane per layer of store.get().sound, on the waveform's time axis (store view.pxPerSec and
// view.scroll, scroll = SECONDS at the left edge; this view writes them too, so both move as one).
// A lane: a header (kind, name, mute, solo, volume, effects, menu) and a body that draws the
// layer where it is heard in the mix: notes as small bars coloured by instrument, audio and
// generated layers as their own waveform from store.render().layers[id], moved, cut short or
// scaled as the whole-sound steps did to it (see "time map"). Drag a clip sideways to move it
// (10 ms snap, Alt for free); click to select it. '+ Layer' generates one, composes with notes or
// uploads files; audio files can also be dropped anywhere on the lanes. Every change goes through
// store.edit (drags merge into one undo step). No LLM, no network beyond the app's own server.
//
// Line the lanes up with the waveform: the body column starts var(--tr-head) (default 280px) from
// the left edge and sits inside a 3px border, as the waveform's stage does when its --wv-gutter is
// the same length. Set both on a common parent: `--tr-head: 280px; --wv-gutter: 280px`.

// One colour per instrument comes from the note grid, so an instrument looks the same in both
// views; it is re-exported here for anything that imported it from tracks.js.
import { INSTRUMENT_COLORS } from './roll.js'
// Messages (Undo after Delete) go through the shared toasts, the same place and look as every other module's.
import { toast } from './controls.js'
export { INSTRUMENT_COLORS }

const SR = 44100
const MIN_PPS = 20
const MAX_PPS = 20000
const ZOOM_STEP = 1.6
const SNAP = 0.01
const DB_MIN = -24
const DB_MAX = 12
const DRAG_PX = 3
const EMPTY_SECONDS = 0.5 // how wide an empty notes layer is drawn
const LABEL_X = 18 // lane labels start clear of the playhead's handle (it reaches 9 px past 0)
const MAX_UPLOAD = 50 * 1024 * 1024
const AUDIO_EXT = /\.(wav|wave|mp3|ogg|oga|opus|flac|m4a|aac|aif|aiff|webm)$/i
const NOT_A_SOUND = "That file isn't a sound we can read."
const OFFLINE = 'The workbench server is not answering. Close the app and open it again.'

// ------------------------------------------------------------------ icons ----
const svg = (body, vb = '0 0 20 20') => `<svg viewBox="${vb}" aria-hidden="true" focusable="false">${body}</svg>`
const S = 'fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"'
const ICON = {
  notes: svg(`<path d="M7.4 14.6V4.6l8.4-2v9.9" ${S}/><path d="M7.4 7.6l8.4-2" ${S}/><circle cx="5" cy="14.6" r="2.6" fill="currentColor"/><circle cx="13.4" cy="12.6" r="2.6" fill="currentColor"/>`),
  audio: svg(`<path d="M2.8 10h0M5.9 7.2v5.6M9 3.6v12.8M12.1 6.4v7.2M15.2 8.2v3.6M17.6 10h0" ${S} stroke-width="2.4"/>`),
  gen: svg(`<path d="M2.4 13.6V6.4h5v7.2h5.2V6.4h5" ${S} stroke-width="2.3"/>`),
  fx: svg('<path d="M8.2 2.6l1.6 4.3 4.3 1.6-4.3 1.6-1.6 4.3-1.6-4.3-4.3-1.6 4.3-1.6z" fill="currentColor" stroke="currentColor" stroke-width="1.2" stroke-linejoin="round"/><path d="M15.2 12.2v5M12.7 14.7h5" ' + S + '/>'),
  more: svg('<circle cx="4.4" cy="10" r="1.9" fill="currentColor"/><circle cx="10" cy="10" r="1.9" fill="currentColor"/><circle cx="15.6" cy="10" r="1.9" fill="currentColor"/>'),
  plus: svg(`<path d="M10 4.2v11.6M4.2 10h11.6" ${S} stroke-width="2.8"/>`),
  play: svg('<path d="M6 3.8v12.4l10-6.2z" fill="currentColor" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round"/>'),
  copy: svg(`<rect x="6.6" y="6.6" width="10" height="10" rx="2.4" ${S}/><path d="M13.4 3.4H5.8a2.4 2.4 0 0 0-2.4 2.4v7.6" ${S}/>`),
  up: svg(`<path d="M10 16V4.4M5 9.2l5-4.8 5 4.8" ${S}/>`),
  down: svg(`<path d="M10 4v11.6M5 10.8l5 4.8 5-4.8" ${S}/>`),
  trash: svg(`<path d="M3.6 5.6h12.8M8 5.4V3.6h4v1.8M5.4 5.8l.8 10.6h7.6l.8-10.6" ${S}/>`),
  drop: svg(`<path d="M10 3.4v9.2M6.2 8.8L10 12.6l3.8-3.8" ${S}/><path d="M3.4 12.4v2.6a1.8 1.8 0 0 0 1.8 1.8h9.6a1.8 1.8 0 0 0 1.8-1.8v-2.6" ${S}/>`),
  check: svg(`<path d="M4.4 10.4l3.6 3.6 7.6-8" ${S} stroke-width="2.8"/>`),
  warn: svg('<path d="M10 4v7" fill="none" stroke="currentColor" stroke-width="2.8" stroke-linecap="round"/><circle cx="10" cy="15" r="1.7" fill="currentColor"/>'),
  close: svg(`<path d="M5.4 5.4l9.2 9.2M14.6 5.4l-9.2 9.2" ${S} stroke-width="2.4"/>`),
  grip: svg('<circle cx="7.4" cy="5" r="1.4" fill="currentColor"/><circle cx="12.6" cy="5" r="1.4" fill="currentColor"/><circle cx="7.4" cy="10" r="1.4" fill="currentColor"/><circle cx="12.6" cy="10" r="1.4" fill="currentColor"/><circle cx="7.4" cy="15" r="1.4" fill="currentColor"/><circle cx="12.6" cy="15" r="1.4" fill="currentColor"/>'),
}

const KIND = {
  notes: { name: 'Notes', tab: 'notes', what: 'Notes layer: instruments on a note grid' },
  audio: { name: 'Audio file', tab: 'effects', what: 'Audio layer: a sound file' },
  gen: { name: 'Generator', tab: 'generate', what: 'Generator layer: a sound made from scratch' },
}

// The same three words as the top bar's New sound menu and the empty editor (web/app.js NEW_WAYS).
const ADD_ITEMS = [
  { kind: 'gen', label: 'Generate', what: 'Coin, laser, jump, explosion: pick a kind and roll the dice.' },
  { kind: 'notes', label: 'Compose with notes', what: 'Draw notes on a grid with nine instruments.' },
  { kind: 'audio', label: 'Upload a file', what: 'WAV, MP3, OGG and more. Then cut, fade and add effects.' },
]

const clamp = (v, a, b) => Math.min(b, Math.max(a, v))
const round4 = (v) => Math.round(v * 10000) / 10000
const esc = (t) => String(t).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c])
const reducedMotion = () => typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches
const dbText = (db) => {
  const v = Math.round((Number(db) || 0) * 10) / 10
  return `${v > 0 ? '+' : v < 0 ? '−' : ''}${Math.abs(v).toFixed(1)}`
}
const secText = (t, fine) => `${(Math.max(0, t) || 0).toFixed(fine ? 3 : 2)} s`

// Note name -> MIDI, for when kit.notes is not passed in.
const PC = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 }
function midiFallback(n) {
  const m = /^([A-G])(b|#)?(-?\d)$/.exec(String(n))
  if (!m) throw new Error('not a note')
  return 12 * (Number(m[3]) + 1) + PC[m[1]] + (m[2] === 'b' ? -1 : m[2] === '#' ? 1 : 0)
}

// ------------------------------------------------------------------ peaks ----
// min / max pyramid per rendered array (render arrays are reused by kit/sound.js while
// nothing changes, so a WeakMap keyed by the array caches well).
const PEAKS = new WeakMap()
const BASE = 32
function peaksOf(x) {
  let p = PEAKS.get(x)
  if (p) return p
  const levels = []
  let size = BASE
  let n = Math.ceil(x.length / size)
  let mn = new Float32Array(n)
  let mx = new Float32Array(n)
  let peak = 0
  for (let b = 0; b < n; b++) {
    let lo = Infinity
    let hi = -Infinity
    for (let i = b * size, e = Math.min(x.length, i + size); i < e; i++) {
      const v = x[i]
      if (v < lo) lo = v
      if (v > hi) hi = v
    }
    mn[b] = lo
    mx[b] = hi
    if (-lo > peak) peak = -lo
    if (hi > peak) peak = hi
  }
  levels.push({ size, mn, mx })
  while (n > 4) {
    const n2 = Math.ceil(n / 4)
    const mn2 = new Float32Array(n2)
    const mx2 = new Float32Array(n2)
    for (let b = 0; b < n2; b++) {
      let lo = Infinity
      let hi = -Infinity
      for (let k = b * 4, e = Math.min(n, k + 4); k < e; k++) {
        if (mn[k] < lo) lo = mn[k]
        if (mx[k] > hi) hi = mx[k]
      }
      mn2[b] = lo
      mx2[b] = hi
    }
    size *= 4
    n = n2
    mn = mn2
    mx = mx2
    levels.push({ size, mn, mx })
  }
  p = { levels, peak }
  PEAKS.set(x, p)
  return p
}
const range = { lo: 0, hi: 0 }
function rangeOf(x, pk, i0, i1) {
  i0 = Math.max(0, i0)
  i1 = Math.min(x.length, i1)
  let lo = Infinity
  let hi = -Infinity
  if (i1 - i0 < BASE * 2) {
    for (let i = i0; i < i1; i++) {
      const v = x[i]
      if (v < lo) lo = v
      if (v > hi) hi = v
    }
  } else {
    let L = pk.levels[0]
    for (const lv of pk.levels) if (lv.size * 2 <= i1 - i0) L = lv
    const b0 = Math.floor(i0 / L.size)
    const b1 = Math.min(L.mn.length, Math.ceil(i1 / L.size))
    for (let b = b0; b < b1; b++) {
      if (L.mn[b] < lo) lo = L.mn[b]
      if (L.mx[b] > hi) hi = L.mx[b]
    }
  }
  range.lo = lo === Infinity ? 0 : lo
  range.hi = hi === -Infinity ? 0 : hi
  return range
}
// a gentle curve so quiet layers stay visible while a volume change still shows
const shape = (v) => (v < 0 ? -Math.pow(Math.min(1, -v), 0.65) : Math.pow(Math.min(1, v), 0.65))

// --------------------------------------------------------------- time map ----
// A lane draws its layer as it is BEFORE the master (whole-sound) steps, but on the ruler of the
// mix AFTER them. Steps that move audio in time (cut, insert silence, trim to a part, repeat,
// speed, stretch, pitch that changes the length, reverse) would leave the lanes showing audio
// where the waveform no longer has it. So the master chain is turned into a map from mix time back
// to layer time: pieces { A, B, a, k } say that mix seconds [A, B) hold the pre-master audio at
// a + (T - A) * k. A removed span is simply in no piece. The arithmetic follows kit/fx sample for
// sample (edit.js's runs, region.js's joins), so a lane lines up with the waveform to the pixel.
// A step that cannot be mapped (a Trim with no part picked, after other whole-sound steps) leaves
// the lanes as they are before the master steps, and the view says so.
const XFADE_S = 0.005 // kit/fx/region.js XFADE
const IDENTITY = Object.freeze({ pieces: Object.freeze([Object.freeze({ A: 0, B: Infinity, a: 0, k: 1 })]), identity: true, unmapped: false })
const UNMAPPED = Object.freeze({ pieces: IDENTITY.pieces, identity: true, unmapped: true })
const numOr = (v, d) => (v !== null && v !== '' && Number.isFinite(Number(v)) ? Number(v) : d)

// kit/fx/edit.js partOf: the selected part in samples (a whole-sound part is still a part), or null.
function partOf(n, sr, from, to) {
  if (from == null && to == null) return null
  const a = Math.max(0, Math.min(n, Math.round(numOr(from, 0) * sr)))
  const tb = numOr(to, NaN)
  return [a, Math.max(a, Math.min(n, Number.isFinite(tb) ? Math.round(tb * sr) : n))]
}
// kit/fx/region.js regionBounds: the part in samples, or null when it is the whole sound.
function boundsOf(n, sr, from, to) {
  if (from == null && to == null) return null
  const a = Math.max(0, Math.min(n, Math.round((Number(from) || 0) * sr)))
  const b = Math.max(a, Math.min(n, to == null ? n : Math.round(Number(to) * sr)))
  return a === 0 && b === n ? null : [a, b]
}

/**
 * One master step as pieces [A, B, a, k] in samples (new mix [A, B) <- old mix a + (X - A) k) and
 * the new length; null when it leaves every sample where it was; 'unmapped' when it cannot be known.
 * `trim` = the sample bounds a Trim with no part keeps, when they could be worked out.
 */
function stepPieces(op, n, sr, p, trim) {
  const t = op.type
  if (t === 'cut') {
    const part = partOf(n, sr, op.from, op.to)
    if (!part || part[1] <= part[0]) return null
    const [a, b] = part
    return { n: n - (b - a), pieces: [[0, a, 0, 1], [a, n - (b - a), b, 1]] }
  }
  if (t === 'insertSilence') {
    const part = partOf(n, sr, op.from, op.to)
    const a = part ? part[0] : 0
    const L = Math.max(0, Math.round(numOr(p.length, 0.25) * sr))
    if (!L) return null
    return { n: n + L, pieces: [[0, a, 0, 1], [a + L, n + L, a, 1]] }
  }
  if (t === 'trim') {
    const part = partOf(n, sr, op.from, op.to) || trim
    if (!part) return 'unmapped'
    const [a, b] = part
    if (b - a < 2 || (a === 0 && b === n)) return null
    return { n: b - a, pieces: [[0, b - a, a, 1]] }
  }
  if (t === 'repeat') {
    const [a, b] = partOf(n, sr, op.from, op.to) || [0, n]
    const L = b - a
    const T = Math.max(1, Math.round(numOr(p.times, 2)))
    const G = Math.max(0, Math.round(numOr(p.gap, 0) * sr))
    if (L < 1 || T < 2) return null
    const pieces = [[0, a, 0, 1]]
    for (let c = 0; c < T; c++) pieces.push([a + c * (L + G), a + c * (L + G) + L, a, 1])
    const e = a + T * L + (T - 1) * G
    pieces.push([e, e + (n - b), b, 1])
    return { n: e + (n - b), pieces }
  }
  // the 'replace' effects whose output length differs from the part (or that play it backwards)
  let out = null
  if (t === 'speed') {
    const rate = numOr(p.rate, 1)
    if (!(Math.abs(rate - 1) >= 1e-9) || !(rate > 0)) return null
    out = (L) => Math.max(1, Math.round(L / rate))
  } else if (t === 'pitch') {
    const semis = numOr(p.semitones, 0)
    if (p.keepLength !== false || !semis) return null
    const rate = Math.pow(2, semis / 12)
    out = (L) => Math.max(1, Math.round(L / rate))
  } else if (t === 'stretch') {
    const f = numOr(p.factor, 1)
    if (!(Math.abs(f - 1) >= 1e-9) || !(f > 0)) return null
    out = (L) => Math.max(1, Math.round(L * f))
  } else if (t !== 'reverse') {
    return null
  }
  if (!n) return null
  const bounds = boundsOf(n, sr, op.from, op.to)
  if (!bounds) {
    if (t === 'reverse') return { n, pieces: [[0, n, n, -1]] }
    const P = out(n)
    return { n: P, pieces: [[0, P, 0, n / P]] }
  }
  const [a, b] = bounds
  if (b - a < 2) return null
  if (t === 'reverse') return { n, pieces: [[0, a, 0, 1], [a, b, b, -1], [b, n, b, 1]] }
  const L = b - a
  const P = out(L)
  if (P === L) return null // the same length: blended in place
  // region.js: join(join(before, part, x), after, x); each join overlaps the pieces by up to x
  const x = Math.max(1, Math.round(XFADE_S * sr))
  const o1 = Math.min(x, a, P)
  const j1 = a + P - o1
  const o2 = Math.min(x, j1, n - b)
  return { n: j1 + (n - b) - o2, pieces: [[0, a, 0, 1], [a - o1, a - o1 + P, a, L / P], [j1 - o2, j1 - o2 + (n - b), b, 1]] }
}

/** M (mix -> layer time) after one more step S (new mix -> mix): new mix -> layer time. */
function compose(M, S, n) {
  const out = []
  for (let [A2, B2, a2, k2] of S) {
    if (!(B2 > A2)) continue
    // a piece that runs to the end of the sound runs on past it, for muted layers longer than the mix
    if (k2 > 0 && a2 + (B2 - A2) * k2 >= n - 0.5) B2 = Infinity
    const e2 = a2 + (B2 - A2) * k2
    const lo = Math.min(a2, e2)
    const hi = Math.max(a2, e2)
    for (const m of M) {
      const p = Math.max(lo, m.A)
      const q = Math.min(hi, m.B)
      if (!(q > p)) continue
      let X0 = A2 + (p - a2) / k2
      let X1 = A2 + (q - a2) / k2
      if (X1 < X0) [X0, X1] = [X1, X0]
      const t0 = a2 + (X0 - A2) * k2
      out.push({ A: X0, B: X1, a: m.a + (t0 - m.A) * m.k, k: m.k * k2 })
    }
  }
  return out
}

// kit/fx/edit.js trim with no part: the bounds it keeps (null when all of it is below the line).
function trimBounds(x, sr, p) {
  const n = x.length
  const thr = Math.pow(10, numOr(p.threshold, -50) / 20)
  let i0 = -1
  for (let i = 0; i < n; i++) if (Math.abs(x[i]) > thr) { i0 = i; break }
  if (i0 < 0) return null
  let i1 = i0
  for (let i = n - 1; i > i0; i--) if (Math.abs(x[i]) > thr) { i1 = i; break }
  const pad = Math.max(0, Math.round(numOr(p.pad, 0.01) * sr))
  return [Math.max(0, i0 - pad), Math.min(n, i1 + 1 + pad)]
}

// ------------------------------------------------------------------ mount ----
export function mount(el, ctx) {
  const { store, audio, api, kit } = ctx
  const LIMITS = (kit && kit.sound && kit.sound.SOUND_LIMITS) || { layers: 16, startMax: 60, seconds: 60, nameMax: 120 }
  const midiOf = (kit && kit.notes && kit.notes.midiOf) || midiFallback
  const newId = (p) => (kit && kit.sound && kit.sound.newId ? kit.sound.newId(p) : `${p}_${Math.random().toString(36).slice(2, 8)}`)

  // ---- DOM
  const root = document.createElement('div')
  root.className = 'tr'
  root.dataset.empty = 'true'
  root.innerHTML = `
<div class="tr-side">
  <div class="tr-corner"><h3 class="tr-title">Layers</h3><span class="tr-count" aria-live="polite">0</span></div>
  <div class="tr-heads" role="group" aria-label="Layers"></div>
</div>
<div class="tr-stage">
  <canvas class="tr-ruler" aria-hidden="true" title="Click or drag to move the playhead"></canvas>
  <div class="tr-bodies"></div>
  <div class="tr-sel" aria-hidden="true" hidden></div>
  <div class="tr-ph" aria-hidden="true"><span class="tr-ph-head"></span></div>
  <div class="tr-dropline" aria-hidden="true" hidden><span></span></div>
  <div class="tr-bubble" aria-hidden="true" hidden></div>
  <div class="tr-vbar" aria-hidden="true" hidden><span class="tr-vthumb"></span></div>
  <span class="tr-tag" role="note" hidden title="A Trim with no part picked comes after other whole-sound steps, so where it cuts can't be worked out here. The layers show as they are before the whole-sound steps, and the selection is not drawn on them.">Layers: before whole-sound edits</span>
</div>
<div class="tr-drop" aria-hidden="true" hidden><div class="tr-drop-card">${ICON.drop}<b>Drop to add as a layer</b><span></span></div></div>
<input type="file" class="tr-file" accept="audio/*,.wav,.mp3,.ogg,.oga,.opus,.flac,.m4a,.aac,.aif,.aiff,.webm" multiple hidden tabindex="-1">`
  el.appendChild(root)

  const $ = (s) => root.querySelector(s)
  const els = {
    count: $('.tr-count'), heads: $('.tr-heads'), stage: $('.tr-stage'), ruler: $('.tr-ruler'),
    bodies: $('.tr-bodies'), sel: $('.tr-sel'), ph: $('.tr-ph'), dropline: $('.tr-dropline'),
    bubble: $('.tr-bubble'), vbar: $('.tr-vbar'), vthumb: $('.tr-vthumb'), drop: $('.tr-drop'), tag: $('.tr-tag'),
    dropText: $('.tr-drop-card b'), dropSub: $('.tr-drop-card span'), file: $('.tr-file'),
  }

  // the add row: last row of both columns
  const addHead = document.createElement('div')
  addHead.className = 'tr-addrow-h'
  addHead.innerHTML = `<button type="button" class="tr-addbtn" aria-haspopup="menu" aria-expanded="false" title="Add a layer: generate one, compose with notes, or upload a file">${ICON.plus}<span>Layer</span></button>`
  const addBody = document.createElement('div')
  addBody.className = 'tr-addrow-b'
  addBody.innerHTML = `<p class="tr-hint">${ICON.drop}<span>Drop sound files here to add them as layers</span></p><div class="tr-chips" aria-live="polite"></div><div class="tr-chips-measure" aria-hidden="true"></div>`
  els.heads.appendChild(addHead)
  els.bodies.appendChild(addBody)
  const addBtn = addHead.querySelector('.tr-addbtn')
  const hint = addBody.querySelector('.tr-hint span')
  const chipsEl = addBody.querySelector('.tr-chips')
  const measureEl = addBody.querySelector('.tr-chips-measure')

  // menus float above everything (outside any container that clips or contains them)
  const float = document.createElement('div')
  float.className = 'tr-float'
  float.innerHTML = '<div class="tr-menu" role="menu" hidden></div>'
  document.body.appendChild(float)
  const menuEl = float.querySelector('.tr-menu')
  const toasts = new Set() // shared toasts this view opened (closed on destroy)
  function say(text, opts) {
    for (const t of toasts) if (!t.el.isConnected) toasts.delete(t)
    const t = toast(text, opts)
    toasts.add(t)
    return t
  }

  // ---- local state
  let destroyed = false
  let C = {}
  let dpr = window.devicePixelRatio || 1
  let bodyW = 0
  let dur = 0
  let render = null
  let tmap = IDENTITY // mix time -> layer time through the master steps (see "time map" above)
  const trimMemo = new WeakMap() // render -> { key, bounds } for a leading Trim with no part
  const rows = new Map() // layer id -> row
  let drag = null // moving a clip
  let gainDrag = null
  let rulerDrag = null
  let vDrag = null
  let pendingUploads = 0
  let menu = null // { kind: 'layer'|'add', id, anchor }
  let lastSoundId = null
  let lastSound = null

  // ---- colours (custom properties may hold light-dark(); a probe resolves them)
  const probe = document.createElement('span')
  probe.style.display = 'none'
  root.appendChild(probe)
  function col(expr, fb) {
    probe.style.color = fb
    probe.style.color = expr
    return getComputedStyle(probe).color
  }
  function readColors() {
    const k = (n) => ({
      face: col(`var(--tr-${n})`, '#ffc93c'),
      fill: col(`var(--tr-${n}-fill)`, '#fff0c2'),
      wave: col(`var(--tr-${n}-wave)`, '#5e3413'),
    })
    C = {
      line: col('var(--tr-line)', '#2e1a0c'),
      outline: col('var(--tr-outline)', '#2e1a0c'),
      gold: col('var(--tr-gold)', '#ffc93c'),
      ink: col('var(--tr-key-ink)', '#3d2413'),
      soft: col('var(--tr-soft)', '#7a5533'),
      grid: col('var(--tr-grid)', 'rgba(94,52,19,.10)'),
      tick: col('var(--tr-tick)', '#7a5533'),
      tickText: col('var(--tr-tick-text)', '#7a5533'),
      selRuler: col('var(--tr-gold)', '#ffc93c'),
      kind: { notes: k('notes'), audio: k('audio'), gen: k('gen') },
      font: getComputedStyle(root).getPropertyValue('--tr-font').trim() || 'Nunito, "Segoe UI", system-ui, sans-serif',
    }
  }
  readColors()
  const mq = typeof matchMedia === 'function' ? matchMedia('(prefers-color-scheme: dark)') : null
  const onScheme = () => { readColors(); queue('draw', 'ruler') }
  if (mq && mq.addEventListener) mq.addEventListener('change', onScheme)

  // ---- view helpers (the same arithmetic as the waveform, so both stay in step)
  const st = () => store.get()
  const view = () => st().view || { pxPerSec: 400, scroll: 0, spectrogram: false }
  const pps = () => clamp(Number(view().pxPerSec) || 400, MIN_PPS, MAX_PPS)
  const maxScroll = (p = pps()) => Math.max(0, dur - bodyW / p)
  const scroll = (p = pps()) => clamp(Number(view().scroll) || 0, 0, maxScroll(p))
  const timeAt = (x) => scroll() + x / pps()
  const localX = (e, node = els.bodies) => e.clientX - node.getBoundingClientRect().left
  const layers = () => (st().sound && Array.isArray(st().sound.layers) ? st().sound.layers : [])
  const layerById = (id) => layers().find((l) => l.id === id) || null
  const L = (d, id) => d.layers.find((l) => l.id === id)
  const heardSet = () => {
    const ls = layers()
    const solo = ls.filter((l) => l.solo === true)
    return new Set((solo.length ? solo : ls.filter((l) => l.mute !== true)).map((l) => l.id))
  }
  function setView(patch) { store.set({ view: { ...view(), ...patch } }) }
  function capture(node, id) { try { node.setPointerCapture(id) } catch { /* the pointer is gone */ } }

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
    if (d.has('rows')) syncRows()
    if (d.has('rows') || d.has('draw')) drawAll()
    if (d.has('rows') || d.has('ruler') || d.has('draw')) drawRuler()
    placeOverlays()
  }

  // ---- rows
  function makeRow(layer) {
    const head = document.createElement('div')
    head.className = 'tr-head'
    head.dataset.id = layer.id
    head.innerHTML = `<div class="tr-hcard">
<div class="tr-h1">
  <span class="tr-kind" aria-hidden="true"></span>
  <input class="tr-name" type="text" spellcheck="false" autocomplete="off" maxlength="${LIMITS.nameMax || 120}" aria-label="Layer name">
  <button type="button" class="tr-more" aria-haspopup="menu" aria-expanded="false" aria-label="More for this layer" title="Play alone, duplicate, move, delete">${ICON.more}</button>
</div>
<div class="tr-h2">
  <button type="button" class="tr-tog tr-mute" aria-pressed="false" title="Mute: silence this layer">M</button>
  <button type="button" class="tr-tog tr-solo" aria-pressed="false" title="Solo: hear only this layer (and other soloed ones)">S</button>
  <div class="tr-gain" role="slider" tabindex="0" aria-label="Layer volume" aria-valuemin="${DB_MIN}" aria-valuemax="${DB_MAX}" title="Volume. Drag, or use the arrow keys. Double-click for 0 dB.">
    <span class="tr-gtrack"><span class="tr-gfill"></span><span class="tr-gzero"></span><span class="tr-gthumb"></span></span>
  </div>
  <span class="tr-gval"><b>0.0</b><i>dB</i></span>
  <button type="button" class="tr-fx">${ICON.fx}<b>0</b></button>
</div></div>`
    const body = document.createElement('div')
    body.className = 'tr-body'
    body.dataset.id = layer.id
    body.tabIndex = 0
    body.setAttribute('role', 'slider')
    body.setAttribute('aria-orientation', 'horizontal')
    body.setAttribute('aria-valuemin', '0')
    body.setAttribute('aria-valuemax', String(LIMITS.startMax ?? 60))
    body.innerHTML = '<canvas class="tr-cv" aria-hidden="true"></canvas>'
    const q = (s) => head.querySelector(s)
    return {
      id: layer.id, head, body, cv: body.querySelector('canvas'), layer,
      kind: q('.tr-kind'), name: q('.tr-name'), more: q('.tr-more'), mute: q('.tr-mute'), solo: q('.tr-solo'),
      gain: q('.tr-gain'), gfill: q('.tr-gfill'), gthumb: q('.tr-gthumb'), gval: q('.tr-gval b'), fx: q('.tr-fx'),
      fxn: q('.tr-fx b'), shownKind: null,
    }
  }

  const gainPos = (db) => (clamp(db, DB_MIN, DB_MAX) - DB_MIN) / (DB_MAX - DB_MIN)
  const ZERO = gainPos(0)

  function updateRow(row, heard, selectedId) {
    const l = row.layer
    const k = KIND[l.kind] ? l.kind : 'notes'
    if (row.shownKind !== k) {
      row.shownKind = k
      row.head.dataset.kind = k
      row.body.dataset.kind = k
      row.kind.innerHTML = ICON[k]
      row.kind.title = KIND[k].what
    }
    const name = typeof l.name === 'string' && l.name.trim() ? l.name : KIND[k].name
    if (document.activeElement !== row.name) row.name.value = name
    row.name.title = name
    const sel = l.id === selectedId
    row.head.setAttribute('aria-selected', String(sel))
    row.body.dataset.selected = String(sel)
    const off = !heard.has(l.id)
    row.head.dataset.off = String(off)
    row.body.dataset.off = String(off)
    row.mute.setAttribute('aria-pressed', String(l.mute === true))
    row.solo.setAttribute('aria-pressed', String(l.solo === true))
    row.mute.setAttribute('aria-label', `Mute ${name}`)
    row.solo.setAttribute('aria-label', `Solo ${name}`)
    const db = Number(l.gainDb) || 0
    const pos = gainPos(db)
    row.gthumb.style.left = `${(pos * 100).toFixed(2)}%`
    const a = Math.min(pos, ZERO)
    const b = Math.max(pos, ZERO)
    row.gfill.style.left = `${(a * 100).toFixed(2)}%`
    row.gfill.style.width = `${((b - a) * 100).toFixed(2)}%`
    row.gain.dataset.sign = db > 0.05 ? 'up' : db < -0.05 ? 'down' : 'zero'
    row.gval.textContent = dbText(db)
    row.gain.setAttribute('aria-valuenow', String(Math.round(db * 10) / 10))
    row.gain.setAttribute('aria-valuetext', `${dbText(db)} dB`)
    const fx = Array.isArray(l.fx) ? l.fx : []
    const offFx = fx.filter((op) => op && op.on === false).length
    row.fxn.textContent = String(fx.length)
    row.fx.dataset.n = String(fx.length)
    row.fx.title = fx.length
      ? `${fx.length} effect${fx.length === 1 ? '' : 's'} on this layer${offFx ? ` (${offFx} switched off)` : ''}. Click to open them.`
      : 'No effects on this layer yet. Click to add one.'
    row.fx.setAttribute('aria-label', fx.length ? `${fx.length} effects on ${name}` : `Add effects to ${name}`)
    row.body.setAttribute('aria-label', `Start time of ${name}. Drag, or use the left and right arrows.`)
    row.body.setAttribute('aria-valuenow', String(Number(l.start) || 0))
    row.body.setAttribute('aria-valuetext', `starts at ${secText(Number(l.start) || 0)}`)
    row.more.setAttribute('aria-label', `More for ${name}`)
  }

  function syncRows() {
    const s = st().sound
    const ls = layers()
    const soundChanged = st().soundId !== lastSoundId
    lastSoundId = st().soundId
    root.dataset.empty = s ? 'false' : 'true'
    els.count.textContent = String(ls.length)
    els.count.hidden = !s
    addBtn.disabled = !s || ls.length >= LIMITS.layers
    addBtn.title = !s ? 'Open a sound first'
      : ls.length >= LIMITS.layers ? `A sound holds at most ${LIMITS.layers} layers.` : 'Add a layer: generate one, compose with notes, or upload a file'
    hint.textContent = !s ? 'Open a sound to see its layers'
      : ls.length ? 'Drop sound files here to add them as layers' : 'No layers yet. Add one, or drop a sound file here'
    const animate = !soundChanged && !reducedMotion()
    const ids = new Set(ls.map((l) => l.id))
    for (const [id, row] of rows) {
      if (ids.has(id)) continue
      rows.delete(id)
      if (animate) {
        row.head.classList.add('tr-leaving')
        row.body.classList.add('tr-leaving')
        setTimeout(() => { row.head.remove(); row.body.remove() }, 200)
      } else { row.head.remove(); row.body.remove() }
    }
    // where each existing row was, for a smooth reorder
    const before = new Map()
    if (animate) for (const [id, row] of rows) before.set(id, row.head.offsetTop)
    const heard = heardSet()
    const selectedId = st().layerId
    const focused = root.contains(document.activeElement) ? document.activeElement : null
    let prevHead = null
    let prevBody = null
    ls.forEach((l) => {
      let row = rows.get(l.id)
      if (!row) {
        row = makeRow(l)
        rows.set(l.id, row)
        if (animate) { row.head.classList.add('tr-entering'); row.body.classList.add('tr-entering') }
        const clean = () => { row.head.classList.remove('tr-entering'); row.body.classList.remove('tr-entering') }
        row.head.addEventListener('animationend', clean, { once: true })
      }
      row.layer = l
      updateRow(row, heard, selectedId)
      // order: right after the previous one (or first), always before the add row
      const wantHead = prevHead ? prevHead.nextSibling : els.heads.firstChild
      if (wantHead !== row.head) els.heads.insertBefore(row.head, wantHead)
      const wantBody = prevBody ? prevBody.nextSibling : els.bodies.firstChild
      if (wantBody !== row.body) els.bodies.insertBefore(row.body, wantBody)
      prevHead = row.head
      prevBody = row.body
    })
    if (focused && focused.isConnected && document.activeElement !== focused) focused.focus({ preventScroll: true })
    if (animate && before.size) {
      for (const [id, top] of before) {
        const row = rows.get(id)
        if (!row) continue
        const dy = top - row.head.offsetTop
        if (Math.abs(dy) < 1 || row.head.classList.contains('tr-entering')) continue
        for (const n of [row.head, row.body]) {
          n.style.transition = 'none'
          n.style.transform = `translateY(${dy}px)`
        }
        void row.head.offsetHeight
        for (const n of [row.head, row.body]) {
          n.style.transition = 'transform .22s cubic-bezier(.2,.8,.3,1)'
          n.style.transform = ''
          n.addEventListener('transitionend', () => { n.style.transition = '' }, { once: true })
        }
      }
    }
    if (soundChanged) { els.heads.scrollTop = 0; els.bodies.scrollTop = 0; closeMenu() }
    updateVbar()
  }

  function syncData() {
    const s = st().sound
    render = s ? store.render() : null
    dur = render && render.mix ? render.mix.length / SR : 0
    tmap = buildMap(s)
    root.dataset.premaster = String(tmap.unmapped)
    els.tag.hidden = !tmap.unmapped
  }

  // The master chain as a time map (see "time map" at the top). The mix it starts from is the
  // heard layers placed at their starts, exactly as kit/sound.js renderSound builds it.
  function buildMap(s) {
    if (!s || !render || !render.layers || !Array.isArray(s.layers)) return IDENTITY
    const ops = (Array.isArray(s.fx) ? s.fx : []).filter((op) => op && typeof op === 'object' && op.on !== false)
    if (!ops.length) return IDENTITY
    const ls = s.layers.filter((l) => l && typeof l === 'object')
    const solo = ls.filter((l) => l.solo === true)
    const playing = solo.length ? solo : ls.filter((l) => l.mute !== true)
    const extent = (list) => list.reduce((m, l) => {
      const x = render.layers[l.id]
      return Math.max(m, Math.round((Number(l.start) || 0) * SR) + (x ? x.length : 0))
    }, 0)
    let n = playing.length ? extent(playing) : extent(ls)
    if (!n) return IDENTITY // an empty mix: the master steps do not run
    let M = IDENTITY.pieces
    let moved = false
    for (let i = 0; i < ops.length; i++) {
      const op = ops[i]
      let p = op.params && typeof op.params === 'object' ? op.params : {}
      try { if (kit && kit.fx && kit.fx.clampParams && kit.fx.OPS && kit.fx.OPS[op.type]) p = kit.fx.clampParams(op.type, p) } catch { /* the raw params */ }
      let trim = null
      if (op.type === 'trim' && op.from == null && op.to == null) {
        // where it cuts depends on the audio it gets: known only when nothing ran before it
        if (i > 0) return UNMAPPED
        trim = leadingTrim(s, playing.length ? playing : ls, n, p)
        if (!trim) continue // all of it below the line: Trim leaves the sound as it is
      }
      const step = stepPieces(op, n, SR, p, trim)
      if (step === 'unmapped') return UNMAPPED
      if (!step) continue
      M = compose(M, step.pieces, n)
      n = step.n
      moved = true
    }
    if (!moved) return IDENTITY
    return { pieces: M.map((m) => ({ A: m.A / SR, B: m.B / SR, a: m.a / SR, k: m.k })), identity: false, unmapped: false }
  }
  // the bounds a Trim with no part keeps when it is the first master step (its input is the plain mix)
  function leadingTrim(s, playing, n, p) {
    const key = `${p.threshold}|${p.pad}|${playing.map((l) => `${l.id}@${Number(l.start) || 0}`).join(',')}`
    const hit = trimMemo.get(render)
    if (hit && hit.key === key) return hit.bounds
    const mix = new Float32Array(n)
    for (const l of playing) {
      const x = render.layers[l.id]
      if (!x) continue
      const o = Math.round((Number(l.start) || 0) * SR)
      for (let i = 0, m = Math.min(x.length, n - o); i < m; i++) mix[o + i] += x[i]
    }
    const bounds = trimBounds(mix, SR, p)
    trimMemo.set(render, { key, bounds })
    return bounds
  }
  /** Mix time of pre-master time t (where its audio is heard now), or null when a step removed it. */
  function toMix(t) {
    for (const pc of tmap.pieces) {
      const T = pc.A + (t - pc.a) / pc.k
      if (T >= pc.A - 1e-9 && T < pc.B) return T
    }
    return null
  }
  /** Pre-master time of mix time T (the audio a layer starting there would line up with). */
  function fromMix(T) {
    for (const pc of tmap.pieces) if (T >= pc.A && T < pc.B) return pc.a + (T - pc.A) * pc.k
    return T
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

  const STEPS = [0.001, 0.002, 0.005, 0.01, 0.02, 0.05, 0.1, 0.2, 0.25, 0.5, 1, 2, 5, 10, 15, 30, 60, 120, 300]
  function ticks(p) {
    let major = STEPS[STEPS.length - 1]
    for (const s of STEPS) if (s * p >= 74) { major = s; break }
    const minor = String(major).startsWith('25') ? major / 5 : String(major).startsWith('2') ? major / 4 : major / 5
    return { major, minor }
  }
  const tickLabel = (t, major) => {
    const d = (String(major).split('.')[1] || '').length
    const v = Math.abs(t) < 1e-9 ? 0 : t
    return `${v.toFixed(d)}${v === 0 ? ' s' : ''}`
  }

  /** The layer's own render (from its start) and how long it lasts, in seconds. */
  function layerSamples(l) {
    const x = render && render.layers ? render.layers[l.id] : null
    if (x && x.length) return { x, len: x.length / SR }
    if (l.kind === 'audio' && l.audio) return { x: null, len: Number(l.audio.duration) || 0 }
    return { x: null, len: 0 }
  }
  const isEmptyNotes = (l) => l.kind === 'notes' && (!Array.isArray(l.notes) || !l.notes.length)
  /**
   * Where layer `l` is heard on the mix: `segs` (pieces of the time map cut to the layer: mix
   * seconds [A, B) show its audio from pre-master time a + (T - A) k), the span they cover
   * (from, to), its own length, and `hidden` when whole-sound steps removed all of it.
   */
  function clipSpan(l) {
    const { len } = layerSamples(l)
    const start = Number(l.start) || 0
    const end = start + (isEmptyNotes(l) ? EMPTY_SECONDS : Math.max(len, 0.005))
    const segs = []
    let from = Infinity
    let to = -Infinity
    for (const pc of tmap.pieces) {
      let T0 = pc.A + (start - pc.a) / pc.k
      let T1 = pc.A + (end - pc.a) / pc.k
      if (T1 < T0) [T0, T1] = [T1, T0]
      T0 = Math.max(T0, pc.A)
      T1 = Math.min(T1, pc.B)
      if (!(T1 - T0 > 1e-9)) continue
      segs.push({ A: T0, B: T1, a: pc.a + (T0 - pc.A) * pc.k, k: pc.k })
      from = Math.min(from, T0)
      to = Math.max(to, T1)
    }
    if (!segs.length) return { from: start, to: start, len, start, segs, hidden: true }
    return { from, to, len, start, segs, hidden: false }
  }
  /** Pre-master seconds per mix second where the layer begins (a drag of 1 s on the ruler moves its start by this). */
  function slopeAt(l) {
    const t = Number(l.start) || 0
    for (const pc of tmap.pieces) {
      const T = pc.A + (t - pc.a) / pc.k
      if (T >= pc.A - 1e-9 && T < pc.B) return pc.k
    }
    return 1
  }

  function drawAll() {
    const p = pps()
    const sc = scroll(p)
    const selectedId = st().layerId
    for (const row of rows.values()) drawLane(row, p, sc, row.layer.id === selectedId)
  }

  function roundRect(g, x, y, w, h, r) {
    g.beginPath()
    if (g.roundRect) g.roundRect(x, y, w, h, r)
    else g.rect(x, y, w, h)
  }

  function drawLane(row, p, sc, selected) {
    const { w, h, W, H, g } = sizeCanvas(row.cv)
    g.setTransform(1, 0, 0, 1, 0, 0)
    g.clearRect(0, 0, W, H)
    if (!w || !h) return
    g.setTransform(dpr, 0, 0, dpr, 0, 0)
    // grid on the major ticks
    const { major } = ticks(p)
    g.fillStyle = C.grid
    const endT = sc + w / p
    for (let i = Math.ceil(sc / major - 1e-6), t = i * major; t <= endT + 1e-9; i++, t = i * major) {
      g.fillRect(Math.round((t - sc) * p), 0, 1, h)
    }
    const l = row.layer
    const kc = C.kind[l.kind] || C.kind.notes
    const span = clipSpan(l)
    const name = typeof l.name === 'string' && l.name.trim() ? l.name.trim() : (KIND[l.kind] || KIND.notes).name
    if (span.hidden) {
      // every part of it was cut out by a whole-sound step: say so where the clip would start
      g.font = `800 12px ${C.font}`
      g.textBaseline = 'middle'
      g.fillStyle = C.soft
      g.fillText(ellipsize(g, `${name} · cut out of the whole sound`, w - LABEL_X - 8), LABEL_X, h / 2)
      return
    }
    const x0 = (span.from - sc) * p
    const x1 = (span.to - sc) * p
    if (x1 < -8 || x0 > w + 8) return
    const y0 = 6
    const y1 = h - 6
    const cx0 = Math.max(x0, -12)
    const cx1 = Math.min(x1, w + 12)
    const empty = isEmptyNotes(l)
    // the clip
    roundRect(g, cx0, y0, cx1 - cx0, y1 - y0, 8)
    g.fillStyle = kc.fill
    g.globalAlpha = empty ? 0.55 : 1
    g.fill()
    g.globalAlpha = 1
    g.save()
    roundRect(g, cx0, y0, cx1 - cx0, y1 - y0, 8)
    g.clip()
    const top = y0 + 17 // under the name strip
    const bot = y1 - 3
    const { x } = layerSamples(l)
    if (l.kind === 'notes') {
      if (x) drawWave(g, x, span, p, sc, w, top, bot, kc.wave, 0.16)
      drawNotes(g, l, span, p, sc, top + 2, bot - 2)
    } else if (x) {
      drawWave(g, x, span, p, sc, w, top, bot, kc.wave, 1)
    }
    // the name strip, its label held in view when the clip starts off to the left, and clear of
    // the playhead's handle when that stands at the start
    g.fillStyle = kc.face
    g.fillRect(cx0, y0, cx1 - cx0, 16)
    g.fillStyle = C.outline
    g.globalAlpha = 0.85
    g.fillRect(cx0, y0 + 16, cx1 - cx0, 1.5)
    g.globalAlpha = 1
    const lx = Math.max(x0 + 7, LABEL_X)
    const room = x1 - lx - 6
    if (room > 14) {
      let label = name
      if (l.kind === 'gen' && kit && kit.gen && kit.gen.describe) {
        try { const d = kit.gen.describe(l.gen); if (d && !d.startsWith('Unknown')) label = `${label} · ${d.split(' · ').slice(1).join(' · ')}` } catch { /* label stays */ }
      }
      if (empty) label = `${label} · empty: add notes below`
      else if (l.kind === 'audio' && !x) label = `${label} · loading…`
      g.font = `800 11.5px ${C.font}`
      g.textBaseline = 'middle'
      g.fillStyle = C.ink
      g.fillText(ellipsize(g, label, room), lx, y0 + 8.5)
    }
    g.restore()
    // the outline
    roundRect(g, cx0 + 0.75, y0 + 0.75, cx1 - cx0 - 1.5, y1 - y0 - 1.5, 7.5)
    if (empty) g.setLineDash([5, 4])
    g.lineWidth = 1.5
    g.strokeStyle = C.line
    g.stroke()
    g.setLineDash([])
    if (selected) {
      roundRect(g, cx0 - 1.5, y0 - 1.5, cx1 - cx0 + 3, y1 - y0 + 3, 9.5)
      g.lineWidth = 3
      g.strokeStyle = C.gold
      g.stroke()
    }
  }

  function ellipsize(g, text, room) {
    if (g.measureText(text).width <= room) return text
    let lo = 0
    let hi = text.length
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1
      if (g.measureText(`${text.slice(0, mid)}…`).width <= room) lo = mid
      else hi = mid - 1
    }
    return lo ? `${text.slice(0, lo)}…` : ''
  }

  // The layer's own render, drawn piece by piece where the master steps put it on the mix.
  function drawWave(g, x, span, p, sc, w, top, bot, color, alpha) {
    const pk = peaksOf(x)
    const mid = (top + bot) / 2
    const amp = (bot - top) / 2
    const pd = p * dpr
    const M = mid * dpr
    const A = amp * dpr
    g.save()
    g.setTransform(1, 0, 0, 1, 0, 0)
    g.globalAlpha = alpha
    g.fillStyle = color
    for (const sg of span.segs) {
      const ix0 = Math.max(0, Math.floor((sg.A - sc) * pd))
      const ix1 = Math.min(Math.ceil(w * dpr), Math.ceil((sg.B - sc) * pd))
      for (let X = ix0; X < ix1; X++) {
        // the mix seconds this device pixel covers, inside the piece, back to the layer's own samples
        const T0 = Math.max(sg.A, sc + X / pd)
        const T1 = Math.min(sg.B, sc + (X + 1) / pd)
        if (!(T1 > T0)) continue
        const u0 = (sg.a + (T0 - sg.A) * sg.k - span.start) * SR
        const u1 = (sg.a + (T1 - sg.A) * sg.k - span.start) * SR
        const i0 = Math.floor(Math.min(u0, u1))
        const i1 = Math.max(i0 + 1, Math.floor(Math.max(u0, u1)))
        if (i1 <= 0 || i0 >= x.length) continue
        const r = rangeOf(x, pk, i0, i1)
        const a = M - shape(r.hi) * A
        const b = M - shape(r.lo) * A
        g.fillRect(X, Math.floor(a), 1, Math.max(1, Math.ceil(b) - Math.floor(a)))
      }
    }
    g.restore()
  }

  function drawNotes(g, l, span, p, sc, top, bot) {
    const notes = Array.isArray(l.notes) ? l.notes : []
    if (!notes.length) return
    const INST = (kit && kit.render && kit.render.INSTRUMENTS) || {}
    const pitched = []
    const flat = []
    let lo = Infinity
    let hi = -Infinity
    for (const n of notes) {
      if (!n || typeof n !== 'object') continue
      const info = INST[n.v]
      let m = null
      let m2 = null
      if (!info || info.pitched !== false) {
        try { m = midiOf(n.n) } catch { m = null }
        if (n.to != null) { try { m2 = midiOf(n.to) } catch { m2 = null } }
      }
      if (m == null) { flat.push(n); continue }
      pitched.push({ n, m, m2 })
      lo = Math.min(lo, m, m2 ?? m)
      hi = Math.max(hi, m, m2 ?? m)
    }
    const flatH = flat.length ? 8 : 0
    const pTop = top
    const pBot = bot - (flatH ? flatH + 3 : 0)
    if (pitched.length) {
      if (hi - lo < 12) { const c = (hi + lo) / 2; lo = c - 6; hi = c + 6 }
      lo -= 1
      hi += 1
    }
    const yOf = (m) => pBot - ((m - lo) / (hi - lo)) * (pBot - pTop)
    const barH = clamp((pBot - pTop) / 6, 4, 6)
    const start = Number(l.start) || 0
    const caps = []
    // One note, through each piece of the time map it shows in: the strike (a key cap) where its
    // attack is heard, and the ring-out (a thin line that fades, and bends for a glide) wherever
    // some of it is heard, cut short, moved, repeated or played backwards as the master steps say.
    const draw = (n, ya, yb, color) => {
      const ta = start + (Number(n.at) || 0)
      const tb = ta + Math.max(0.005, Number(n.len) || 0)
      const lv = clamp(Number(n.lv ?? 1), 0, 1)
      for (const sg of span.segs) {
        const sa = sg.a
        const sb = sg.a + (sg.B - sg.A) * sg.k
        const ia = Math.min(sa, sb)
        const ib = Math.max(sa, sb)
        const lo = Math.max(ta, ia)
        const hi = Math.min(tb, ib)
        if (hi < lo) continue
        const struck = ta >= ia - 1e-9 && ta < ib
        if (!struck && !(hi > lo)) continue
        const xOf = (t) => (sg.A + (t - sg.a) / sg.k - sc) * p
        const yAt = (t) => ya + (yb - ya) * ((t - ta) / (tb - ta))
        const xs = xOf(lo)
        const dir = sg.k < 0 ? -1 : 1
        let xe = xOf(hi)
        if (struck && Math.abs(xe - xs) < 3) xe = xs + 3 * dir
        if (Math.max(xs, xe) < -2 || Math.min(xs, xe) > bodyW + 2) continue
        const capW = struck ? Math.min(Math.abs(xe - xs), 9) : 0
        const from = xs + (capW - 1) * dir
        if (Math.abs(xe - from) > 0.5) {
          const fade = 1 - (lo - ta) / (tb - ta) // a piece that starts after the attack starts fainter
          const grad = g.createLinearGradient(from, 0, xe, 0)
          grad.addColorStop(0, color)
          grad.addColorStop(1, 'rgba(0,0,0,0)')
          g.globalAlpha = (0.3 + 0.4 * lv) * clamp(fade, 0.15, 1)
          g.strokeStyle = grad
          g.lineWidth = 1.75
          g.lineCap = 'round'
          g.beginPath()
          g.moveTo(from, yAt(lo))
          g.lineTo(xe, yAt(hi))
          g.stroke()
        }
        if (struck) caps.push([dir > 0 ? xs : xs - capW, ya, capW, color, lv])
      }
    }
    for (const { n, m, m2 } of pitched) draw(n, yOf(m), yOf(m2 ?? m), INSTRUMENT_COLORS[n.v] || C.gold)
    if (flat.length) {
      const y = bot - flatH / 2
      for (const n of flat) draw(n, y, y, INSTRUMENT_COLORS[n.v] || C.gold)
    }
    // the strikes on top: a solid key cap each
    g.lineWidth = 1.3
    g.strokeStyle = C.outline
    for (const [xa, ya, capW, color, lv] of caps) {
      g.globalAlpha = 0.55 + 0.45 * lv
      roundRect(g, xa, ya - barH / 2, capW, barH, Math.min(2.5, barH / 2))
      g.fillStyle = color
      g.fill()
      g.globalAlpha = 1
      g.stroke()
    }
    g.globalAlpha = 1
  }

  function drawRuler() {
    const { w, W, H, g } = sizeCanvas(els.ruler)
    g.setTransform(1, 0, 0, 1, 0, 0)
    g.clearRect(0, 0, W, H)
    if (!st().sound || !w) return
    g.setTransform(dpr, 0, 0, dpr, 0, 0)
    const h = H / dpr
    const p = pps()
    const sc = scroll(p)
    const sel = st().selection
    if (sel && sel.to > sel.from) {
      g.fillStyle = C.selRuler
      g.globalAlpha = 0.85
      const a = (sel.from - sc) * p
      g.fillRect(a, h - 6, Math.max(1, (sel.to - sel.from) * p), 6)
      g.globalAlpha = 1
    }
    const { major, minor } = ticks(p)
    const endT = sc + w / p
    g.fillStyle = C.tick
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
    // the same rule as the waveform's ruler (wave.js): the first label starts clear of the playhead's
    // handle at 0, and a label that would not fit whole is left out
    const firstX = 19
    for (let i = Math.ceil(sc / major - 1e-6), t = i * major; t <= endT + 1e-9; i++, t = i * major) {
      const x = Math.round((t - sc) * p)
      const text = tickLabel(t, major)
      const lx = x < firstX - 4 ? firstX : x + 4
      if (lx + g.measureText(text).width > w - 3) continue
      g.fillText(text, lx, h / 2 - 3)
    }
  }

  // playhead, selection band, drop line, scroll bar
  function placeOverlays() {
    const s = st().sound
    const p = pps()
    const sc = scroll(p)
    const ph = Number(st().playhead) || 0
    const x = (ph - sc) * p
    const showPh = Boolean(s) && dur > 0
    els.ph.hidden = !showPh
    if (showPh) {
      els.ph.style.transform = `translateX(${x.toFixed(1)}px)`
      els.ph.dataset.out = String(x < -2 || x > bodyW + 2)
    }
    const sel = st().selection
    // lanes shown before the whole-sound steps are on another clock: a band there would point at other audio
    const showSel = Boolean(s) && sel && sel.to > sel.from && !tmap.unmapped
    els.sel.hidden = !showSel
    if (showSel) {
      const a = clamp((sel.from - sc) * p, -4, bodyW + 4)
      const b = clamp((sel.to - sc) * p, -4, bodyW + 4)
      els.sel.style.transform = `translateX(${a.toFixed(1)}px)`
      els.sel.style.width = `${Math.max(0, b - a).toFixed(1)}px`
    }
    updateVbar()
  }

  // ---- vertical scrolling (both columns move together; no native bars, so the time axis never shifts)
  function lanesScrollTo(top) {
    const max = Math.max(0, els.bodies.scrollHeight - els.bodies.clientHeight)
    const v = clamp(Math.round(top), 0, max)
    els.heads.scrollTop = v
    els.bodies.scrollTop = v
    updateVbar()
  }
  function updateVbar() {
    const total = els.bodies.scrollHeight
    const vis = els.bodies.clientHeight
    const over = total > vis + 1
    els.vbar.hidden = !over
    if (!over) return
    const th = Math.max(24, (vis / total) * vis)
    const top = (els.bodies.scrollTop / (total - vis)) * (vis - th)
    els.vbar.style.top = `${els.bodies.offsetTop}px`
    els.vbar.style.height = `${vis}px`
    els.vthumb.style.height = `${th.toFixed(1)}px`
    els.vthumb.style.transform = `translateY(${top.toFixed(1)}px)`
  }
  let revealLater = 0
  function revealRow(id, tries = 4) {
    const row = id === 'add' ? { body: addBody } : rows.get(id)
    if (!row) return
    // lanes still growing in (or shrinking out) have no final height yet: look again once they do
    clearTimeout(revealLater)
    if (tries > 0 && els.bodies.querySelector('.tr-entering, .tr-leaving')) {
      revealLater = setTimeout(() => { if (!destroyed) revealRow(id, tries - 1) }, 260)
      return
    }
    const t = row.body.offsetTop
    let b = t + row.body.offsetHeight
    // while upload chips show, the last lane (where new files land) brings the chips into view with it
    const ls = layers()
    if (id !== 'add' && addBody.dataset.busy && ls.length && ls[ls.length - 1].id === id) b = addBody.offsetTop + addBody.offsetHeight
    const st0 = els.bodies.scrollTop
    const vis = els.bodies.clientHeight
    if (t < st0) lanesScrollTo(t)
    else if (b > st0 + vis) lanesScrollTo(b - vis)
  }

  // ---- zoom and time scroll (written to the shared view)
  let anim = 0
  let animTarget = null
  const viewTarget = () => animTarget || { p: pps(), s: scroll() }
  function stopAnim() { cancelAnimationFrame(anim); anim = 0; animTarget = null }
  function zoomTo(np, anchorX, animate) {
    if (!st().sound || !bodyW || !dur) return
    animate = animate && !reducedMotion()
    if (!animate) stopAnim()
    const cur = viewTarget()
    np = clamp(np, MIN_PPS, MAX_PPS)
    const t = cur.s + anchorX / cur.p
    const ns = clamp(t - anchorX / np, 0, Math.max(0, dur - bodyW / np))
    if (animate) animateView(np, ns, { t, x: anchorX })
    else setView({ pxPerSec: Math.round(np * 100) / 100, scroll: round4(ns) })
  }
  function animateView(np, ns, anchor) {
    cancelAnimationFrame(anim)
    const p0 = pps()
    const s0 = scroll(p0)
    const t0 = performance.now()
    const lp0 = Math.log(p0)
    const lp1 = Math.log(np)
    animTarget = { p: np, s: ns }
    const step = (now) => {
      if (destroyed) return
      const k = clamp((now - t0) / 180, 0, 1)
      const e = 1 - Math.pow(1 - k, 3)
      const p = k >= 1 ? np : Math.exp(lp0 + (lp1 - lp0) * e)
      const s = k >= 1 ? ns
        : anchor ? clamp(anchor.t - anchor.x / p, 0, Math.max(0, dur - bodyW / p)) : s0 + (ns - s0) * e
      setView({ pxPerSec: Math.round(p * 100) / 100, scroll: round4(Math.max(0, s)) })
      if (k < 1) anim = requestAnimationFrame(step)
      else { anim = 0; animTarget = null }
    }
    anim = requestAnimationFrame(step)
  }
  function zoomAnchor() {
    const p = pps()
    const x = ((Number(st().playhead) || 0) - scroll(p)) * p
    return x > 0 && x <= bodyW ? x : bodyW / 2
  }
  function zoomIn() { zoomTo(viewTarget().p * ZOOM_STEP, zoomAnchor(), true) }
  function zoomOut() { zoomTo(viewTarget().p / ZOOM_STEP, zoomAnchor(), true) }
  function fitView(animate = true) {
    if (!bodyW || !dur) return
    const np = clamp(bodyW / (dur * 1.015), MIN_PPS, MAX_PPS)
    if (animate && !reducedMotion()) animateView(np, 0, null)
    else { stopAnim(); setView({ pxPerSec: Math.round(np * 100) / 100, scroll: 0 }) }
  }

  function onWheel(e) {
    if (!st().sound) return
    const unit = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? 400 : 1
    const dy = e.deltaY * unit
    const dx = e.deltaX * unit
    const inStage = els.stage.contains(e.target)
    if (e.ctrlKey || e.metaKey) {
      e.preventDefault()
      const k = Math.abs(dy) < 40 ? 0.012 : 0.0022
      zoomTo(pps() * Math.exp(-dy * k), clamp(localX(e), 0, bodyW), false)
      return
    }
    const p = pps()
    const sideways = e.shiftKey || Math.abs(dx) > Math.abs(dy)
    const overflowY = els.bodies.scrollHeight > els.bodies.clientHeight + 1
    if (!sideways && overflowY) {
      const before = els.bodies.scrollTop
      lanesScrollTo(before + dy)
      if (els.bodies.scrollTop !== before) e.preventDefault()
      return
    }
    if (!inStage || maxScroll(p) <= 0) return
    const d = sideways ? (Math.abs(dx) > Math.abs(dy) ? dx : dy) : dy
    if (!d) return
    e.preventDefault()
    stopAnim()
    setView({ scroll: round4(clamp(scroll(p) + d / p, 0, maxScroll(p))) })
  }

  // ---- selecting a layer
  function select(id) {
    const l = layerById(id)
    if (!l) return
    const k = KIND[l.kind] || KIND.notes
    store.set({ layerId: id, detailTab: k.tab, fxTarget: id })
  }

  // ---- edits, coalesced to one per animation frame while dragging
  let pendingEdit = null
  let editRaf = 0
  function editSoon(label, fn, merge) {
    pendingEdit = { label, fn, merge, sid: st().soundId }
    if (!editRaf) editRaf = requestAnimationFrame(flushEdit)
  }
  function flushEdit() {
    cancelAnimationFrame(editRaf)
    editRaf = 0
    const e = pendingEdit
    pendingEdit = null
    if (e && !destroyed && e.sid === st().soundId) store.edit(e.label, e.fn, { merge: e.merge })
  }

  // ---- moving a clip
  function hitClip(row, e) {
    const l = layerById(row.id) || row.layer
    const span = clipSpan(l)
    if (span.hidden) return false
    const p = pps()
    const sc = scroll(p)
    const x = localX(e, row.body)
    const y = e.clientY - row.body.getBoundingClientRect().top
    return x >= (span.from - sc) * p - 2 && x <= (span.to - sc) * p + 2 && y >= 3 && y <= row.body.clientHeight - 3
  }
  function maxStart(l) {
    const { len } = clipSpan(l)
    return Math.max(0, Math.min(LIMITS.startMax ?? 60, (LIMITS.seconds ?? 60) - len))
  }
  function onBodyDown(e) {
    const bodyEl = e.target.closest('.tr-body')
    if (!bodyEl || e.button !== 0) return
    const row = rows.get(bodyEl.dataset.id)
    if (!row) return
    closeMenu()
    if (st().layerId !== row.id) select(row.id)
    // the whole lane is a handle for its layer: grab the clip or anywhere beside it
    e.preventDefault()
    bodyEl.focus({ preventScroll: true })
    capture(bodyEl, e.pointerId)
    const l = layerById(row.id) || row.layer
    // k: the start moves by this many seconds per second dragged on the ruler (not 1 under a whole-sound speed or stretch)
    drag = { id: row.id, pid: e.pointerId, x0: e.clientX, start0: Number(l.start) || 0, moved: false, el: bodyEl, max: maxStart(l), k: slopeAt(l) }
  }
  function onBodyMove(e) {
    const bodyEl = e.target.closest('.tr-body')
    if (drag && drag.pid === e.pointerId) {
      const dx = e.clientX - drag.x0
      if (!drag.moved && Math.abs(dx) < DRAG_PX) return
      if (!drag.moved) { drag.moved = true; root.dataset.drag = 'clip' }
      let ns = drag.start0 + (dx / pps()) * drag.k
      if (!e.altKey) ns = Math.round(ns / SNAP) * SNAP
      ns = round4(clamp(ns, 0, drag.max))
      const id = drag.id
      const l = layerById(id)
      if (l && Math.abs((Number(l.start) || 0) - ns) > 1e-6) {
        editSoon('Move layer', (d) => { const t = L(d, id); if (t) t.start = ns }, `move-${id}`)
      }
      showBubble(drag.el, ns, e.altKey)
      return
    }
    if (bodyEl) {
      const row = rows.get(bodyEl.dataset.id)
      const over = row && hitClip(row, e) ? 'clip' : ''
      if (bodyEl.dataset.over !== over) bodyEl.dataset.over = over
    }
  }
  function onBodyUp(e) {
    if (!drag || drag.pid !== e.pointerId) return
    const d = drag
    drag = null
    delete root.dataset.drag
    try { d.el.releasePointerCapture(e.pointerId) } catch { /* released */ }
    if (pendingEdit) flushEdit()
    store.endMerge()
    els.bubble.hidden = true
  }
  function showBubble(bodyEl, start, fine) {
    const p = pps()
    const T = toMix(start) // where that start is heard on the mix, after the whole-sound steps
    const x = ((T == null ? start : T) - scroll(p)) * p
    els.bubble.hidden = false
    els.bubble.textContent = `Starts at ${secText(start, fine)}`
    const top = bodyEl.offsetTop - els.bodies.scrollTop + els.bodies.offsetTop
    els.bubble.style.transform = `translate(${clamp(x, 0, bodyW - 40).toFixed(1)}px, ${top.toFixed(1)}px)`
  }
  function onBodyKey(e) {
    const bodyEl = e.target.closest('.tr-body')
    if (!bodyEl || e.target !== bodyEl) return
    const row = rows.get(bodyEl.dataset.id)
    if (!row) return
    const k = e.key
    if (k === 'ArrowLeft' || k === 'ArrowRight') {
      const step = e.shiftKey ? 0.1 : SNAP
      const l = layerById(row.id)
      if (!l) return
      const ns = round4(clamp((Number(l.start) || 0) + (k === 'ArrowLeft' ? -step : step), 0, maxStart(l)))
      if (Math.abs(ns - (Number(l.start) || 0)) > 1e-6) {
        const id = row.id
        store.edit('Move layer', (d) => { const t = L(d, id); if (t) t.start = ns }, { merge: `move-${id}` })
      }
      if (st().layerId !== row.id) select(row.id)
    } else if (k === 'Enter') {
      select(row.id)
    } else if (k === 'm' || k === 'M') {
      toggle(row.id, 'mute')
    } else if (k === 's' || k === 'S') {
      if (e.ctrlKey || e.metaKey) return
      toggle(row.id, 'solo')
    } else return
    e.preventDefault()
    e.stopPropagation()
  }
  function onBodyKeyUp(e) {
    if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') store.endMerge()
  }

  // ---- header controls
  function toggle(id, key) {
    const l = layerById(id)
    if (!l) return
    const on = l[key] !== true
    const label = key === 'mute' ? (on ? 'Mute layer' : 'Unmute layer') : (on ? 'Solo layer' : 'Unsolo layer')
    store.edit(label, (d) => { const t = L(d, id); if (t) t[key] = on })
  }
  function setGain(id, db) {
    db = Math.round(clamp(db, DB_MIN, DB_MAX) * 10) / 10
    const l = layerById(id)
    if (!l || Math.abs((Number(l.gainDb) || 0) - db) < 1e-6) return
    editSoon('Layer volume', (d) => { const t = L(d, id); if (t) t.gainDb = db }, `gain-${id}`)
  }
  function gainFromX(gainEl, clientX) {
    const r = gainEl.getBoundingClientRect()
    const pad = 8
    const k = clamp((clientX - r.left - pad) / Math.max(1, r.width - pad * 2), 0, 1)
    let db = DB_MIN + k * (DB_MAX - DB_MIN)
    db = Math.round(db * 2) / 2
    if (Math.abs(db) <= 0.75) db = 0 // a small magnet at 0 dB
    return db
  }
  function onHeadsDown(e) {
    const gainEl = e.target.closest('.tr-gain')
    const head = e.target.closest('.tr-head')
    if (head && st().layerId !== head.dataset.id) select(head.dataset.id)
    if (!gainEl || e.button !== 0) return
    const id = gainEl.closest('.tr-head').dataset.id
    e.preventDefault()
    gainEl.focus({ preventScroll: true })
    capture(gainEl, e.pointerId)
    gainDrag = { id, pid: e.pointerId, el: gainEl }
    gainEl.dataset.active = 'true'
    setGain(id, gainFromX(gainEl, e.clientX))
  }
  function onHeadsMove(e) {
    if (!gainDrag || gainDrag.pid !== e.pointerId) return
    setGain(gainDrag.id, gainFromX(gainDrag.el, e.clientX))
  }
  function onHeadsUp(e) {
    if (!gainDrag || gainDrag.pid !== e.pointerId) return
    const g = gainDrag
    gainDrag = null
    delete g.el.dataset.active
    try { g.el.releasePointerCapture(e.pointerId) } catch { /* released */ }
    if (pendingEdit) flushEdit()
    store.endMerge()
  }
  function onHeadsClick(e) {
    const head = e.target.closest('.tr-head')
    if (head) {
      const id = head.dataset.id
      if (e.target.closest('.tr-mute')) toggle(id, 'mute')
      else if (e.target.closest('.tr-solo')) toggle(id, 'solo')
      else if (e.target.closest('.tr-fx')) store.set({ layerId: id, fxTarget: id, detailTab: 'effects' })
      else if (e.target.closest('.tr-more')) openLayerMenu(id, e.target.closest('.tr-more'))
      return
    }
    if (e.target.closest('.tr-addbtn')) {
      if (menu && menu.kind === 'add') closeMenu()
      else openAddMenu(addBtn)
    }
  }
  function onHeadsDbl(e) {
    const gainEl = e.target.closest('.tr-gain')
    if (!gainEl) return
    const id = gainEl.closest('.tr-head').dataset.id
    store.endMerge()
    setGain(id, 0)
    flushEdit()
    store.endMerge()
  }
  function onHeadsKey(e) {
    const t = e.target
    if (t.classList.contains('tr-name')) {
      if (e.key === 'Enter') { e.preventDefault(); t.blur() }
      else if (e.key === 'Escape') {
        const l = layerById(t.closest('.tr-head').dataset.id)
        t.value = l ? l.name : t.value
        t.dataset.cancel = 'true'
        t.blur()
        e.stopPropagation()
      }
      return
    }
    if (t.classList.contains('tr-gain')) {
      const id = t.closest('.tr-head').dataset.id
      const l = layerById(id)
      if (!l) return
      const db = Number(l.gainDb) || 0
      const map = { ArrowLeft: -0.5, ArrowDown: -0.5, ArrowRight: 0.5, ArrowUp: 0.5, PageDown: -3, PageUp: 3 }
      let next = null
      if (e.key in map) next = db + map[e.key]
      else if (e.key === 'Home') next = DB_MIN
      else if (e.key === 'End') next = DB_MAX
      else if (e.key === '0') next = 0
      if (next == null) return
      e.preventDefault()
      e.stopPropagation()
      setGain(id, next)
      flushEdit()
    }
  }
  function onHeadsKeyUp(e) {
    if (e.target.classList && e.target.classList.contains('tr-gain')) store.endMerge()
  }
  function onNameChange(e) {
    const t = e.target
    if (!t.classList || !t.classList.contains('tr-name')) return
    const id = t.closest('.tr-head').dataset.id
    const l = layerById(id)
    if (!l) return
    if (t.dataset.cancel) { delete t.dataset.cancel; t.value = l.name; return }
    const name = t.value.replace(/\s+/g, ' ').trim().slice(0, LIMITS.nameMax || 120)
    if (!name || name === l.name) { t.value = l.name || KIND[l.kind].name; return }
    store.edit('Rename layer', (d) => { const x = L(d, id); if (x) x.name = name })
  }
  function onNameFocusOut(e) {
    const t = e.target
    if (!t.classList || !t.classList.contains('tr-name')) return
    const l = layerById(t.closest('.tr-head').dataset.id)
    if (l && t.dataset.cancel) { delete t.dataset.cancel; t.value = l.name }
  }
  function onHeadsScroll() {
    if (els.bodies.scrollTop !== els.heads.scrollTop) els.bodies.scrollTop = els.heads.scrollTop
    updateVbar()
  }

  // ---- layer operations
  /**
   * A new generator's params on the project's key (Outposts: E♭ F G B♭ C), as the Generate panel
   * does: when the project has a key and its "Snap to key" switch (localStorage sw.gen.snap,
   * on unless set false) is on. A game without a key gets the params as they are.
   */
  function inKey(params) {
    const k = st().project && st().project.key
    if (!Array.isArray(k) || !k.length || !kit.gen.snapToKey) return params
    let snap = true
    try { const v = localStorage.getItem('sw.gen.snap'); if (v != null) snap = JSON.parse(v) !== false } catch { /* on */ }
    if (!snap) return params
    try { return kit.gen.snapToKey(params, k) } catch { return params }
  }
  function addLayer(kind, init = {}, label) {
    const s = st().sound
    if (!s) return null
    if (layers().length >= LIMITS.layers) { chipError(null, `A sound holds at most ${LIMITS.layers} layers.`); return null }
    if (kind === 'audio' && !init.audio) { els.file.value = ''; els.file.click(); return null }
    let layer
    try {
      if (kind === 'gen' && !init.gen) {
        const seed = 1 + Math.floor(Math.random() * 99999)
        const type = 'coin'
        init = { ...init, gen: { type, params: inKey(kit.gen.randomize(type, seed)), seed } }
      }
      layer = kit.sound.newLayer(kind, init)
    } catch (err) {
      chipError(null, err.message)
      return null
    }
    const copy = structuredClone(layer)
    const ok = store.edit(label || `Add ${KIND[kind].name.toLowerCase()} layer`, (d) => { d.layers.push(copy) })
    if (!ok) { chipError(null, st().error || 'That layer could not be added.'); return null }
    select(layer.id)
    flashRow(layer.id)
    return layer.id
  }
  function flashRow(id) {
    requestAnimationFrame(() => {
      if (destroyed) return
      if (dirty.has('rows')) frame()
      const row = rows.get(id)
      if (!row) return
      revealRow(id)
      for (const n of [row.head.firstElementChild, row.body]) {
        n.classList.remove('tr-flash')
        void n.offsetWidth
        n.classList.add('tr-flash')
        n.addEventListener('animationend', () => n.classList.remove('tr-flash'), { once: true })
      }
    })
  }
  function duplicate(id) {
    const ls = layers()
    const i = ls.findIndex((l) => l.id === id)
    if (i < 0) return
    if (ls.length >= LIMITS.layers) { say(`A sound holds at most ${LIMITS.layers} layers.`, { kind: 'error' }); return }
    const copy = structuredClone(ls[i])
    copy.id = newId('l')
    copy.name = `${(copy.name || KIND[copy.kind].name).slice(0, (LIMITS.nameMax || 120) - 5)} copy`
    copy.solo = false
    copy.fx = (Array.isArray(copy.fx) ? copy.fx : []).map((op) => ({ ...op, id: newId('o') }))
    if (store.edit('Duplicate layer', (d) => { d.layers.splice(i + 1, 0, copy) })) {
      select(copy.id)
      flashRow(copy.id)
    }
  }
  function move(id, dir) {
    const ls = layers()
    const i = ls.findIndex((l) => l.id === id)
    const j = i + dir
    if (i < 0 || j < 0 || j >= ls.length) return
    store.edit(dir < 0 ? 'Move layer up' : 'Move layer down', (d) => {
      const [x] = d.layers.splice(i, 1)
      d.layers.splice(j, 0, x)
    })
  }
  function remove(id) {
    const ls = layers()
    const i = ls.findIndex((l) => l.id === id)
    if (i < 0) return
    const gone = structuredClone(ls[i])
    const sid = st().soundId
    if (!store.edit('Delete layer', (d) => { d.layers.splice(i, 1) })) return
    const after = st().sound
    const name = gone.name || KIND[gone.kind].name
    say(`Deleted “${name}”`, {
      action: 'Undo',
      icon: 'trash',
      onAction() {
        if (st().soundId !== sid) return
        if (st().sound === after) { store.undo(); return }
        if (layerById(gone.id) || layers().length >= LIMITS.layers) return
        store.edit('Bring back layer', (d) => { d.layers.splice(Math.min(i, d.layers.length), 0, gone) })
      },
    })
  }
  function playAlone(id) {
    const l = layerById(id)
    const x = render && render.layers ? render.layers[id] : null
    if (!l || !x || !x.length || !audio) return
    audio.play(x, { label: l.name || KIND[l.kind].name })
  }

  // ---- menus
  function openMenu(kind, anchor, items, id = null) {
    closeMenu()
    menu = { kind, anchor, id }
    anchor.setAttribute('aria-expanded', 'true')
    menuEl.dataset.kind = kind
    menuEl.innerHTML = items.map((it, i) => it.sep
      ? '<div class="tr-msep" role="separator"></div>'
      : `<button type="button" role="menuitem" class="tr-mi${it.danger ? ' tr-danger' : ''}" data-i="${i}"${it.disabled ? ' disabled' : ''}${it.title ? ` title="${esc(it.title)}"` : ''}>
          <span class="tr-mi-ic"${it.kind ? ` data-kind="${it.kind}"` : ''}>${it.icon}</span>
          <span class="tr-mi-tx"><b>${esc(it.label)}</b>${it.what ? `<small>${esc(it.what)}</small>` : ''}</span>
          ${it.key ? `<kbd>${esc(it.key)}</kbd>` : ''}
        </button>`).join('')
    menu.items = items
    menuEl.hidden = false
    const r = anchor.getBoundingClientRect()
    const mw = menuEl.offsetWidth
    const mh = menuEl.offsetHeight
    let left = kind === 'add' ? r.left : r.right - mw
    left = clamp(left, 8, window.innerWidth - mw - 8)
    let top = r.bottom + 6
    if (top + mh > window.innerHeight - 8) top = Math.max(8, r.top - mh - 6)
    menuEl.style.left = `${Math.round(left)}px`
    menuEl.style.top = `${Math.round(top)}px`
    menuEl.dataset.up = String(top < r.top)
    const first = menuEl.querySelector('.tr-mi:not(:disabled)')
    if (first) first.focus({ preventScroll: true })
  }
  function closeMenu(refocus = false) {
    if (!menu) return
    const a = menu.anchor
    a.setAttribute('aria-expanded', 'false')
    menu = null
    menuEl.hidden = true
    menuEl.innerHTML = ''
    if (refocus && a.isConnected) a.focus({ preventScroll: true })
  }
  function openLayerMenu(id, anchor) {
    if (menu && menu.kind === 'layer' && menu.id === id) { closeMenu(); return }
    const ls = layers()
    const i = ls.findIndex((l) => l.id === id)
    if (i < 0) return
    const full = ls.length >= LIMITS.layers
    openMenu('layer', anchor, [
      { label: 'Play this layer alone', icon: ICON.play, run: () => playAlone(id) },
      { label: 'Duplicate', icon: ICON.copy, run: () => duplicate(id), disabled: full, title: full ? `A sound holds at most ${LIMITS.layers} layers.` : '' },
      { sep: true },
      { label: 'Move up', icon: ICON.up, run: () => move(id, -1), disabled: i === 0 },
      { label: 'Move down', icon: ICON.down, run: () => move(id, 1), disabled: i === ls.length - 1 },
      { sep: true },
      { label: 'Delete', icon: ICON.trash, run: () => remove(id), danger: true },
    ], id)
  }
  function openAddMenu(anchor) {
    openMenu('add', anchor, ADD_ITEMS.map((it) => ({
      label: it.label, what: it.what, icon: ICON[it.kind], kind: it.kind, run: () => addLayer(it.kind),
    })))
  }
  function onMenuClick(e) {
    const b = e.target.closest('.tr-mi')
    if (!b || !menu || b.disabled) return
    const it = menu.items[Number(b.dataset.i)]
    // back to the button only when the menu was used from the keyboard (a click leaves no ring behind)
    closeMenu(e.detail === 0 && !(it && it.label === 'Delete'))
    if (it && it.run) it.run()
  }
  function onMenuKey(e) {
    if (!menu) return
    const items = [...menuEl.querySelectorAll('.tr-mi:not(:disabled)')]
    const i = items.indexOf(document.activeElement)
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); closeMenu(true) }
    else if (e.key === 'ArrowDown') { e.preventDefault(); (items[(i + 1) % items.length] || items[0]).focus() }
    else if (e.key === 'ArrowUp') { e.preventDefault(); (items[(i - 1 + items.length) % items.length] || items[0]).focus() }
    else if (e.key === 'Tab') closeMenu()
  }
  function onDocDown(e) {
    if (!menu) return
    if (menuEl.contains(e.target) || menu.anchor.contains(e.target)) return
    closeMenu()
  }
  const onWinChange = () => closeMenu()

  // ---- upload chips: one per file while they fit; when they crowd, counts take their place
  // ("3 sounds · Uploading…", "3 sounds · Added"), so no chip is ever squeezed to a sliver.
  // Problems come first and stay readable; finished files go together a moment after the last lands.
  // A chip whose file leaves fades where it stands, then the rest close the gap; a re-layout swaps at once.
  const chipJobs = [] // { key, name, state: 'up'|'read'|'done'|'err', text, timer, leaving }
  const chipEls = new Map() // chip key -> its element while it is shown
  const chipActs = new Map() // chip key -> dismiss()
  let chipSeq = 0
  let doneTimer = 0
  const isActive = (j) => j.state === 'up' || j.state === 'read'
  const countOf = (n, one = 'sound', many = 'sounds') => `${n} ${n === 1 ? one : many}`

  function makeChip(name) {
    const job = { key: `f${++chipSeq}`, name: name == null ? '' : String(name), state: 'up', text: 'Uploading…', timer: 0 }
    chipJobs.push(job)
    drawChips()
    revealRow('add')
    return {
      set(state, text) {
        if (!isActive(job)) return
        job.state = state
        job.text = text
        drawChips()
      },
      done(text = 'Added') {
        job.state = 'done'
        job.text = text
        armDone()
        drawChips()
      },
      fail(text) {
        job.state = 'err'
        job.text = text
        clearTimeout(job.timer)
        job.timer = setTimeout(() => dropJobs([job]), 12000)
        drawChips()
      },
    }
  }
  function chipError(name, text) { makeChip(name).fail(text) }
  function armDone() {
    clearTimeout(doneTimer)
    doneTimer = setTimeout(() => {
      if (destroyed) return
      if (chipJobs.some(isActive)) { armDone(); return }
      dropJobs(chipJobs.filter((j) => j.state === 'done'))
    }, 2400)
  }
  function dropJobs(list) {
    if (destroyed) return
    const gone = list.filter((j) => !j.leaving && chipJobs.includes(j))
    if (!gone.length) return
    for (const j of gone) { clearTimeout(j.timer); j.leaving = true }
    const remove = () => {
      if (destroyed) return
      for (const j of gone) { const i = chipJobs.indexOf(j); if (i >= 0) chipJobs.splice(i, 1) }
      drawChips()
    }
    if (reducedMotion()) { remove(); return }
    const keep = new Set(layoutChips().list.map((c) => c.key))
    for (const n of chipsEl.children) if (!keep.has(n.dataset.key)) n.classList.add('tr-out')
    setTimeout(remove, 200)
  }

  // What to show at a crowding level, from roomy to cramped:
  //   0 every file (finished ones as one count when there are several)
  //   1 all the files as one progress count ("3 sounds · 2 of 3 added")
  //   2 finished files as one count, even a single one
  //   3 all but the newest problem as one count
  //   4 squeezed: a problem's words wrap onto two lines, a lone file's name shows its first characters
  //   5 the files count steps aside (the lanes show the new layers anyway)
  //   6 every problem as one count (the reasons stay in its tooltip)
  // A problem is never cut short, and no chip ever shows less than a count or ten letters of a name.
  const CHIP_LEVELS = 6
  const SQUEEZE = 4
  function chipList(level) {
    const live = chipJobs.filter((j) => !j.leaving)
    const errs = live.filter((j) => j.state === 'err')
    const active = live.filter(isActive)
    const done = live.filter((j) => j.state === 'done')
    const out = []
    const one = (j) => ({
      key: j.key, state: j.state, name: j.name, text: j.text, title: j.name ? `${j.name}: ${j.text}` : j.text,
      dismiss: j.state === 'err' ? () => dropJobs([j]) : null,
    })
    const why = (list) => list.map((j) => (j.name ? `${j.name}: ${j.text}` : j.text)).join('\n')
    if (level >= 6 && errs.length > 1) {
      out.push({ key: 'sum-err', state: 'err', name: countOf(errs.length, 'file', 'files'), text: 'Couldn’t be added', title: why(errs), dismiss: () => dropJobs(errs) })
    } else if (level >= 3 && errs.length > 1) {
      const rest = errs.slice(0, -1)
      out.push(one(errs[errs.length - 1]))
      out.push({ key: 'sum-more', state: 'err', name: countOf(rest.length, 'more file', 'more files'), text: 'Couldn’t be added', title: why(rest), dismiss: () => dropJobs(rest) })
    } else for (const j of errs) out.push(one(j))
    if (level >= 5) return out
    // one key for the files count, so the same chip turns from progress into done without a jump
    if (active.length && level >= 1) {
      const total = active.length + done.length
      const up = active.some((j) => j.state === 'up')
      out.push({
        key: 'sum-files', state: up ? 'up' : 'read', name: countOf(total),
        text: done.length ? `${done.length} of ${total} added` : up ? 'Uploading…' : 'Reading…', title: why([...done, ...active]),
      })
      return out
    }
    for (const j of active) out.push(one(j))
    if (done.length > 1 || (done.length && level >= 2)) {
      const cut = done.filter((j) => j.text !== 'Added').length
      out.push({ key: 'sum-files', state: 'done', name: countOf(done.length), text: cut ? `Added, ${cut} cut to fit` : 'Added', title: why(done) })
    } else for (const j of done) out.push(one(j))
    return out
  }
  function chipShell() {
    const n = document.createElement('div')
    n.className = 'tr-chip'
    n.innerHTML = `<span class="tr-chip-ic"></span><b></b><span class="tr-chip-tx"></span><button type="button" class="tr-chip-x" aria-label="Dismiss" hidden>${ICON.close}</button>`
    return n
  }
  function fillChip(n, c) {
    n.dataset.key = c.key
    n.dataset.state = c.state
    const ic = c.state === 'done' ? 'check' : c.state === 'err' ? 'warn' : 'spin'
    if (n.dataset.ic !== ic) { // swapping the icon only when it changes keeps the spinner turning smoothly
      n.dataset.ic = ic
      n.querySelector('.tr-chip-ic').innerHTML = ic === 'spin' ? '<span class="tr-spin"></span>' : ICON[ic]
    }
    const b = n.querySelector('b')
    b.textContent = c.name
    b.hidden = !c.name
    const tx = n.querySelector('.tr-chip-tx')
    tx.textContent = c.text
    tx.hidden = !c.text
    n.title = c.title
    if (c.state === 'err') n.setAttribute('role', 'alert')
    else n.removeAttribute('role')
    n.querySelector('.tr-chip-x').hidden = !c.dismiss
    return n
  }
  // do these chips fit the row? laid out unseen, at the row's width, in the same styles
  function chipsFit(list, room, squeeze) {
    measureEl.style.width = `${room}px`
    if (squeeze) measureEl.dataset.squeeze = 'true'
    else delete measureEl.dataset.squeeze
    measureEl.replaceChildren(...list.map((c) => fillChip(chipShell(), c)))
    const last = measureEl.lastElementChild
    let ok = !last || last.offsetLeft + last.offsetWidth <= room + 0.5
    // squeezed, a problem may wrap onto two lines but never lose words to the clamp
    if (ok && squeeze) {
      for (const tx of measureEl.querySelectorAll('.tr-chip[data-state="err"] > .tr-chip-tx:not([hidden])')) {
        if (tx.scrollHeight > tx.clientHeight + 4 || tx.scrollWidth > tx.clientWidth + 0.5) { ok = false; break }
      }
    }
    measureEl.replaceChildren()
    return ok
  }
  // the most detailed set of chips that fits the row
  function layoutChips() {
    let level = 0
    let list = chipList(0)
    if (list.length) addBody.dataset.busy = 'true' // hides the hint, so the chips get the whole row
    const room = chipsEl.clientWidth
    while (list.length && level < CHIP_LEVELS && !chipsFit(list, room, level >= SQUEEZE)) list = chipList(++level)
    return { list, level }
  }
  function drawChips() {
    if (destroyed) return
    const { list, level } = layoutChips()
    if (level >= SQUEEZE) chipsEl.dataset.squeeze = 'true'
    else delete chipsEl.dataset.squeeze
    // chips that stay are reused in place (no restarted animations); the rest go at once
    const keep = new Set(list.map((c) => c.key))
    for (const n of [...chipsEl.children]) {
      if (keep.has(n.dataset.key) && !n.classList.contains('tr-out')) continue
      n.remove()
      if (chipEls.get(n.dataset.key) === n) { chipEls.delete(n.dataset.key); chipActs.delete(n.dataset.key) }
    }
    let at = chipsEl.firstElementChild
    for (const c of list) {
      let n = chipEls.get(c.key)
      if (!n) { n = chipShell(); chipEls.set(c.key, n) }
      fillChip(n, c)
      chipActs.set(c.key, c.dismiss)
      if (at === n) { at = n.nextElementSibling; continue }
      chipsEl.insertBefore(n, at)
    }
    if (!list.length) delete addBody.dataset.busy
  }
  function onChipClick(e) {
    const x = e.target.closest('.tr-chip-x')
    if (!x) return
    const f = chipActs.get(x.closest('.tr-chip').dataset.key)
    if (f) f()
  }

  // ---- uploads: + Layer > Audio file, or files dropped on the lanes
  const looksLikeAudio = (f) => {
    const n = f.name || ''
    if (AUDIO_EXT.test(n)) return true
    if (f.type && /^(audio|video)\//.test(f.type)) return true
    return !f.type && !/\.[a-z0-9]{1,5}$/i.test(n) // no type, no extension: let the server sniff it
  }
  function plainError(err) {
    const m = err && err.message ? String(err.message) : ''
    if (!m) return NOT_A_SOUND
    if (m === OFFLINE) return m
    // the server's own messages are written for people; anything technical becomes the plain one
    if (/[{}<>]|Error:|\bat\s+\S+:\d+|undefined|null|NaN|RIFF|chunk|header|byte|codec/i.test(m) || m.length > 180) return NOT_A_SOUND
    return m
  }
  /** Upload and add each file as an audio layer (several at once). Returns a promise for when all are done. */
  function addFiles(fileList, start = 0) {
    const s = st().sound
    const files = [...(fileList || [])]
    if (!files.length) return Promise.resolve([])
    if (!s) { chipError(files[0].name, 'Open a sound first, then drop files on its layers.'); return Promise.resolve([]) }
    let room = LIMITS.layers - layers().length - pendingUploads
    const at = round4(clamp(Number(start) || 0, 0, LIMITS.startMax ?? 60))
    const jobs = []
    for (const f of files) {
      const chip = makeChip(f.name || 'Sound file')
      if (!looksLikeAudio(f)) { chip.fail(NOT_A_SOUND); continue }
      if (f.size === 0) { chip.fail('That file is empty.'); continue }
      if (f.size > MAX_UPLOAD) { chip.fail('That file is bigger than 50 MB. Try a shorter clip.'); continue }
      if (room <= 0) { chip.fail(`A sound holds at most ${LIMITS.layers} layers.`); continue }
      room--
      pendingUploads++
      jobs.push(uploadOne(f, chip, s.project, st().soundId, at).finally(() => { pendingUploads-- }))
    }
    return Promise.all(jobs)
  }
  async function uploadOne(file, chip, pid, sid, start) {
    let info
    try {
      info = await api.uploadAudio(pid, file)
    } catch (err) { chip.fail(plainError(err)); return null }
    chip.set('read', 'Reading…')
    let samples
    try {
      samples = await api.loadAudio(pid, info.file, kit.wav)
    } catch (err) { chip.fail(err && err.message === OFFLINE ? OFFLINE : NOT_A_SOUND); return null }
    if (destroyed) return null
    store.addAudio(pid, info.file, samples)
    if (st().soundId !== sid) { chip.fail('Another sound was opened before this file was ready.'); return null }
    const duration = Number(info.duration) || samples.length / SR
    const room = (LIMITS.seconds ?? 60) - start
    const init = { audio: { file: info.file, name: info.name || file.name, duration }, start }
    let note = 'Added'
    if (duration > room - 0.005) {
      // a long file: keep the part that fits; the step can be changed or removed like any other
      const keep = Math.max(0.05, Math.floor((room - 0.01) * 100) / 100)
      const params = kit.fx && kit.fx.defaults ? kit.fx.defaults('trim') : {}
      init.fx = [{ id: newId('o'), type: 'trim', on: true, from: 0, to: keep, params }]
      note = `Added the first ${Math.floor(keep)} s`
    }
    const id = addLayer('audio', init, 'Add audio layer')
    if (!id) { chip.fail(st().error || 'That file could not be added as a layer.'); return null }
    chip.done(note)
    return id
  }
  function onFilePicked() {
    const files = [...(els.file.files || [])]
    els.file.value = ''
    if (files.length) addFiles(files, 0)
  }

  // drag and drop from the desktop
  let dropTimer = 0
  const hasFiles = (e) => e.dataTransfer && [...(e.dataTransfer.types || [])].includes('Files')
  function dropTime(e) {
    const r = els.bodies.getBoundingClientRect()
    if (e.clientX < r.left || e.clientX > r.right) return null
    let t = timeAt(clamp(e.clientX - r.left, 0, bodyW))
    t = Math.round(t / SNAP) * SNAP
    return round4(clamp(t, 0, LIMITS.startMax ?? 60))
  }
  function onDragOver(e) {
    if (!hasFiles(e)) return
    e.preventDefault()
    e.dataTransfer.dropEffect = st().sound ? 'copy' : 'none'
    clearTimeout(dropTimer)
    dropTimer = setTimeout(hideDrop, 140)
    const n = e.dataTransfer.items ? e.dataTransfer.items.length : 0
    els.drop.hidden = false
    root.dataset.dropping = 'true'
    if (!st().sound) {
      els.dropText.textContent = 'Open a sound first'
      els.dropSub.textContent = 'Then drop files here to add them as layers.'
      els.dropline.hidden = true
      return
    }
    els.dropText.textContent = n > 1 ? `Drop to add ${n} sounds as layers` : 'Drop to add as a layer'
    const t = dropTime(e)
    if (t == null) {
      els.dropSub.textContent = 'They start at 0 s. Drop on the timeline to pick the time.'
      els.dropline.hidden = true
    } else {
      els.dropSub.textContent = `Starting at ${secText(t)}`
      els.dropline.hidden = false
      els.dropline.style.transform = `translateX(${((t - scroll()) * pps()).toFixed(1)}px)`
      els.dropline.querySelector('span').textContent = secText(t)
    }
  }
  function hideDrop() {
    clearTimeout(dropTimer)
    els.drop.hidden = true
    els.dropline.hidden = true
    delete root.dataset.dropping
  }
  function onDrop(e) {
    if (!hasFiles(e)) return
    e.preventDefault()
    const t = dropTime(e)
    hideDrop()
    // the layer starts where its audio will be heard at that point of the ruler, after the whole-sound steps
    addFiles(e.dataTransfer.files, t == null ? 0 : round4(Math.max(0, fromMix(t))))
  }

  // ---- the ruler scrubs the playhead
  function onRulerDown(e) {
    if (e.button !== 0 || !st().sound || !dur) return
    e.preventDefault()
    capture(els.ruler, e.pointerId)
    rulerDrag = e.pointerId
    store.set({ playhead: round4(clamp(timeAt(clamp(localX(e, els.ruler), 0, bodyW)), 0, dur)) })
  }
  function onRulerMove(e) {
    if (rulerDrag !== e.pointerId) return
    store.set({ playhead: round4(clamp(timeAt(clamp(localX(e, els.ruler), 0, bodyW)), 0, dur)) })
  }
  function onRulerUp(e) {
    if (rulerDrag !== e.pointerId) return
    rulerDrag = null
    try { els.ruler.releasePointerCapture(e.pointerId) } catch { /* released */ }
  }

  // ---- the scroll thumb
  function onVDown(e) {
    if (e.button !== 0) return
    e.preventDefault()
    capture(els.vbar, e.pointerId)
    const total = els.bodies.scrollHeight
    const vis = els.bodies.clientHeight
    const th = Math.max(24, (vis / total) * vis)
    const onThumb = e.target === els.vthumb
    if (!onThumb) {
      const y = e.clientY - els.vbar.getBoundingClientRect().top - th / 2
      lanesScrollTo((y / Math.max(1, vis - th)) * (total - vis))
    }
    vDrag = { pid: e.pointerId, y0: e.clientY, s0: els.bodies.scrollTop, k: (total - vis) / Math.max(1, vis - th) }
  }
  function onVMove(e) {
    if (!vDrag || vDrag.pid !== e.pointerId) return
    lanesScrollTo(vDrag.s0 + (e.clientY - vDrag.y0) * vDrag.k)
  }
  function onVUp(e) {
    if (!vDrag || vDrag.pid !== e.pointerId) return
    vDrag = null
  }

  // ---- keys anywhere inside the lanes (not while typing a name)
  function onRootKey(e) {
    if (e.target.closest && e.target.closest('input, textarea, select')) return
    if (e.ctrlKey || e.metaKey || e.altKey || !st().sound) return
    const k = e.key
    if (k === '+' || k === '=') zoomIn()
    else if (k === '-' || k === '_') zoomOut()
    else if (k === '0' && !e.target.classList.contains('tr-gain')) fitView(true)
    else return
    e.preventDefault()
    e.stopPropagation()
  }

  // ---- wiring
  els.bodies.addEventListener('pointerdown', onBodyDown)
  els.bodies.addEventListener('pointermove', onBodyMove)
  els.bodies.addEventListener('pointerup', onBodyUp)
  els.bodies.addEventListener('pointercancel', onBodyUp)
  els.bodies.addEventListener('keydown', onBodyKey)
  els.bodies.addEventListener('keyup', onBodyKeyUp)
  els.heads.addEventListener('pointerdown', onHeadsDown)
  els.heads.addEventListener('pointermove', onHeadsMove)
  els.heads.addEventListener('pointerup', onHeadsUp)
  els.heads.addEventListener('pointercancel', onHeadsUp)
  els.heads.addEventListener('click', onHeadsClick)
  els.heads.addEventListener('dblclick', onHeadsDbl)
  els.heads.addEventListener('keydown', onHeadsKey)
  els.heads.addEventListener('keyup', onHeadsKeyUp)
  els.heads.addEventListener('change', onNameChange)
  els.heads.addEventListener('focusout', onNameFocusOut)
  els.heads.addEventListener('scroll', onHeadsScroll)
  els.bodies.addEventListener('scroll', () => {
    if (els.heads.scrollTop !== els.bodies.scrollTop) els.heads.scrollTop = els.bodies.scrollTop
    updateVbar()
  })
  els.ruler.addEventListener('pointerdown', onRulerDown)
  els.ruler.addEventListener('pointermove', onRulerMove)
  els.ruler.addEventListener('pointerup', onRulerUp)
  els.ruler.addEventListener('pointercancel', onRulerUp)
  els.vbar.addEventListener('pointerdown', onVDown)
  els.vbar.addEventListener('pointermove', onVMove)
  els.vbar.addEventListener('pointerup', onVUp)
  els.vbar.addEventListener('pointercancel', onVUp)
  els.file.addEventListener('change', onFilePicked)
  chipsEl.addEventListener('click', onChipClick)
  root.addEventListener('wheel', onWheel, { passive: false })
  root.addEventListener('dragover', onDragOver)
  root.addEventListener('drop', onDrop)
  root.addEventListener('keydown', onRootKey)
  menuEl.addEventListener('click', onMenuClick)
  menuEl.addEventListener('keydown', onMenuKey)
  document.addEventListener('pointerdown', onDocDown, true)
  window.addEventListener('resize', onWinChange)
  window.addEventListener('blur', onWinChange)
  const onAnyDown = () => { root.dataset.input = 'pointer' }
  const onAnyKey = () => { root.dataset.input = 'key' }
  root.addEventListener('pointerdown', onAnyDown, true)
  root.addEventListener('keydown', onAnyKey, true)

  let fitWatch = 0
  const offStore = store.on('change', (keys) => {
    if (destroyed) return
    if (keys.has('sound') || keys.has('audio') || keys.has('soundId')) {
      syncData()
      queue('rows')
      const s = st().sound
      // a sound shown for the first time fits the window, unless the waveform already did it
      if (keys.has('soundId') && s && s !== lastSound) {
        const v0 = view()
        cancelAnimationFrame(fitWatch)
        fitWatch = requestAnimationFrame(() => {
          fitWatch = requestAnimationFrame(() => { if (!destroyed && view() === v0 && st().sound) fitView(false) })
        })
      }
      lastSound = s
    }
    if (keys.has('layerId')) {
      queue('rows')
      const id = st().layerId
      requestAnimationFrame(() => { if (!destroyed && id && st().layerId === id && !drag) revealRow(id) })
    }
    if (keys.has('view')) queue('draw', 'ruler')
    if (keys.has('selection')) queue('ruler')
    if (keys.has('playhead')) placeOverlays()
  })

  const ro = typeof ResizeObserver === 'function'
    ? new ResizeObserver(() => {
      const w = els.bodies.clientWidth
      const nd = window.devicePixelRatio || 1
      if (w === bodyW && nd === dpr) { updateVbar(); return }
      if (w !== bodyW && chipJobs.length) drawChips() // the chips' room changed: fit them again
      bodyW = w
      dpr = nd
      queue('draw', 'ruler')
    })
    : null
  if (ro) { ro.observe(els.bodies); ro.observe(root) }
  bodyW = els.bodies.clientWidth
  syncData()
  queue('rows')

  function destroy() {
    if (destroyed) return
    destroyed = true
    cancelAnimationFrame(raf)
    cancelAnimationFrame(anim)
    cancelAnimationFrame(editRaf)
    cancelAnimationFrame(fitWatch)
    clearTimeout(dropTimer)
    clearTimeout(doneTimer)
    clearTimeout(revealLater)
    for (const j of chipJobs) clearTimeout(j.timer)
    for (const t of toasts) t.close()
    toasts.clear()
    if (pendingEdit) { const e = pendingEdit; pendingEdit = null; if (e.sid === st().soundId) store.edit(e.label, e.fn, { merge: e.merge }); store.endMerge() }
    offStore && offStore()
    if (ro) ro.disconnect()
    if (mq && mq.removeEventListener) mq.removeEventListener('change', onScheme)
    document.removeEventListener('pointerdown', onDocDown, true)
    window.removeEventListener('resize', onWinChange)
    window.removeEventListener('blur', onWinChange)
    float.remove()
    root.remove()
  }

  return {
    destroy,
    fit: () => fitView(true),
    zoomIn,
    zoomOut,
    /** Add a layer as the '+ Layer' menu does: 'notes', 'gen' or 'audio' (audio opens the file picker). */
    addLayer: (kind) => addLayer(kind),
    /** Upload and add files as audio layers starting at `start` seconds, as a drop does. */
    addFiles,
    /**
     * Where pre-master time `t` (a layer's start + its own seconds) is heard on the mix after the
     * whole-sound steps, as the lanes draw it; null when a step cut it out. For tests and the demo.
     */
    mixTimeOf(t) { if (!destroyed) syncData(); return toMix(Number(t) || 0) },
  }
}

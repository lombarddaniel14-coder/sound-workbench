// The note grid (piano roll) for 'notes' layers (CONTRACT-2.md, "UI": the Notes tab).
// Owner: agent roll-ui. This is how a game developer composes a tonal sound from
// scratch with the kit's nine instruments: draw notes, move them, lengthen them,
// set their level, bend them into a glide. No LLM: direct manipulation only.
//
//   import { mount, INSTRUMENT_COLORS } from './editor/roll.js'
//   const roll = mount(el, { store, audio, api, kit })   // -> { destroy() }
//
// It edits the layer store.get().layerId when that layer's kind is 'notes'; for any
// other layer (or none) it shows "Pick a Notes layer, or add one". Every change goes
// through store.edit(label, fn, { merge }), with one merge key per drag and
// store.endMerge() on pointerup, so each gesture is exactly one undo step.
//
// Rows: with a project key (Outposts: E flat major pentatonic) the key's notes from
// the tonic in octave 3 to B flat 7; without one every note C3..C8 on piano-key
// shading. Rows grow to hold any note the layer already uses. A separate Textures
// group holds the unpitched voices (paper up/down/tap, wave swell/lap).
//
// First view of a layer: every note in time, and the rows from its lowest to its highest
// note, centred (rows shrink below their readable height when that is what it takes). It
// waits until the grid has a real size, so a layer opened while the Notes tab is hidden
// fits when the tab shows, and it fits again on resize until he scrolls, zooms or edits.
//
// Mouse: drag in empty space draws a note with the picked instrument (a click draws
// one at the instrument's natural length); drag a note to move it in time and pitch;
// drag its right edge to change its length; Alt-drag the right edge to another row
// to glide; the level lane under the grid sets each note's level; click selects,
// Shift-click adds, Ctrl-drag (or the Select tool) draws a box. Alt turns snapping
// off. Keys: Delete, Ctrl+C / X / V / D / A, arrows nudge (Shift: bigger, Alt: 1 ms),
// Esc clears the selection. Wheel scrolls rows, Shift+wheel scrolls time,
// Ctrl+wheel zooms.

// ------------------------------------------------------------------ constants --

const ORDER = ['pan', 'bell', 'glint', 'coin', 'thump', 'wood', 'pluck', 'paper', 'wave']

/** One colour per instrument, used everywhere an instrument is shown. */
export const INSTRUMENT_COLORS = Object.freeze({
  pan: '#ffc93c',
  bell: '#8ec5ee',
  glint: '#c9a7f5',
  coin: '#ff9f43',
  thump: '#ef7a55',
  wood: '#b98252',
  pluck: '#8fd16a',
  paper: '#fff3dc',
  wave: '#5cc3b3',
})

const SHORT = { pan: 'Pan', bell: 'Bell', glint: 'Glint', coin: 'Coin', thump: 'Thump', wood: 'Wood', pluck: 'Pluck', paper: 'Paper', wave: 'Wave' }
const WHAT = {
  pan: 'bright island tone',
  bell: 'soft, long ring',
  glint: 'tiny high sparkle',
  coin: 'arcade coin ping',
  thump: 'low stamp that drops in pitch',
  wood: 'short wooden tick',
  pluck: 'quick plucked string',
  paper: 'page swish or tap, no pitch',
  wave: 'sea swell or a lap of water, no pitch',
}

// Used only when kit.render is not passed in (it always is in the app).
const FALLBACK_INSTRUMENTS = {
  pan: { pitched: true, name: 'Steel pan' },
  bell: { pitched: true, name: 'Bell' },
  glint: { pitched: true, name: 'Glint' },
  coin: { pitched: true, name: 'Coin' },
  thump: { pitched: true, name: 'Stamp thump' },
  wood: { pitched: true, name: 'Wood block' },
  pluck: { pitched: true, name: 'Plucked string' },
  paper: { pitched: false, modes: ['up', 'down', 'tap'], name: 'Paper' },
  wave: { pitched: false, modes: ['swell', 'lap'], name: 'Wave' },
}

const TEX_LABEL = { 'paper:up': 'Paper up', 'paper:down': 'Paper down', 'paper:tap': 'Paper tap', 'wave:swell': 'Wave swell', 'wave:lap': 'Wave lap' }

// How long a note rings when you just click (seconds to -60 dB), from the
// median of the kit's 69 candidate recipes.
const NATURAL = {
  pan: 1.1, bell: 0.8, glint: 0.38, coin: 0.24, thump: 0.3, wood: 0.12, pluck: 0.5,
  'paper:up': 0.2, 'paper:down': 0.18, 'paper:tap': 0.05, 'wave:swell': 1.15, 'wave:lap': 0.9,
}

const MIN_LEN = 0.03
// Row heights, in CSS px: [smallest readable, tallest] for the key's rows and for every semitone. A fit
// shrinks rows below the readable height, down to ROW_FLOOR, when that is what it takes to show the
// lowest and the highest note at once (two octaves of semitones in the 470 px Notes panel need ~9 px).
const ROWS_KEY = [16, 26]
const ROWS_ALL = [11, 20]
const ROW_FLOOR = { key: 12, all: 8 }
const MAX_T = 60
const SNAPS = [0.005, 0.01, 0.025, 0.05]
const NEW_LEVEL = 0.8

// Layout of the canvas, in CSS pixels.
const RULER_H = 26
const GUTTER_W = 80
const LEVEL_H = 64
const DIV_H = 8
const HBAR_H = 12
const VBAR_W = 12
const PAD_L = 12      // room left of 0 s, so a note at the start never touches the note names
const TEX_HEAD = 22   // the Textures strip's title bar
const TEX_ROW = 16    // one texture row
const TEXHEAD = Object.freeze({ kind: 'head', key: 'head' })

const FONT_NOTE = '800 11px Nunito, sans-serif'
const FONT_NOTE_SM = '800 9.5px Nunito, sans-serif'
// The canvas's number font comes from the CSS token --rl-num (roll.css), so a shell override
// reaches the ruler and the level lane too. This is only the fallback when the token is unset.
const NUM_FAMILY = 'Nunito, ui-rounded, "Segoe UI", system-ui, sans-serif'
const GENERIC_FAMILY = /(^|,)\s*(sans-serif|serif|monospace|cursive|fantasy|system-ui|ui-[a-z]+|math|emoji)\s*(,|$)/i
const NOTE_RE = /^([A-G])(b?)(\d)$/
const FROM_C = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 }
const FLATS = ['C', 'Db', 'D', 'Eb', 'E', 'F', 'Gb', 'G', 'Ab', 'A', 'Bb', 'B']
const BLACK = new Set([1, 3, 6, 8, 10])

const midiOf = (name) => {
  const m = typeof name === 'string' ? NOTE_RE.exec(name) : null
  return m ? 12 * (Number(m[3]) + 1) + FROM_C[m[1]] - (m[2] ? 1 : 0) : null
}
const nameOf = (midi) => FLATS[((midi % 12) + 12) % 12] + (Math.floor(midi / 12) - 1)
const pretty = (name) => String(name).replace('b', '♭')
const pcOf = (s) => {
  const m = /^([A-G])(b|#)?$/.exec(String(s))
  return m ? (FROM_C[m[1]] + (m[2] === 'b' ? -1 : m[2] === '#' ? 1 : 0) + 12) % 12 : null
}
const clamp = (v, a, b) => Math.min(b, Math.max(a, v))
const r4 = (x) => Math.round(x * 10000) / 10000
const r3 = (x) => Math.round(x * 1000) / 1000
const r2 = (x) => Math.round(x * 100) / 100
const easeOut = (k) => 1 - (1 - k) ** 3
const easeBack = (k) => { const c = 1.7; return 1 + (c + 1) * (k - 1) ** 3 + c * (k - 1) ** 2 }

// A colour mixed toward white: k = 0 is the colour, 1 is white.
function mixWhite(hex, k) {
  const h = hex.replace('#', '')
  const n = parseInt(h, 16)
  const m = (c) => Math.round(c + (255 - c) * Math.min(1, Math.max(0, k)))
  return `rgb(${m((n >> 16) & 255)}, ${m((n >> 8) & 255)}, ${m(n & 255)})`
}

function fmtTime(t, step) {
  if (Math.abs(t) < 1e-9) return '0'
  if (step < 0.1) return `${Math.round(t * 1000)} ms`
  return `${+t.toFixed(step < 1 ? 2 : 1)} s`
}

// ------------------------------------------------------------------ icons -----

const I = (body, extra = '') => `<svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" ${extra}>${body}</svg>`
const ICON = {
  pan: I('<ellipse cx="10" cy="10" rx="7.6" ry="7"/><ellipse cx="10" cy="6.8" rx="2.4" ry="1.8"/><ellipse cx="6.6" cy="11.6" rx="2" ry="1.7"/><ellipse cx="13.4" cy="11.6" rx="2" ry="1.7"/>'),
  bell: I('<path d="M10 2.6v1.3"/><path d="M4.8 14.6c1.1-1.1 1.4-2.6 1.4-5.2a3.8 3.8 0 0 1 7.6 0c0 2.6.3 4.1 1.4 5.2z"/><path d="M8.2 16.8a1.9 1.9 0 0 0 3.6 0"/>'),
  glint: I('<path d="M10 2.4l1.7 5.9 5.9 1.7-5.9 1.7L10 17.6l-1.7-5.9L2.4 10l5.9-1.7z"/>'),
  coin: I('<circle cx="10" cy="10" r="7.4"/><circle cx="10" cy="10" r="4.4"/><path d="M10 7.8v4.4"/>'),
  thump: I('<rect x="7.4" y="2.6" width="5.2" height="4.4" rx="1.2"/><path d="M10 7v2.6"/><path d="M4 12.2h12l-1.2 3.8H5.2z"/>'),
  wood: I('<rect x="2.6" y="5.8" width="14.8" height="8.8" rx="2.2"/><path d="M5.6 10.2h8.8"/>'),
  pluck: I('<path d="M10 17.4c-3.1-3.2-6-7.3-6-10.2C4 4.4 6.7 2.8 10 2.8s6 1.6 6 4.4c0 2.9-2.9 7-6 10.2z"/>'),
  paper: I('<path d="M5 2.6h6.6l3.8 3.8v11H5z"/><path d="M11.6 2.6v3.8h3.8"/><path d="M7.6 10.4h5M7.6 13.2h5"/>'),
  wave: I('<path d="M2.2 10.6c1.9-2.8 3.9-2.8 5.8 0s3.9 2.8 5.8 0c1.1-1.6 2.6-2 4-1"/><path d="M2.2 14.8c1.9-2 3.9-2 5.8 0s3.9 2 5.8 0c1.1-1.1 2.6-1.4 4-.6"/>'),
  draw: I('<path d="M4.2 15.8l1-4.1 8.4-8.4 3.1 3.1-8.4 8.4z"/><path d="M11.8 5.1l3.1 3.1"/>'),
  select: I('<path d="M5 3l10.2 6.4-4.4 1 2.7 5.1-2.1 1.1-2.7-5.1L5 15.2z"/>'),
  hear: I('<path d="M3 8h3l4-3.6v11.2L6 12H3z"/><path d="M13.1 7.4a3.6 3.6 0 0 1 0 5.2M15.6 5.2a6.8 6.8 0 0 1 0 9.6"/>'),
  mute: I('<path d="M3 8h3l4-3.6v11.2L6 12H3z"/><path d="M13.2 7.8l4.2 4.4M17.4 7.8l-4.2 4.4"/>'),
  minus: I('<path d="M4.5 10h11"/>'),
  plus: I('<path d="M4.5 10h11M10 4.5v11"/>'),
  fit: I('<path d="M3 7V3.5h3.5M17 7V3.5h-3.5M3 13v3.5h3.5M17 13v3.5h-3.5"/><path d="M7 10h6"/>'),
  warn: I('<path d="M10 3.2l7.4 13H2.6z"/><path d="M10 8.2v3.6M10 14.1v.1"/>'),
  chev: I('<path d="M6 8l4 4 4-4"/>'),
  check: I('<path d="M4.5 10.5l3.6 3.6 7.4-8"/>'),
  grid: I('<path d="M3 3h14v14H3zM3 7.7h14M3 12.3h14M7.7 3v14M12.3 3v14"/>'),
}

// ------------------------------------------------- shared across every mount --

const shared = {
  clip: null,            // { notes: [note with at relative to the first], span }
  instrument: 'pan',
  lastPitched: 'pan',
  snap: 0.025,
  rowsMode: 'key',       // 'key' | 'all' (only used when the project has a key)
  hear: true,
  views: new Map(),      // layer id -> { pps, t0, sy }
  lens: {},              // instrument (or 'paper:up') -> the length last drawn
}
try {
  const saved = JSON.parse(localStorage.getItem('sw.roll') || 'null')
  if (saved && typeof saved === 'object') {
    if (SNAPS.includes(saved.snap)) shared.snap = saved.snap
    if (saved.rowsMode === 'key' || saved.rowsMode === 'all') shared.rowsMode = saved.rowsMode
    if (typeof saved.hear === 'boolean') shared.hear = saved.hear
    if (ORDER.includes(saved.instrument)) shared.instrument = saved.instrument
    if (ORDER.slice(0, 7).includes(saved.lastPitched)) shared.lastPitched = saved.lastPitched
  }
} catch { /* no storage: defaults */ }
function persist() {
  try {
    localStorage.setItem('sw.roll', JSON.stringify({
      snap: shared.snap, rowsMode: shared.rowsMode, hear: shared.hear, instrument: shared.instrument, lastPitched: shared.lastPitched,
    }))
  } catch { /* no storage */ }
}

// ------------------------------------------------------------------ mount -----

export function mount(el, ctx = {}) {
  const { store, audio, kit = {} } = ctx
  if (!el || !store) throw new Error('roll.mount needs an element and { store }.')
  const INSTR = (kit.render && kit.render.INSTRUMENTS) || FALLBACK_INSTRUMENTS
  const isPitched = (v) => (INSTR[v] ? Boolean(INSTR[v].pitched) : !(v === 'paper' || v === 'wave'))
  const fullName = (v) => (INSTR[v] && INSTR[v].name) || v
  const colorOf = (v) => INSTRUMENT_COLORS[v] || '#d8c3a0'
  const reduceMq = window.matchMedia('(prefers-reduced-motion: reduce)')
  const darkMq = window.matchMedia('(prefers-color-scheme: dark)')
  const reduced = () => reduceMq.matches
  const TEX = []
  for (const v of ['paper', 'wave']) {
    const modes = (INSTR[v] && INSTR[v].modes) || FALLBACK_INSTRUMENTS[v].modes
    for (const m of modes) TEX.push({ v, mode: m, label: TEX_LABEL[`${v}:${m}`] || `${SHORT[v]} ${m}` })
  }

  // ---------------------------------------------------------------- DOM -----
  const root = document.createElement('div')
  root.className = 'rl'
  root.tabIndex = 0
  root.setAttribute('role', 'application')
  root.setAttribute('aria-label', 'Note grid. Drag to draw notes, drag a note to move it, Delete removes, arrows nudge.')
  root.innerHTML = `
  <div class="rl-head">
    <div class="rl-tools" role="radiogroup" aria-label="Tool">
      <button type="button" class="rl-tool" role="radio" data-tool="draw" title="Draw: drag on the grid to add a note" aria-label="Draw notes">${ICON.draw}</button>
      <button type="button" class="rl-tool" role="radio" data-tool="select" title="Select: drag a box around notes" aria-label="Select notes">${ICON.select}</button>
    </div>
    <div class="rl-palette" role="radiogroup" aria-label="Instrument">
      ${ORDER.map((v, k) => `${k === 7 ? '<span class="rl-psep" aria-hidden="true"></span>' : ''}<button type="button" class="rl-chip" role="radio" data-v="${v}" style="--c:${INSTRUMENT_COLORS[v]}" title="${fullName(v)}: ${WHAT[v]}" aria-label="${fullName(v)}"><span class="rl-chip-ic">${ICON[v]}</span><span class="rl-chip-name">${SHORT[v]}</span></button>`).join('')}
    </div>
    <div class="rl-right">
      <div class="rl-menu-wrap">
        <button type="button" class="rl-menu-btn" aria-haspopup="menu" aria-expanded="false" title="Grid: what notes snap to, and which rows show">${ICON.grid}<span class="rl-menu-val"></span>${ICON.chev}</button>
        <div class="rl-menu" role="menu" hidden></div>
      </div>
      <button type="button" class="rl-hear" role="switch" aria-label="Hear notes as you click them" title="Hear notes as you click and draw them"></button>
      <div class="rl-zoom" role="group" aria-label="Zoom">
        <button type="button" data-z="out" aria-label="Zoom out" title="Zoom out (Ctrl + wheel)">${ICON.minus}</button>
        <button type="button" data-z="in" aria-label="Zoom in" title="Zoom in (Ctrl + wheel)">${ICON.plus}</button>
        <button type="button" data-z="fit" aria-label="Fit the notes" title="Fit every note in view">${ICON.fit}</button>
      </div>
    </div>
  </div>
  <div class="rl-stage">
    <canvas class="rl-cv"></canvas>
    <button type="button" class="rl-warn" hidden></button>
    <div class="rl-first" aria-hidden="true"><span>${ICON.draw}</span><b>Drag on the grid to draw a note</b></div>
  </div>
  <div class="rl-foot"><span class="rl-tip"></span><span class="rl-info"></span></div>
  <div class="rl-empty" hidden>
    <div class="rl-empty-art" aria-hidden="true">
      <i style="--c:${INSTRUMENT_COLORS.pan};left:8%;top:58%;width:30%"></i>
      <i style="--c:${INSTRUMENT_COLORS.bell};left:30%;top:34%;width:38%"></i>
      <i style="--c:${INSTRUMENT_COLORS.glint};left:56%;top:12%;width:22%"></i>
      <i style="--c:${INSTRUMENT_COLORS.coin};left:72%;top:46%;width:20%"></i>
    </div>
    <h3 class="rl-empty-title"></h3>
    <p class="rl-empty-text"></p>
    <div class="rl-empty-acts"></div>
  </div>
  <span class="rl-probe" aria-hidden="true"></span>`
  el.appendChild(root)

  const $ = (s) => root.querySelector(s)
  const head = $('.rl-head')
  const stage = $('.rl-stage')
  const canvas = $('.rl-cv')
  const g = canvas.getContext('2d')
  const foot = $('.rl-foot')
  const tipEl = $('.rl-tip')
  const infoEl = $('.rl-info')
  const emptyEl = $('.rl-empty')
  const firstEl = $('.rl-first')
  const warnBtn = $('.rl-warn')
  const menuBtn = $('.rl-menu-btn')
  const menuEl = $('.rl-menu')
  const hearBtn = $('.rl-hear')
  const probe = $('.rl-probe')

  // ---------------------------------------------------------------- state ---
  let layer = null
  let layerId = null
  let notes = []
  let mode = 'none'          // 'none' | 'pick' | 'ok'
  let rows = []
  let pitchRows = []
  let texRows = []
  let rowByKey = new Map()
  let contentH = 0
  let keyPcs = null
  let keyName = ''
  let keyMode = false
  let tool = 'draw'
  let sel = new Set()
  const view = { pps: 300, t0: 0, sy: 0, rh: 0 }
  let needsFit = true        // no fit has run at a real size for this layer yet (say the Notes tab was hidden)
  let autoView = false       // the view is still the automatic fit: fit again when the grid's size changes,
                             // until he scrolls, zooms or edits (takeView)
  let hover = null
  let hoverRow = null
  let drag = null
  let insertT = 0
  let playing = false
  let born = new Map()       // note index -> start of its pop-in
  let ghosts = []            // deleted notes fading out
  let tween = null
  let W = 0
  let H = 0
  let dpr = 1
  let C = {}
  let editing = false
  let gesture = 0
  let altDown = false
  let lastHeard = 0
  let raf = 0
  let destroyed = false
  let pointerFocusing = false
  let hatch = null
  let hatchRow = null
  let texPref = null         // null: show the texture rows in use (and the picked texture's); true: all; false: none
  let visTex = []            // the texture rows on show, top to bottom
  let rowsV = 0
  let laneCache = { notes: null, pps: 0, rowsV: -1, map: new Map() }
  let numFamily = NUM_FAMILY // from --rl-num
  let numWeight = '800'      // from --rl-num-weight; unset: 800, or 400 for Jersey 15 (its only weight)
  const numUsed = { ruler: '', level: '' }   // the font strings the last frame drew numbers with (tests)

  // --------------------------------------------------------------- colours ---
  const TOKENS = {
    ink: '--rl-ink', soft: '--rl-soft', line: '--rl-line', outline: '--rl-outline', card: '--rl-card', well: '--rl-well',
    rule: '--rl-rule', gold: '--rl-gold', cream: '--rl-cream', keyInk: '--rl-key-ink', sel: '--rl-sel', selFill: '--rl-sel-fill',
    bad: '--rl-bad', play: '--rl-play', rowAlt: '--rl-row-alt', rowBlack: '--rl-row-black', rowKey: '--rl-row-key',
    rowHover: '--rl-row-hover', gridMinor: '--rl-grid-minor', gridMajor: '--rl-grid-major', gridBar: '--rl-grid-bar',
    whiteKey: '--rl-white-key', blackKey: '--rl-black-key', thumb: '--rl-thumb', lane: '--rl-lane', hatch: '--rl-hatch',
    gutText: '--rl-gut-text', past: '--rl-past',
  }
  function resolveColors() {
    for (const [k, v] of Object.entries(TOKENS)) {
      probe.style.color = `var(${v})`
      C[k] = getComputedStyle(probe).color
    }
    probe.style.color = ''
    hatch = makeHatch(C.hatch, 7)
    hatchRow = makeHatch(C.hatch, 10, 0.35)
    resolveNumFont()
  }
  // Numbers under 24 px: Nunito 800 with tabular figures (the gate's ruling). The family is the
  // --rl-num token, read here and again whenever the colour scheme or the page's styles change.
  function resolveNumFont() {
    const cs = getComputedStyle(root)
    let fam = cs.getPropertyValue('--rl-num').trim()
    if (fam && !GENERIC_FAMILY.test(fam)) fam += ', sans-serif'
    const first = (fam || NUM_FAMILY).split(',')[0].trim().replace(/^["']|["']$/g, '')
    const w = cs.getPropertyValue('--rl-num-weight').trim()
    const weight = /^([1-9]00|normal|bold)$/.test(w) ? w : /^jersey/i.test(first) ? '400' : '800'
    // A family the canvas cannot parse would leave the previous font in place; keep the fallback then.
    const before = g.font
    g.font = '10px __rl_probe__'
    g.font = `${weight} 10px ${fam || NUM_FAMILY}`
    const parsed = g.font !== '10px __rl_probe__'
    g.font = before
    numFamily = fam && parsed ? fam : NUM_FAMILY
    numWeight = parsed ? weight : '800'
    digitW.clear()
  }
  const numFont = (px) => `${numWeight} ${px}px ${numFamily}`

  // Canvas text has no font-variant-numeric, so tabular figures are laid out by hand: every
  // digit gets the advance of the widest digit, centred in it. Left-aligned text only.
  const digitW = new Map()
  function charW(ch) {
    const k = `${g.font}|${ch}`
    let w = digitW.get(k)
    if (w == null) {
      if (ch === 'max') { w = 0; for (const d of '0123456789') w = Math.max(w, g.measureText(d).width) }
      else w = g.measureText(ch).width
      if (digitW.size > 400) digitW.clear()
      digitW.set(k, w)
    }
    return w
  }
  function fillNum(text, x, y) {
    const adv = charW('max')
    let cx = x
    let run = ''
    const flush = () => { if (run) { g.fillText(run, cx, y); cx += g.measureText(run).width; run = '' } }
    for (const ch of String(text)) {
      if (ch >= '0' && ch <= '9') {
        flush()
        g.fillText(ch, cx + (adv - charW(ch)) / 2, y)
        cx += adv
      } else run += ch
    }
    flush()
  }
  function makeHatch(color, step, alpha = 1) {
    const c = document.createElement('canvas')
    const s = Math.round(step * 2)
    c.width = s
    c.height = s
    const x = c.getContext('2d')
    x.globalAlpha = alpha
    x.strokeStyle = color
    x.lineWidth = 2.2
    x.beginPath()
    for (let k = -s; k <= s * 2; k += step) { x.moveTo(k, 0); x.lineTo(k - s, s) }
    x.stroke()
    const p = g.createPattern(c, 'repeat')
    return p
  }

  // ------------------------------------------------------------- geometry ---
  const gx0 = () => GUTTER_W
  const gx1 = () => Math.max(GUTTER_W + 10, W - VBAR_W)
  const gy0 = () => RULER_H
  const gy1 = () => Math.max(RULER_H + 20, H - HBAR_H - LEVEL_H - DIV_H)
  const ly0 = () => gy1() + DIV_H
  const ly1 = () => H - HBAR_H
  const texOpen = () => visTex.length > 0
  const texAll = () => visTex.length === texRows.length
  const texH = () => TEX_HEAD + visTex.length * TEX_ROW
  const py1 = () => Math.max(gy0() + 24, gy1() - texH())   // bottom of the pitched rows; the Textures strip sits under it
  const texTop = () => py1()
  const xOf = (t) => gx0() + PAD_L + (t - view.t0) * view.pps
  const tOf = (x) => view.t0 + (x - gx0() - PAD_L) / view.pps
  const rowTop = (r) => (r.kind === 'tex' ? texTop() + TEX_HEAD + Math.max(0, r.vi) * TEX_ROW : gy0() + r.y - view.sy)
  const lvOf = (y) => clamp((ly1() - 8 - y) / (LEVEL_H - 18), 0, 1)
  const yOfLv = (lv) => ly1() - 8 - clamp(lv, 0, 1) * (LEVEL_H - 18)
  const visSec = () => (gx1() - gx0() - PAD_L) / view.pps
  const contentEnd = () => {
    let e = 0
    for (const n of notes) if (n && Number.isFinite(n.at) && Number.isFinite(n.len)) e = Math.max(e, n.at + n.len)
    return e
  }
  const extent = () => Math.min(MAX_T, Math.max(2, contentEnd() * 1.2 + 0.5, insertT + 0.5))
  const minPps = () => (gx1() - gx0() - PAD_L) / MAX_T
  const MAX_PPS = 6000

  function clampView() {
    view.pps = clamp(view.pps, minPps(), MAX_PPS)
    view.t0 = clamp(view.t0, 0, Math.max(0, extent() - visSec()))
    view.sy = clamp(view.sy, 0, Math.max(0, contentH - (py1() - gy0())))
  }
  function zoomTo(pps, ax) {
    const t = tOf(ax)
    view.pps = clamp(pps, minPps(), MAX_PPS)
    view.t0 = t - (ax - gx0() - PAD_L) / view.pps
    clampView()
  }
  function zoomAnimated(target, ax) {
    target = clamp(target, minPps(), MAX_PPS)
    if (reduced()) { zoomTo(target, ax); invalidate(); return }
    tween = { from: view.pps, to: target, ax, start: performance.now() }
    invalidate()
  }
  // The automatic view: every note in time, and every pitched note from the lowest to the highest,
  // centred. Waits (needsFit) while the grid has no real size, as when the Notes tab is hidden; the
  // size observer runs it the moment the grid shows.
  function fit() {
    const gw = gx1() - gx0()
    if (W <= 0 || H <= 0 || gw <= 20 || gy1() - gy0() < 40) { needsFit = true; return }
    // an empty layer opens on 1.6 s of canvas, room to compose a game sound; otherwise fit the notes
    const end = notes.length ? Math.max(0.8, contentEnd() + 0.15) : 1.6
    view.pps = clamp((gw - PAD_L - 24) / end, minPps(), MAX_PPS)
    view.t0 = 0
    fitRowHeight()
    fitRows()
    clampView()
    needsFit = false
    autoView = true
  }
  // He scrolled, zoomed or edited: the view is his now, so a resize keeps it instead of fitting again.
  function takeView() { autoView = false }
  // Row height that shows every pitched note at once. A readable height when the notes leave room for
  // one; when they span more rows than that, rows shrink (down to ROW_FLOOR) so the lowest and the
  // highest note both show.
  function fitRowHeight() {
    const ah = py1() - gy0() - 6
    let lo = Infinity
    let hi = -Infinity
    for (const n of notes) {
      if (!n || !isPitched(n.v)) continue
      for (const nm of [n.n, n.to]) {
        const r = nm ? rowByKey.get(`p:${midiOf(nm)}`) : null
        if (r) { lo = Math.min(lo, r.idx); hi = Math.max(hi, r.idx) }
      }
    }
    const span = lo === Infinity ? (keyMode ? 10 : 20) : hi - lo + 2   // the rows used, plus half a row each side
    const [mn, mx] = keyMode ? ROWS_KEY : ROWS_ALL
    const floor = lo === Infinity ? mn : keyMode ? ROW_FLOOR.key : ROW_FLOOR.all
    const rh = clamp(Math.floor(ah / span), floor, mx)
    if (rh !== view.rh) { view.rh = rh; computeRows() }
  }
  // Centre the pitched rows on the middle of the notes' range (lowest to highest, glide targets too).
  // Rows were sized to hold that whole range; if even the smallest rows cannot, the middle stays centred.
  function fitRows() {
    const ah = py1() - gy0()
    let lo = Infinity
    let hi = -Infinity
    for (const n of notes) {
      if (!n || !isPitched(n.v)) continue
      for (const r of [rowOfNote(n), n.to ? rowByKey.get(`p:${midiOf(n.to)}`) : null]) {
        if (r) { lo = Math.min(lo, r.y + r.h / 2); hi = Math.max(hi, r.y + r.h / 2) }
      }
    }
    let c
    if (lo !== Infinity) {
      c = (lo + hi) / 2
    } else {
      const mid = rowByKey.get(`p:${keyPcs ? 77 : 72}`) || pitchRows[pitchRows.length >> 1] // F5 or C5
      c = mid ? mid.y + mid.h / 2 : 0
    }
    view.sy = c - ah / 2
  }

  // ------------------------------------------------------------------ rows ---
  function projectKey() {
    const st = store.get()
    const p = st.project
    if (p && Array.isArray(p.key) && p.key.length) return p.key
    if (!p && st.sound && st.sound.project === 'outposts' && kit.language && kit.language.KEY) return kit.language.KEY.pitchClasses
    return null
  }
  function computeRows() {
    const key = projectKey()
    keyPcs = key ? new Set(key.map(pcOf).filter((x) => x != null)) : null
    if (keyPcs && !keyPcs.size) keyPcs = null
    const lang = kit.language && kit.language.KEY
    if (keyPcs) {
      const same = lang && lang.pitchClasses.length === key.length && lang.pitchClasses.every((p, k) => pcOf(p) === pcOf(key[k]))
      keyName = same ? lang.name : `the key (${key.map(pretty).join(', ')})`
    } else keyName = ''
    keyMode = Boolean(keyPcs) && shared.rowsMode === 'key'
    const used = new Set()
    for (const n of notes) {
      if (!n || !isPitched(n.v)) continue
      const m = midiOf(n.n)
      if (m != null) used.add(m)
      const t = n.to != null ? midiOf(n.to) : null
      if (t != null) used.add(t)
    }
    const tonicPc = keyPcs ? pcOf(key[0]) : 0
    let lo = keyMode ? 48 + tonicPc : 48
    let hi = keyMode ? 106 : 108
    for (const m of used) { lo = Math.min(lo, m); hi = Math.max(hi, m) }
    const ph = view.rh ? clamp(view.rh, keyMode ? ROW_FLOOR.key : ROW_FLOOR.all, keyMode ? ROWS_KEY[1] : ROWS_ALL[1]) : keyMode ? 20 : 15
    const out = []
    let y = 0
    pitchRows = []
    texRows = []
    rowByKey = new Map()
    for (let m = hi; m >= lo; m--) {
      const pc = ((m % 12) + 12) % 12
      const inKey = !keyPcs || keyPcs.has(pc)
      if (keyMode && !inKey && !used.has(m)) continue
      const r = { kind: 'pitch', key: `p:${m}`, midi: m, name: nameOf(m), inKey, black: BLACK.has(pc), tonic: pc === tonicPc, y, h: ph, idx: pitchRows.length }
      out.push(r); pitchRows.push(r); rowByKey.set(r.key, r)
      y += ph
    }
    contentH = y
    const usedTex = new Set(notes.filter((n) => n && !isPitched(n.v)).map((n) => `t:${n.v}:${n.n}`))
    visTex = []
    for (const t of TEX) {
      const r = { kind: 'tex', key: `t:${t.v}:${t.mode}`, v: t.v, mode: t.mode, label: t.label, y: 0, h: TEX_ROW, idx: texRows.length, vi: -1 }
      out.push(r); texRows.push(r); rowByKey.set(r.key, r)
      const show = texPref === true || (texPref == null && (usedTex.has(r.key) || shared.instrument === t.v))
      if (show) { r.vi = visTex.length; visTex.push(r) }
    }
    rows = out
    rowsV++
  }
  function rowOfNote(n) {
    if (!n) return null
    if (isPitched(n.v)) { const m = midiOf(n.n); return m == null ? null : rowByKey.get(`p:${m}`) || null }
    return rowByKey.get(`t:${n.v}:${n.n}`) || null
  }
  function rowAt(y) {
    const tt = texTop()
    if (y >= tt) {
      if (y < tt + TEX_HEAD) return TEXHEAD
      return visTex[Math.floor((y - tt - TEX_HEAD) / TEX_ROW)] || null
    }
    const yy = y - gy0() + view.sy
    for (const r of pitchRows) if (yy >= r.y && yy < r.y + r.h) return r
    return null
  }
  // The pitch row (or texture row) nearest to y, for drags that leave their group.
  function groupRowAt(y, group) {
    if (group === 'tex') {
      if (!visTex.length) return null
      return visTex[clamp(Math.floor((y - texTop() - TEX_HEAD) / TEX_ROW), 0, visTex.length - 1)]
    }
    if (!pitchRows.length) return null
    const yy = Math.min(y, py1() - 1) - gy0() + view.sy
    if (yy < pitchRows[0].y) return pitchRows[0]
    for (const r of pitchRows) if (yy < r.y + r.h) return r
    return pitchRows[pitchRows.length - 1]
  }
  const offKey = (n) => {
    if (!keyPcs || !n || !isPitched(n.v)) return false
    const m = midiOf(n.n)
    if (m != null && !keyPcs.has(((m % 12) + 12) % 12)) return true
    const t = n.to != null ? midiOf(n.to) : null
    return t != null && !keyPcs.has(((t % 12) + 12) % 12)
  }

  // ---------------------------------------------------------------- sync ----
  function sync(force = false) {
    const st = store.get()
    const s = st.sound
    const l = s && Array.isArray(s.layers) ? s.layers.find((x) => x.id === st.layerId) : null
    const nextMode = !s ? 'none' : l && l.kind === 'notes' ? 'ok' : 'pick'
    const prevId = layerId
    if (layerId && layerId !== (l && l.id)) keepView(layerId)
    const prevNotes = notes
    layer = nextMode === 'ok' ? l : null
    layerId = layer ? layer.id : null
    notes = layer && Array.isArray(layer.notes) ? layer.notes : []
    if (layerId !== prevId) {
      sel = new Set()
      born = new Map()
      ghosts = []
      insertT = 0
      drag = null
      texPref = null
      // His own view of this layer comes back as he left it; anything else gets a fresh fit.
      const v = layerId && shared.views.get(layerId)
      if (v) { Object.assign(view, v); needsFit = false } else needsFit = true
      autoView = false
    } else if (notes !== prevNotes && !editing) {
      // Undo, redo or another module changed the notes: keep the selection only when the count held.
      if (notes.length !== prevNotes.length) { sel = new Set(); born = new Map() }
    }
    for (const i of [...sel]) if (i >= notes.length) sel.delete(i)
    if (!drag || force) computeRows()
    if (mode !== nextMode || force) { mode = nextMode; renderMode() }
    if (mode === 'ok') {
      if (needsFit) fit()
      clampView()
    } else if (mode === 'pick') renderPick()
    updateHead()
    updateFoot()
    invalidate()
  }

  // Remember a layer's view for when it is picked again, but only a view he made: a view that was never
  // fitted (the layer was picked while the Notes tab was hidden) or is still the automatic fit would come
  // back stale, so that layer fits afresh instead.
  function keepView(id) {
    if (needsFit || autoView) shared.views.delete(id)
    else shared.views.set(id, { pps: view.pps, t0: view.t0, sy: view.sy, rh: view.rh })
  }

  function renderMode() {
    const ok = mode === 'ok'
    head.hidden = !ok
    stage.hidden = !ok
    foot.hidden = !ok
    emptyEl.hidden = ok
    if (mode === 'none') {
      $('.rl-empty-title').textContent = 'No sound open'
      $('.rl-empty-text').textContent = 'Open a sound from the library, or make a new one, to write notes.'
      $('.rl-empty-acts').innerHTML = ''
    }
    if (ok) requestAnimationFrame(resize)
  }
  function renderPick() {
    const s = store.get().sound
    const notesLayers = (s && s.layers || []).filter((x) => x.kind === 'notes')
    $('.rl-empty-title').textContent = 'Pick a Notes layer, or add one'
    $('.rl-empty-text').textContent = notesLayers.length
      ? 'The note grid writes melodies and textures with the nine instruments. Pick a Notes layer, or add a new one.'
      : 'The note grid writes melodies and textures with the nine instruments. This sound has no Notes layer yet.'
    const acts = $('.rl-empty-acts')
    acts.innerHTML = notesLayers.map((x) => `<button type="button" class="rl-key" data-layer="${x.id}"><span class="rl-dot" style="--c:${colorOf((x.notes && x.notes[0] && x.notes[0].v) || 'pan')}"></span>${escapeHtml(x.name || 'Notes')}</button>`).join('') +
      '<button type="button" class="rl-key gold" data-act="add">Add a Notes layer</button>'
  }
  const escapeHtml = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]))

  // ---------------------------------------------------------------- edits ---
  function editNotes(label, fn, merge) {
    const id = layerId
    if (!id) return false
    takeView()
    editing = true
    try {
      return store.edit(label, (d) => {
        const L = d.layers.find((x) => x.id === id)
        if (!L || L.kind !== 'notes') return
        if (!Array.isArray(L.notes)) L.notes = []
        fn(L.notes, L)
      }, merge ? { merge } : {})
    } finally {
      editing = false
    }
  }
  function endGestureMerge() { if (store.endMerge) store.endMerge() }

  // -------------------------------------------------------------- audition --
  // Renders the one note and plays it, a tick later so the grid paints the click first.
  function hear(note) {
    if (!shared.hear || !audio || !kit.render || !note) return
    if (audio.playing && audio.label !== 'note') return // the transport is playing: never cut it off
    const n = { v: note.v, n: note.n, at: 0, len: clamp(Number(note.len) || 0.3, MIN_LEN, 3), lv: note.lv == null ? 1 : note.lv }
    if (note.to && isPitched(note.v)) n.to = note.to
    lastHeard = performance.now()
    setTimeout(() => {
      if (destroyed || (audio.playing && audio.label !== 'note')) return
      try {
        const s = kit.render.render({ id: 'note', notes: [n] })
        let pk = 0
        for (let i = 0; i < s.length; i++) { const a = Math.abs(s[i]); if (a > pk) pk = a }
        if (pk > 0.85) { const k = 0.85 / pk; for (let i = 0; i < s.length; i++) s[i] *= k }
        audio.play(s, { label: 'note' })
      } catch { /* a note the engine cannot play: stay quiet */ }
    }, 0)
  }
  const sampleNote = (v) => (isPitched(v) ? { v, n: 'Bb5', len: NATURAL[v] || 0.4, lv: 0.9 } : { v, n: (INSTR[v] && INSTR[v].modes && INSTR[v].modes[0]) || 'up', len: NATURAL[`${v}:${(INSTR[v] && INSTR[v].modes && INSTR[v].modes[0])}`] || 0.3, lv: 0.9 })

  // --------------------------------------------------------------- drawing --
  function invalidate() { if (!raf && !destroyed) raf = requestAnimationFrame(frame) }
  function frame(now) {
    raf = 0
    if (destroyed || mode !== 'ok') return
    let more = false
    if (tween) {
      const k = clamp((now - tween.start) / 150, 0, 1)
      zoomTo(tween.from * (tween.to / tween.from) ** easeOut(k), tween.ax)
      if (k >= 1) tween = null
      else more = true
    }
    for (const [i, t] of born) { if (now - t > 220) born.delete(i); else more = true }
    ghosts = ghosts.filter((gh) => now - gh.t < 200)
    if (ghosts.length) more = true
    draw(now)
    if (more) invalidate()
  }

  function rrect(x, y, w, h, r) {
    r = Math.max(0, Math.min(r, w / 2, h / 2))
    g.beginPath()
    g.moveTo(x + r, y)
    g.arcTo(x + w, y, x + w, y + h, r)
    g.arcTo(x + w, y + h, x, y + h, r)
    g.arcTo(x, y + h, x, y, r)
    g.arcTo(x, y, x + w, y, r)
    g.closePath()
  }

  // Notes on the same row that start together (a unison of two instruments) share the row
  // in lanes, so neither hides the other.
  function laneMap() {
    const c = laneCache
    if (c.notes === notes && c.pps === view.pps && c.rowsV === rowsV) return c.map
    const map = new Map()
    const byRow = new Map()
    notes.forEach((n, i) => {
      const r = rowOfNote(n)
      if (!r) return
      if (!byRow.has(r)) byRow.set(r, [])
      byRow.get(r).push(i)
    })
    for (const list of byRow.values()) {
      if (list.length < 2) continue
      list.sort((x, y) => notes[x].at - notes[y].at || x - y)
      let k = 0
      while (k < list.length) {
        let j = k + 1
        const a0 = notes[list[k]].at
        while (j < list.length && ((notes[list[j]].at - a0) * view.pps < 6 || notes[list[j]].at - a0 < 0.004)) j++
        if (j - k > 1) for (let q = k; q < j; q++) map.set(list[q], { lane: q - k, lanes: j - k })
        k = j
      }
    }
    laneCache = { notes, pps: view.pps, rowsV, map }
    return map
  }
  function noteRect(n, r, i) {
    const x0 = xOf(n.at)
    const x1 = Math.max(x0 + 8, xOf(n.at + n.len))
    let y0 = rowTop(r) + 2
    let h = r.h - 4
    const ln = i != null ? laneMap().get(i) : null
    if (ln) {
      const lh = h / ln.lanes
      y0 += ln.lane * lh
      h = lh - (ln.lane < ln.lanes - 1 ? 1 : 0)
    }
    return { x0, x1, y0, y1: y0 + h }
  }
  function drawOrder() {
    const idx = notes.map((_, i) => i)
    idx.sort((a, b) => (sel.has(a) ? 1 : 0) - (sel.has(b) ? 1 : 0) || notes[a].at - notes[b].at || a - b)
    return idx
  }
  function gridSteps() {
    const minor = (() => {
      let s = shared.snap
      for (const k of [1, 2, 4, 5, 10, 20, 40, 100, 200, 400, 1000]) { s = shared.snap * k; if (s * view.pps >= 8) break }
      return s
    })()
    let major = 1
    for (const s of [0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2, 5, 10, 20]) { major = s; if (s * view.pps >= 72) break }
    return { minor, major }
  }
  function playheadLocal() {
    const st = store.get()
    return (Number(st.playhead) || 0) - (layer ? Number(layer.start) || 0 : 0)
  }

  function draw(now) {
    g.setTransform(dpr, 0, 0, dpr, 0, 0)
    g.clearRect(0, 0, W, H)
    if (!layer || W < 40 || H < 40) return
    const X0 = gx0()
    const X1 = gx1()
    const Y0 = gy0()
    const Y1 = gy1()

    const PY1 = py1()
    const TT = texTop()
    const open = texOpen()
    const tonicPc = keyPcs ? pcOf(projectKey()[0]) : 0

    // ---- grid background and pitched rows
    g.fillStyle = C.well
    g.fillRect(X0, Y0, X1 - X0, Y1 - Y0)
    const { minor, major } = gridSteps()
    const ta = Math.max(0, tOf(X0))
    const tb = tOf(X1)
    const timeLines = (ya, yb) => {
      for (let k = Math.ceil(ta / minor - 1e-6); k * minor <= tb; k++) {
        const t = k * minor
        const x = Math.round(xOf(t)) + 0.5
        const isSec = Math.abs(t - Math.round(t)) < 1e-6
        const isMajor = Math.abs(t / major - Math.round(t / major)) < 1e-6
        g.fillStyle = isSec ? C.gridBar : isMajor ? C.gridMajor : C.gridMinor
        g.fillRect(x - 0.5, ya, isSec ? 2 : 1, yb - ya)
      }
      const endX = xOf(contentEnd())
      if (endX < X1 && notes.length) { g.fillStyle = C.past; g.fillRect(Math.max(X0, endX), ya, X1 - Math.max(X0, endX), yb - ya) }
      const zx = xOf(0)
      if (zx > X0) { g.fillStyle = C.past; g.fillRect(X0, ya, zx - X0, yb - ya) }
    }
    const ph = playheadLocal()
    const order = drawOrder()

    g.save()
    g.beginPath(); g.rect(X0, Y0, X1 - X0, PY1 - Y0); g.clip()
    for (const r of pitchRows) {
      const y = rowTop(r)
      if (y + r.h < Y0 || y > PY1) continue
      if (keyMode) {
        if (Math.floor((r.midi - tonicPc) / 12) % 2) { g.fillStyle = C.rowAlt; g.fillRect(X0, y, X1 - X0, r.h) }
        if (!r.inKey) { g.fillStyle = hatchRow; g.fillRect(X0, y, X1 - X0, r.h) }
      } else {
        if (r.black) { g.fillStyle = C.rowBlack; g.fillRect(X0, y, X1 - X0, r.h) }
        if (keyPcs && r.inKey) { g.fillStyle = C.rowKey; g.fillRect(X0, y, X1 - X0, r.h) }
      }
      g.fillStyle = (keyMode ? r.tonic : r.midi % 12 === 0) ? C.gridMajor : C.gridMinor
      g.fillRect(X0, y + r.h - 1, X1 - X0, 1)
      if (hoverRow === r) { g.fillStyle = C.rowHover; g.fillRect(X0, y, X1 - X0, r.h) }
    }
    timeLines(Y0, PY1)
    drawGhosts(now, 'pitch')
    g.textBaseline = 'middle'
    g.textAlign = 'left'
    for (const i of order) if (isPitched(notes[i].v)) drawNote(i, now, ph)
    g.restore()

    // ---- the Textures strip: paper and water, no pitch
    g.save()
    g.beginPath(); g.rect(X0, TT, X1 - X0, Y1 - TT); g.clip()
    g.fillStyle = C.card
    g.fillRect(X0, TT, X1 - X0, TEX_HEAD)
    const hiddenTex = notes.filter((n) => { const r = n && !isPitched(n.v) ? rowByKey.get(`t:${n.v}:${n.n}`) : null; return r && r.vi < 0 }).length
    g.font = '800 12.5px "Baloo 2", Nunito, sans-serif'
    g.fillStyle = hover && hover.area === 'texhead' ? C.ink : C.soft
    g.textBaseline = 'middle'
    g.textAlign = 'left'
    const headText = texAll() ? 'Textures \u00b7 paper and water, no pitch'
      : open ? 'Textures \u00b7 click here to show all five rows'
        : `Textures \u00b7 paper swishes and water${hiddenTex ? ` \u00b7 ${hiddenTex} hidden` : ''} \u00b7 click to open`
    g.fillText(headText, X0 + PAD_L, TT + TEX_HEAD / 2 + 1)
    if (open) {
      for (const r of visTex) {
        const y = rowTop(r)
        if (r.v === 'wave') { g.fillStyle = C.rowAlt; g.fillRect(X0, y, X1 - X0, r.h) }
        g.fillStyle = C.gridMinor
        g.fillRect(X0, y + r.h - 1, X1 - X0, 1)
        if (hoverRow === r) { g.fillStyle = C.rowHover; g.fillRect(X0, y, X1 - X0, r.h) }
      }
      timeLines(TT + TEX_HEAD, Y1)
      drawGhosts(now, 'tex')
      g.textBaseline = 'middle'
      g.textAlign = 'left'
      for (const i of order) if (!isPitched(notes[i].v) && (rowOfNote(notes[i]) || {}).vi >= 0) drawNote(i, now, ph)
    }
    g.restore()
    g.fillStyle = C.line
    g.fillRect(0, TT, W - VBAR_W, 2)
    g.fillStyle = C.gridMajor
    g.fillRect(0, TT + TEX_HEAD - 1, W - VBAR_W, 1)

    // ---- box select
    if (drag && drag.type === 'box' && drag.moved) {
      g.save()
      g.beginPath(); g.rect(X0, Y0, X1 - X0, Y1 - Y0); g.clip()
      const x = Math.min(drag.x0, drag.x1)
      const y = Math.min(drag.y0, drag.y1)
      const w = Math.abs(drag.x1 - drag.x0)
      const h = Math.abs(drag.y1 - drag.y0)
      g.fillStyle = C.selFill
      g.fillRect(x, y, w, h)
      g.setLineDash([5, 4])
      g.strokeStyle = C.sel
      g.lineWidth = 1.5
      g.strokeRect(x + 0.75, y + 0.75, w - 1.5, h - 1.5)
      g.setLineDash([])
      g.restore()
    }

    // ---- gutter: note names (or piano keys), then the texture rows
    g.fillStyle = C.card
    g.fillRect(0, Y0, X0, Y1 - Y0)
    g.save()
    g.beginPath(); g.rect(0, Y0, X0, PY1 - Y0); g.clip()
    g.textBaseline = 'middle'
    for (const r of pitchRows) {
      const y = rowTop(r)
      if (y + r.h < Y0 || y > PY1) continue
      const hot = hoverRow === r
      if (!keyMode) {
        g.fillStyle = r.black ? C.blackKey : C.whiteKey
        g.fillRect(0, y, r.black ? X0 * 0.6 : X0 - 2, r.h)
        if (r.black) { g.fillStyle = C.whiteKey; g.fillRect(X0 * 0.6, y, X0 * 0.4 - 2, r.h) }
        g.fillStyle = C.gridMinor
        g.fillRect(0, y + r.h - 1, X0, 1)
        if (keyPcs && r.inKey) { g.fillStyle = C.gold; g.fillRect(X0 - 8, y + 2, 4, r.h - 4) }
        if (r.midi % 12 === 0 || hot) {
          g.font = `${hot ? 900 : 800} 10.5px Nunito, sans-serif`
          g.fillStyle = r.black && !hot ? C.whiteKey : C.keyInk
          g.textAlign = 'right'
          g.fillText(pretty(r.name), X0 - 11, y + r.h / 2 + 1)
        }
      } else {
        if (r.tonic) { g.fillStyle = C.rowKey; g.fillRect(0, y, X0 - 2, r.h) }
        if (!r.inKey) { g.fillStyle = hatchRow; g.fillRect(0, y, X0 - 2, r.h) }
        g.fillStyle = C.gridMinor
        g.fillRect(0, y + r.h - 1, X0, 1)
        g.font = `${r.tonic || hot ? 900 : 800} ${r.h >= 16 ? 11.5 : 10.5}px Nunito, sans-serif`
        g.fillStyle = !r.inKey ? C.bad : r.tonic ? C.ink : C.gutText
        g.textAlign = 'right'
        g.fillText(pretty(r.name), X0 - 12, y + r.h / 2 + 1)
      }
      if (hot) { g.fillStyle = C.rowHover; g.fillRect(0, y, X0, r.h) }
    }
    g.restore()
    g.save()
    g.beginPath(); g.rect(0, TT, X0, Y1 - TT); g.clip()
    g.fillStyle = C.card
    g.fillRect(0, TT, X0, Y1 - TT)
    // chevron: open or closed
    g.strokeStyle = C.soft
    g.lineWidth = 2
    g.lineCap = 'round'
    g.lineJoin = 'round'
    g.beginPath()
    const cy = TT + TEX_HEAD / 2 + 1
    if (texAll()) { g.moveTo(8, cy - 2.5); g.lineTo(12, cy + 1.5); g.lineTo(16, cy - 2.5) } else { g.moveTo(10, cy - 4); g.lineTo(14, cy); g.lineTo(10, cy + 4) }
    g.stroke()
    g.lineCap = 'butt'
    g.font = '800 11px Nunito, sans-serif'
    g.fillStyle = C.soft
    g.textAlign = 'left'
    g.textBaseline = 'middle'
    g.fillText('Textures', 21, cy)
    if (open) {
      for (const r of visTex) {
        const y = rowTop(r)
        const hot = hoverRow === r
        g.fillStyle = colorOf(r.v)
        g.beginPath(); g.arc(10, y + r.h / 2, 4, 0, Math.PI * 2); g.fill()
        g.strokeStyle = C.outline; g.lineWidth = 1.5; g.stroke()
        g.font = `${hot ? 900 : 800} 10.5px Nunito, sans-serif`
        g.fillStyle = hot ? C.ink : C.gutText
        g.fillText(r.label, 18, y + r.h / 2 + 1)
        g.fillStyle = C.gridMinor
        g.fillRect(0, y + r.h - 1, X0, 1)
        if (hot) { g.fillStyle = C.rowHover; g.fillRect(0, y, X0, r.h) }
      }
    }
    g.restore()
    g.textAlign = 'left'
    g.fillStyle = C.line
    g.fillRect(X0 - 2, Y0, 2, Y1 - Y0)
    g.fillRect(0, TT, X0, 2)

    // ---- ruler
    g.fillStyle = C.card
    g.fillRect(0, 0, W, RULER_H)
    g.save()
    g.beginPath(); g.rect(X0, 0, X1 - X0, RULER_H); g.clip()
    g.font = numUsed.ruler = numFont(13)
    g.textBaseline = 'alphabetic'
    g.textAlign = 'left'
    for (let k = Math.ceil(ta / minor - 1e-6); k * minor <= tb; k++) {
      const t = k * minor
      const x = Math.round(xOf(t)) + 0.5
      const isMajor = Math.abs(t / major - Math.round(t / major)) < 1e-6
      g.fillStyle = C.soft
      g.fillRect(x - 0.5, isMajor ? RULER_H - 9 : RULER_H - 5, 1, isMajor ? 9 : 5)
      if (isMajor) { g.fillStyle = C.ink; fillNum(fmtTime(t, major), x + 4, RULER_H - 9) }
    }
    // the paste point
    const ix = xOf(insertT)
    if (ix >= X0 - 6 && ix <= X1 + 6) {
      g.fillStyle = C.gold
      g.strokeStyle = C.outline
      g.lineWidth = 1.5
      g.beginPath(); g.moveTo(ix - 6, RULER_H - 9); g.lineTo(ix + 6, RULER_H - 9); g.lineTo(ix, RULER_H - 1); g.closePath()
      g.fill(); g.stroke()
    }
    g.restore()
    g.fillStyle = C.line
    g.fillRect(0, RULER_H - 2, W, 2)
    // corner
    g.fillStyle = C.card
    g.fillRect(0, 0, X0 - 2, RULER_H - 2)
    g.font = '800 11px Nunito, sans-serif'
    g.fillStyle = C.soft
    g.textBaseline = 'middle'
    g.fillText(keyMode ? 'Key notes' : 'Notes', 8, RULER_H / 2)
    g.fillStyle = C.line
    g.fillRect(X0 - 2, 0, 2, RULER_H)

    // ---- level lane
    drawLevels(now)

    // ---- divider between grid and level lane
    g.fillStyle = C.line
    g.fillRect(0, Y1, W, 2)
    g.fillRect(0, ly0() - 2, W, 2)
    g.fillStyle = C.card
    g.fillRect(0, Y1 + 2, W, DIV_H - 4)

    // ---- playhead
    if (playing) {
      const x = xOf(ph)
      if (x >= X0 && x <= X1) {
        g.fillStyle = C.play
        g.fillRect(Math.round(x) - 1, 4, 2, ly1() - 4)
        g.beginPath(); g.moveTo(x - 6, 2); g.lineTo(x + 6, 2); g.lineTo(x, 10); g.closePath(); g.fill()
      }
    }

    // ---- scroll bars
    g.fillStyle = C.card
    g.fillRect(0, H - HBAR_H, W, HBAR_H)
    g.fillRect(X1, Y0, VBAR_W, Y1 - Y0)
    const hb = hThumb()
    if (hb) { g.fillStyle = drag && drag.type === 'hbar' ? C.soft : C.thumb; rrect(hb.x, H - HBAR_H + 3, hb.w, HBAR_H - 6, 4); g.fill() }
    const vb = vThumb()
    if (vb) { g.fillStyle = drag && drag.type === 'vbar' ? C.soft : C.thumb; rrect(X1 + 3, vb.y, VBAR_W - 6, vb.h, 4); g.fill() }
    g.fillStyle = C.line
    g.fillRect(X1, Y0, 2, Y1 - Y0)
  }

  function drawGhosts(now, group) {
    for (const gh of ghosts) {
      if (gh.group !== group) continue
      const k = clamp((now - gh.t) / 200, 0, 1)
      g.globalAlpha = 1 - k
      const cx = (gh.x0 + gh.x1) / 2
      const cy = (gh.y0 + gh.y1) / 2
      const s = 1 - 0.25 * k
      rrect(cx - ((gh.x1 - gh.x0) * s) / 2, cy - ((gh.y1 - gh.y0) * s) / 2, (gh.x1 - gh.x0) * s, (gh.y1 - gh.y0) * s, 5)
      g.fillStyle = gh.color
      g.fill()
      g.globalAlpha = 1
    }
  }

  const widths = new Map()
  function textWidth(text, font) {
    const k = `${font}|${text}`
    let w = widths.get(k)
    if (w == null) {
      const f = g.font
      g.font = font
      w = g.measureText(text).width
      g.font = f
      if (widths.size > 2000) widths.clear()
      widths.set(k, w)
    }
    return w
  }

  function drawNote(i, now, ph) {
    const n = notes[i]
    const r = rowOfNote(n)
    if (!r) return
    const X0 = gx0()
    const X1 = gx1()
    let { x0, x1, y0, y1 } = noteRect(n, r, i)
    const glideRow = n.to && isPitched(n.v) ? rowByKey.get(`p:${midiOf(n.to)}`) : null
    if (x1 < X0 - 4 || x0 > X1 + 4) return
    const yTop = rowTop(r)
    if (r.kind === 'pitch' && (yTop + r.h < gy0() || yTop > py1()) && !glideRow) return
    const col = colorOf(n.v)
    const selected = sel.has(i)
    const hot = hover && hover.area === 'note' && hover.i === i
    const b = born.get(i)
    let h = y1 - y0
    if (b != null && !reduced()) {
      const k = easeBack(clamp((now - b) / 200, 0, 1))
      const cy = (y0 + y1) / 2
      h = Math.max(2, h * k)
      y0 = cy - h / 2
      y1 = cy + h / 2
    }
    const w = x1 - x0
    const lv = n.lv == null ? 1 : n.lv

    // glide ribbon (behind the bar)
    if (glideRow) {
      const ya = yTop + r.h / 2
      const yb = rowTop(glideRow) + glideRow.h / 2
      const xa = x0 + Math.min(10, w * 0.15)
      const xm = Math.max(xa + 2, xOf(n.at + 0.45 * n.len))
      const xe = x1
      g.beginPath()
      g.moveTo(xa, ya)
      g.bezierCurveTo((xa + xm) / 2, ya, (xa + xm) / 2, yb, xm, yb)
      g.lineTo(xe, yb)
      g.lineCap = 'round'
      g.strokeStyle = C.outline
      g.lineWidth = 6
      g.stroke()
      g.strokeStyle = col
      g.lineWidth = 3
      g.stroke()
      g.lineCap = 'butt'
      g.beginPath(); g.arc(xe, yb, selected || (hover && hover.i === i) ? 6 : 5, 0, Math.PI * 2)
      g.fillStyle = col; g.fill()
      g.strokeStyle = selected ? C.sel : C.outline; g.lineWidth = 2; g.stroke()
    }

    // playback flash: a note lights up as the playhead reaches it
    let flash = 0
    if (playing && ph >= n.at && ph < n.at + 0.2) flash = 1 - (ph - n.at) / 0.2

    // lift
    g.fillStyle = C.outline
    rrect(x0, y0 + (selected ? 3 : 2), w, h, 5)
    g.fill()
    // body: solid at the strike, paling toward the end of its ring (opaque, so it reads on any theme);
    // a quiet note is paler all through
    const grad = g.createLinearGradient(x0, 0, x1, 0)
    const pale = 0.42 * (1 - lv)
    grad.addColorStop(0, mixWhite(col, pale))
    grad.addColorStop(Math.min(1, 14 / Math.max(14, w)), mixWhite(col, pale))
    grad.addColorStop(1, mixWhite(col, 0.5 + pale * 0.6))
    rrect(x0, y0, w, h, 5)
    g.fillStyle = grad
    g.fill()
    if (offKey(n)) { g.fillStyle = hatch; g.fill() }
    if (flash > 0) { g.fillStyle = `rgba(255,255,255,${0.65 * flash})`; g.fill() }
    g.strokeStyle = C.outline
    g.lineWidth = selected ? 2.4 : 2
    g.stroke()
    // clay highlight
    if (h >= 9) {
      g.fillStyle = 'rgba(255,255,255,.45)'
      g.fillRect(x0 + 4, y0 + 2.5, Math.max(0, Math.min(w - 8, 40)), 1.5)
    }
    if (selected) {
      g.strokeStyle = C.sel
      g.lineWidth = 2
      rrect(x0 - 3, y0 - 3, w + 6, h + 6, 7)
      g.stroke()
    } else if (hot) {
      g.strokeStyle = C.outline
      g.lineWidth = 1
      rrect(x0 - 2, y0 - 2, w + 4, h + 4, 6)
      g.stroke()
    }
    // right-edge grip
    if ((hot || selected) && w >= 18 && h >= 9) {
      g.fillStyle = 'rgba(46,26,12,.55)'
      g.fillRect(x1 - 6, y0 + 3, 1.5, h - 6)
      g.fillRect(x1 - 3.5, y0 + 3, 1.5, h - 6)
    }
    // label, only where it fits (no clipping: fast with hundreds of notes)
    if (w >= 24 && h >= 10) {
      const font = h >= 14 ? FONT_NOTE : FONT_NOTE_SM
      const label = isPitched(n.v) ? pretty(n.n) + (n.to ? ` → ${pretty(n.to)}` : '') : n.n
      const tw = textWidth(label, font)
      const short = tw + 14 > w && n.to ? pretty(n.n) : null
      const text = tw + 14 <= w ? label : short && textWidth(short, font) + 14 <= w ? short : null
      if (text) {
        if (g.font !== font) g.font = font
        g.fillStyle = '#3d2413'
        g.fillText(text, x0 + 6, (y0 + y1) / 2 + 1)
      }
    }
    // off-key badge
    if (offKey(n)) {
      g.beginPath(); g.arc(x0 + 1, y0 + 1, 6, 0, Math.PI * 2)
      g.fillStyle = C.bad; g.fill()
      g.strokeStyle = C.outline; g.lineWidth = 1.5; g.stroke()
      g.fillStyle = '#fff'
      g.fillRect(x0 + 0.2, y0 - 2.6, 1.7, 4.2)
      g.fillRect(x0 + 0.2, y0 + 2.6, 1.7, 1.6)
    }
  }

  function stems() {
    const list = notes.map((n, i) => ({ i, x: xOf(n.at) })).sort((a, b) => a.x - b.x || a.i - b.i)
    let k = 0
    while (k < list.length) {
      let j = k + 1
      while (j < list.length && list[j].x - list[k].x < 4) j++
      const m = j - k
      if (m > 1) for (let q = 0; q < m; q++) list[k + q].x += (q - (m - 1) / 2) * 7
      k = j
    }
    return list
  }
  function drawLevels(now) {
    const X0 = gx0()
    const X1 = gx1()
    const top = ly0()
    const bot = ly1()
    g.fillStyle = C.lane
    g.fillRect(X0, top, X1 - X0, bot - top)
    g.fillStyle = C.card
    g.fillRect(0, top, X0, bot - top)
    g.fillRect(X1, top, W - X1, bot - top)
    for (const lv of [0, 0.5, 1]) {
      g.fillStyle = lv === 0 ? C.gridMajor : C.gridMinor
      g.fillRect(X0, Math.round(yOfLv(lv)), X1 - X0, 1)
    }
    g.font = '800 11px Nunito, sans-serif'
    g.fillStyle = C.soft
    g.textBaseline = 'middle'
    g.textAlign = 'left'
    g.fillText('Level', 8, (top + bot) / 2 - 6)
    g.font = numUsed.level = numFont(11.5)
    fillNum('100%', 8, (top + bot) / 2 + 9)
    g.fillStyle = C.line
    g.fillRect(X0 - 2, top, 2, bot - top)
    g.save()
    g.beginPath(); g.rect(X0, top, X1 - X0, bot - top); g.clip()
    const list = stems()
    list.sort((a, b) => (sel.has(a.i) ? 1 : 0) - (sel.has(b.i) ? 1 : 0))
    const base = yOfLv(0)
    for (const { i, x } of list) {
      const n = notes[i]
      if (x < X0 - 8 || x > X1 + 8) continue
      const lv = n.lv == null ? 1 : n.lv
      const y = yOfLv(lv)
      const selected = sel.has(i)
      const hot = hover && hover.area === 'level' && hover.i === i
      g.fillStyle = C.outline
      g.fillRect(x - 2.5, y, 5, base - y + 1)
      g.fillStyle = colorOf(n.v)
      g.fillRect(x - 1.2, y, 2.4, base - y)
      g.beginPath(); g.arc(x, y, hot || selected ? 6.5 : 5.5, 0, Math.PI * 2)
      g.fillStyle = colorOf(n.v); g.fill()
      g.strokeStyle = C.outline; g.lineWidth = 2; g.stroke()
      if (selected) { g.beginPath(); g.arc(x, y, 9.5, 0, Math.PI * 2); g.strokeStyle = C.sel; g.lineWidth = 2; g.stroke() }
    }
    if (drag && drag.type === 'level' && drag.paint && drag.px != null) {
      g.setLineDash([4, 4])
      g.strokeStyle = C.sel
      g.lineWidth = 1.5
      g.beginPath(); g.moveTo(X0, drag.py); g.lineTo(X1, drag.py); g.stroke()
      g.setLineDash([])
    }
    g.restore()
  }

  function hThumb() {
    const X0 = gx0()
    const X1 = gx1()
    const ext = extent()
    const vs = visSec()
    if (vs >= ext - 1e-6 && view.t0 <= 1e-6) return null
    const total = Math.max(ext, view.t0 + vs)
    const w = Math.max(28, (vs / total) * (X1 - X0))
    const x = X0 + (view.t0 / Math.max(1e-6, total - vs)) * (X1 - X0 - w)
    return { x, w, total }
  }
  function vThumb() {
    const Y0 = gy0()
    const Y1 = py1()
    const gh = Y1 - Y0
    if (contentH <= gh) return null
    const h = Math.max(24, (gh / contentH) * gh)
    const y = Y0 + (view.sy / (contentH - gh)) * (gh - h)
    return { y, h }
  }

  // ---------------------------------------------------------------- hits ----
  function hitNote(x, y) {
    const order = drawOrder()
    // glide handles first: they sit in other rows than their notes
    for (let k = order.length - 1; k >= 0; k--) {
      const i = order[k]
      const n = notes[i]
      if (!n.to || !isPitched(n.v)) continue
      const r = rowOfNote(n)
      const rt = rowByKey.get(`p:${midiOf(n.to)}`)
      if (!r || !rt) continue
      const { x1 } = noteRect(n, r, i)
      const hy = rowTop(rt) + rt.h / 2
      if (hy < gy0() || hy > py1()) continue
      if (Math.hypot(x - x1, y - hy) <= 8) return { i, part: 'glide' }
    }
    for (let k = order.length - 1; k >= 0; k--) {
      const i = order[k]
      const n = notes[i]
      const r = rowOfNote(n)
      if (!r) continue
      if (r.kind === 'tex' && r.vi < 0) continue
      const { x0, x1, y0, y1 } = noteRect(n, r, i)
      if (r.kind === 'pitch' && (y1 < gy0() || y0 > py1())) continue
      if (y >= y0 - 1 && y <= y1 + 1 && x >= x0 - 1 && x <= x1 + 3) {
        const edge = clamp((x1 - x0) * 0.3, 4, 9)
        return { i, part: x >= x1 - edge ? 'end' : 'body' }
      }
    }
    return null
  }
  function hitStem(x, y) {
    let best = null
    let bd = 8
    for (const s of stems()) {
      const n = notes[s.i]
      const yy = yOfLv(n.lv == null ? 1 : n.lv)
      const dx = Math.abs(s.x - x)
      if (dx > 8) continue
      if (y < yy - 10) continue
      const d = dx - (sel.has(s.i) ? 0.5 : 0)
      if (d < bd) { bd = d; best = s.i }
    }
    return best
  }
  function hit(x, y) {
    const X0 = gx0()
    const X1 = gx1()
    const Y0 = gy0()
    const Y1 = gy1()
    if (y >= H - HBAR_H) return { area: 'hbar' }
    if (x >= X1 && y >= Y0 && y < py1()) return { area: 'vbar' }
    if (y < Y0) return x >= X0 ? { area: 'ruler', t: tOf(x) } : { area: 'corner' }
    if (y < Y1) {
      const row = rowAt(y)
      if (row === TEXHEAD) return { area: 'texhead' }
      if (x >= X1) return { area: 'none' }
      if (x < X0) return { area: 'gutter', row }
      const hn = hitNote(x, y)
      if (hn) return { area: 'note', ...hn, row }
      return { area: 'grid', t: tOf(x), row }
    }
    if (y >= ly0() && y < ly1()) {
      if (x < X0 || x >= X1) return { area: 'none' }
      return { area: 'level', i: hitStem(x, y), t: tOf(x) }
    }
    return { area: 'none' }
  }

  // -------------------------------------------------------------- helpers ---
  function snapT(t, e, how = 'round') {
    if (e && e.altKey) return r3(t)
    const s = shared.snap
    const k = how === 'floor' ? Math.floor(t / s + 1e-6) : how === 'ceil' ? Math.ceil(t / s - 1e-6) : Math.round(t / s)
    return r4(k * s)
  }
  const posOf = (e) => { const b = canvas.getBoundingClientRect(); return { x: e.clientX - b.left, y: e.clientY - b.top } }
  const groupOf = (n) => (isPitched(n.v) ? 'pitch' : 'tex')
  const texIndexOf = (n) => { const r = rowByKey.get(`t:${n.v}:${n.n}`); return r ? r.vi : -1 }
  const pitchIndexOf = (name) => { const r = rowByKey.get(`p:${midiOf(name)}`); return r ? r.idx : -1 }
  const lenKey = (n) => (isPitched(n.v) ? n.v : `${n.v}:${n.n}`)
  function setSel(next) {
    sel = next
    updateFoot()
    updateHead()
    invalidate()
  }
  function selectedSorted() { return [...sel].filter((i) => notes[i]).sort((a, b) => notes[a].at - notes[b].at || a - b) }
  function rhythmSpan(list) {
    const ats = list.map((n) => n.at)
    const lo = Math.min(...ats)
    const hi = Math.max(...ats)
    const onsets = [...new Set(ats.map((a) => r4(a)))].sort((a, b) => a - b)
    if (onsets.length > 1) return r4(hi - lo + (hi - lo) / (onsets.length - 1))
    const longest = Math.max(...list.map((n) => n.len))
    return Math.max(shared.snap, snapT(Math.min(longest, 0.5), null, 'ceil'))
  }
  function autoScrollEdge(x) {
    const X1 = gx1()
    const X0 = gx0()
    if (x > X1 - 14) view.t0 += (x - (X1 - 14)) / view.pps * 0.35
    else if (x < X0 + 6 && view.t0 > 0) view.t0 -= (X0 + 6 - x) / view.pps * 0.35
    clampView()
  }

  // ------------------------------------------------------------- pointer ----
  function onDown(e) {
    if (mode !== 'ok' || e.button !== 0) return
    takeView()
    pointerFocusing = true
    root.dataset.kbd = 'false'
    root.focus({ preventScroll: true })
    pointerFocusing = false
    closeMenu()
    const p = posOf(e)
    const h = hit(p.x, p.y)
    try { canvas.setPointerCapture(e.pointerId) } catch { /* synthetic events */ }
    const mk = `roll-${++gesture}`
    if (h.area === 'hbar') {
      const th = hThumb()
      if (!th) return
      if (p.x < th.x || p.x > th.x + th.w) { view.t0 += (p.x < th.x ? -1 : 1) * visSec() * 0.8; clampView(); invalidate(); return }
      drag = { type: 'hbar', x: p.x, t0: view.t0, th }
    } else if (h.area === 'vbar') {
      const th = vThumb()
      if (!th) return
      if (p.y < th.y || p.y > th.y + th.h) { view.sy += (p.y < th.y ? -1 : 1) * (py1() - gy0()) * 0.8; clampView(); invalidate(); return }
      drag = { type: 'vbar', y: p.y, sy: view.sy, th }
    } else if (h.area === 'texhead') {
      texPref = !texAll()
      computeRows()
      clampView()
      drag = { type: 'noop' }
    } else if (h.area === 'ruler') {
      insertT = clamp(snapT(h.t, e), 0, MAX_T)
      drag = { type: 'ruler' }
      updateFoot()
    } else if (h.area === 'gutter') {
      const r = h.row
      if (r && r.kind === 'pitch') {
        const v = isPitched(shared.instrument) ? shared.instrument : shared.lastPitched
        hear({ v, n: r.name, len: shared.lens[v] || NATURAL[v] || 0.4, lv: 0.9 })
      } else if (r && r.kind === 'tex') hear({ v: r.v, n: r.mode, len: NATURAL[`${r.v}:${r.mode}`] || 0.3, lv: 0.9 })
      drag = { type: 'gutter', row: r }
    } else if (h.area === 'level') {
      startLevel(e, p, h, mk)
    } else if (h.area === 'note') {
      const n = notes[h.i]
      if (h.part === 'glide') {
        if (!sel.has(h.i)) setSel(new Set([h.i]))
        drag = { type: 'glide', i: h.i, mk, orig: { ...n }, moved: false }
      } else if (h.part === 'end' && e.altKey && isPitched(n.v)) {
        if (!sel.has(h.i)) setSel(new Set([h.i]))
        drag = { type: 'glide', i: h.i, mk, orig: { ...n }, moved: false }
      } else {
        let toggledOff = false
        if (e.shiftKey || e.ctrlKey || e.metaKey) {
          const next = new Set(sel)
          if (next.has(h.i)) { next.delete(h.i); toggledOff = true } else next.add(h.i)
          setSel(next)
        } else if (!sel.has(h.i)) setSel(new Set([h.i]))
        if (toggledOff) { drag = { type: 'noop' }; return }
        hear(n)
        const orig = new Map()
        for (const i of sel) if (notes[i]) orig.set(i, { ...notes[i] })
        const group = groupOf(n)
        let drMin = -Infinity
        let drMax = Infinity
        let minAt = Infinity
        for (const o of orig.values()) {
          minAt = Math.min(minAt, o.at)
          if (groupOf(o) !== group) continue
          const list = group === 'pitch' ? pitchRows : visTex
          const idxs = group === 'pitch' ? [pitchIndexOf(o.n)].concat(o.to ? [pitchIndexOf(o.to)] : []) : [texIndexOf(o)]
          for (const j of idxs) { if (j < 0) continue; drMin = Math.max(drMin, -j); drMax = Math.min(drMax, list.length - 1 - j) }
        }
        drag = {
          type: h.part === 'end' ? 'resize' : 'move',
          i: h.i, mk, orig, group, drMin, drMax, minAt,
          t0: tOf(p.x), x0: p.x, y0: p.y,
          anchorRow: group === 'pitch' ? pitchIndexOf(n.n) : texIndexOf(n),
          texList: visTex.slice(),
          lastDt: 0, lastDr: 0, lastLen: null, moved: false,
        }
      }
    } else if (h.area === 'grid') {
      if (tool === 'select' || e.ctrlKey || e.metaKey || e.shiftKey) {
        drag = { type: 'box', x0: p.x, y0: p.y, x1: p.x, y1: p.y, additive: e.shiftKey, base: e.shiftKey ? new Set(sel) : new Set(), moved: false, t: h.t }
      } else {
        startDraw(e, p, h, mk)
      }
    }
    updateCursor(h, e)
    invalidate()
  }

  function startDraw(e, p, h, mk) {
    const r = h.row
    if (!r || r.kind === 'head') { drag = { type: 'box', x0: p.x, y0: p.y, x1: p.x, y1: p.y, additive: false, base: new Set(), moved: false, t: h.t }; return }
    let note
    if (r.kind === 'tex') note = { v: r.v, n: r.mode }
    else note = { v: isPitched(shared.instrument) ? shared.instrument : shared.lastPitched, n: r.name }
    const k = lenKey(note)
    note.at = clamp(snapT(Math.max(0, h.t), e, 'floor'), 0, MAX_T - MIN_LEN)
    note.len = r4(clamp(shared.lens[k] || NATURAL[k] || 0.3, MIN_LEN, MAX_T - note.at))
    note.lv = NEW_LEVEL
    if (!editNotes('Draw note', (ns) => { ns.push({ ...note }) }, mk)) { drag = { type: 'noop' }; return }
    const i = notes.length - 1
    born.set(i, performance.now())
    setSel(new Set([i]))
    insertT = r4(note.at + Math.max(shared.snap, Math.min(note.len, 0.25)))
    hear(note)
    drag = { type: 'draw', i, mk, at: note.at, x0: p.x, key: k, len: note.len, dragged: false }
    if (firstEl) firstEl.dataset.gone = 'true'
  }

  function startLevel(e, p, h, mk) {
    if (h.i != null) {
      const i = h.i
      if (e.shiftKey || e.ctrlKey || e.metaKey) { const next = new Set(sel); next.add(i); setSel(next) }
      else if (!sel.has(i)) setSel(new Set([i]))
      const orig = new Map()
      for (const j of sel) if (notes[j]) orig.set(j, notes[j].lv == null ? 1 : notes[j].lv)
      drag = { type: 'level', i, mk, orig, paint: false, moved: false, y0: p.y }
    } else {
      drag = { type: 'level', i: null, mk, paint: true, px: p.x, py: p.y, moved: false, only: sel.size ? new Set(sel) : null }
      moveLevel(e, p)
    }
  }
  function moveLevel(e, p) {
    const d = drag
    if (!d.paint) {
      // relative: a click on a dot never changes it; dragging moves every selected dot together
      const delta = (d.y0 - p.y) / (LEVEL_H - 18)
      const changes = []
      for (const [j, o] of d.orig) {
        const v = r2(clamp(o + delta, 0, 1))
        if (notes[j] && (notes[j].lv == null ? 1 : notes[j].lv) !== v) changes.push([j, v])
      }
      if (changes.length) {
        editNotes('Change level', (ns) => { for (const [j, v] of changes) if (ns[j]) ns[j].lv = v }, d.mk)
        d.moved = true
      }
      return
    }
    // paint: every stem the pointer passes over takes the level under the pointer
    const xa = Math.min(d.px, p.x) - 3
    const xb = Math.max(d.px, p.x) + 3
    const changes = []
    for (const s of stems()) {
      if (s.x < xa || s.x > xb) continue
      if (d.only && !d.only.has(s.i)) continue
      const f = d.px === p.x ? 1 : (s.x - d.px) / (p.x - d.px)
      const v = r2(lvOf(d.py + (p.y - d.py) * clamp(f, 0, 1)))
      const n = notes[s.i]
      if ((n.lv == null ? 1 : n.lv) !== v) changes.push([s.i, v])
    }
    if (changes.length) {
      editNotes('Change level', (ns) => { for (const [j, v] of changes) if (ns[j]) ns[j].lv = v }, d.mk)
      d.moved = true
    }
    d.px = p.x
    d.py = p.y
  }

  function onMove(e) {
    if (mode !== 'ok') return
    const p = posOf(e)
    if (!drag) {
      const h = hit(p.x, p.y)
      const prevI = hover && hover.i
      const prevArea = hover && hover.area
      hover = h
      const nr = (h.area === 'grid' || h.area === 'note' || h.area === 'gutter') && h.row !== TEXHEAD ? h.row : null
      if (nr !== hoverRow || prevI !== h.i || prevArea !== h.area) { hoverRow = nr; invalidate() }
      updateCursor(h, e)
      updateFoot()
      return
    }
    const d = drag
    if (d.type === 'hbar') {
      const X0 = gx0()
      const X1 = gx1()
      const span = X1 - X0 - d.th.w
      view.t0 = d.t0 + ((p.x - d.x) / Math.max(1, span)) * (d.th.total - visSec())
      clampView(); invalidate(); return
    }
    if (d.type === 'vbar') {
      const gh = py1() - gy0()
      view.sy = d.sy + ((p.y - d.y) / Math.max(1, gh - d.th.h)) * (contentH - gh)
      clampView(); invalidate(); return
    }
    if (d.type === 'ruler') { insertT = clamp(snapT(tOf(p.x), e), 0, MAX_T); updateFoot(); invalidate(); return }
    if (d.type === 'level') { moveLevel(e, p); invalidate(); return }
    if (d.type === 'box') {
      d.x1 = p.x
      d.y1 = p.y
      if (Math.abs(d.x1 - d.x0) + Math.abs(d.y1 - d.y0) > 4) d.moved = true
      if (d.moved) {
        const xa = Math.min(d.x0, d.x1)
        const xb = Math.max(d.x0, d.x1)
        const ya = Math.min(d.y0, d.y1)
        const yb = Math.max(d.y0, d.y1)
        const next = new Set(d.base)
        notes.forEach((n, i) => {
          const r = rowOfNote(n)
          if (!r) return
          if (r.kind === 'tex' && r.vi < 0) return
          const q = noteRect(n, r, i)
          if (q.x1 >= xa && q.x0 <= xb && q.y1 >= ya && q.y0 <= yb) next.add(i)
        })
        sel = next
        updateFoot()
      }
      invalidate()
      return
    }
    if (d.type === 'draw') {
      autoScrollEdge(p.x)
      if (!d.dragged && Math.abs(p.x - d.x0) < 4) return
      d.dragged = true
      const end = snapT(tOf(p.x), e)
      const len = r4(clamp(end - d.at, MIN_LEN, MAX_T - d.at))
      if (len !== d.len) {
        d.len = len
        editNotes('Draw note', (ns) => { if (ns[d.i]) ns[d.i].len = len }, d.mk)
      }
      invalidate()
      return
    }
    if (d.type === 'move') {
      autoScrollEdge(p.x)
      if (!d.moved && Math.hypot(p.x - d.x0, p.y - d.y0) < 3) return
      d.moved = true
      const anchor = d.orig.get(d.i)
      const raw = anchor.at + (tOf(p.x) - d.t0)
      let dt = r4((e.altKey ? r3(raw) : snapT(raw, e)) - anchor.at)
      dt = Math.max(dt, -d.minAt)
      let dr = 0
      const r = groupRowAt(p.y, d.group)
      if (r && d.anchorRow >= 0) dr = clamp((d.group === 'pitch' ? r.idx : r.vi) - d.anchorRow, d.drMin, d.drMax)
      if (dt === d.lastDt && dr === d.lastDr) return
      const pitchChanged = dr !== d.lastDr
      d.lastDt = dt
      d.lastDr = dr
      editNotes('Move notes', (ns) => {
        for (const [i, o] of d.orig) {
          const n = ns[i]
          if (!n) continue
          n.at = r4(Math.max(0, o.at + dt))
          if (groupOf(o) !== d.group) continue
          if (d.group === 'pitch') {
            const j = pitchIndexOf(o.n)
            if (j >= 0) n.n = pitchRows[clamp(j + dr, 0, pitchRows.length - 1)].name
            if (o.to) { const jt = pitchIndexOf(o.to); if (jt >= 0) n.to = pitchRows[clamp(jt + dr, 0, pitchRows.length - 1)].name }
          } else {
            const j = d.texList.findIndex((x) => x.v === o.v && x.mode === o.n)
            if (j >= 0) { const tr = d.texList[clamp(j + dr, 0, d.texList.length - 1)]; n.v = tr.v; n.n = tr.mode }
          }
        }
      }, d.mk)
      if (pitchChanged && performance.now() - lastHeard > 70) hear(notes[d.i])
      invalidate()
      return
    }
    if (d.type === 'resize') {
      autoScrollEdge(p.x)
      d.moved = true
      const anchor = d.orig.get(d.i)
      const endOrig = anchor.at + anchor.len
      const raw = endOrig + (tOf(p.x) - d.t0)
      const end = e.altKey ? r3(raw) : snapT(raw, e)
      const dLen = end - endOrig
      if (d.lastLen === dLen) return
      d.lastLen = dLen
      editNotes('Change note length', (ns) => {
        for (const [i, o] of d.orig) {
          const n = ns[i]
          if (!n) continue
          n.len = r4(clamp(o.len + dLen, MIN_LEN, MAX_T - o.at))
        }
      }, d.mk)
      invalidate()
      return
    }
    if (d.type === 'glide') {
      const o = d.orig
      const r = groupRowAt(p.y, 'pitch')
      if (!r) return
      const target = r.name === o.n ? null : r.name
      if (target === (d.target === undefined ? o.to || null : d.target)) return
      d.target = target
      d.moved = true
      editNotes('Glide', (ns) => {
        const n = ns[d.i]
        if (!n) return
        if (target) n.to = target
        else delete n.to
      }, d.mk)
      invalidate()
    }
  }

  function onUp(e) {
    const d = drag
    if (!d) return
    drag = null
    try { canvas.releasePointerCapture(e.pointerId) } catch { /* not captured */ }
    if (['draw', 'move', 'resize', 'glide', 'level'].includes(d.type)) endGestureMerge()
    if (d.type === 'draw' && d.dragged) shared.lens[d.key] = d.len
    if (d.type === 'resize' && d.moved && notes[d.i]) shared.lens[lenKey(notes[d.i])] = notes[d.i].len
    if (d.type === 'move' && !d.moved && !(e.shiftKey || e.ctrlKey || e.metaKey) && sel.size > 1) setSel(new Set([d.i]))
    if (d.type === 'glide' && d.moved && notes[d.i]) hear(notes[d.i])
    if (d.type === 'box' && !d.moved) {
      if (!d.additive) setSel(new Set())
      insertT = clamp(snapT(d.t || 0, e), 0, MAX_T)
    }
    const before = rows.length
    computeRows()
    if (rows.length !== before) clampView()
    hover = hit(posOf(e).x, posOf(e).y)
    updateCursor(hover, e)
    updateFoot()
    updateHead()
    invalidate()
  }

  function onLeave() {
    if (drag) return
    hover = null
    hoverRow = null
    updateFoot()
    invalidate()
  }

  function onWheel(e) {
    if (mode !== 'ok') return
    e.preventDefault()
    takeView()
    const p = posOf(e)
    const unit = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? 240 : 1
    const dx = e.deltaX * unit
    const dy = e.deltaY * unit
    if (e.ctrlKey || e.metaKey) {
      tween = null
      zoomTo(view.pps * Math.exp(-dy * 0.0018), clamp(p.x, gx0(), gx1()))
    } else if (e.shiftKey || p.y >= texTop() || p.y < gy0() || Math.abs(dx) > Math.abs(dy)) {
      view.t0 += (Math.abs(dx) > Math.abs(dy) ? dx : dy) / view.pps
      clampView()
    } else {
      view.sy += dy
      clampView()
    }
    hover = hit(p.x, p.y)
    hoverRow = hover.area === 'grid' || hover.area === 'note' || hover.area === 'gutter' ? hover.row : null
    invalidate()
  }

  function updateCursor(h, e) {
    let c = 'default'
    const alt = (e && e.altKey) || altDown
    if (drag) {
      c = { move: 'grabbing', resize: 'ew-resize', draw: 'ew-resize', glide: 'ns-resize', level: 'ns-resize', hbar: 'grabbing', vbar: 'grabbing', box: 'crosshair', ruler: 'col-resize' }[drag.type] || 'default'
    } else if (h) {
      if (h.area === 'note') c = h.part === 'glide' ? 'ns-resize' : h.part === 'end' ? (alt && isPitched(notes[h.i].v) ? 'alias' : 'ew-resize') : 'grab'
      else if (h.area === 'grid') c = h.row && h.row.kind !== 'head' && tool === 'draw' && !(e && (e.ctrlKey || e.shiftKey)) ? 'copy' : 'crosshair'
      else if (h.area === 'level') c = h.i != null ? 'ns-resize' : 'crosshair'
      else if (h.area === 'ruler') c = 'col-resize'
      else if (h.area === 'gutter' || h.area === 'texhead') c = 'pointer'
    }
    if (canvas.style.cursor !== c) canvas.style.cursor = c
  }

  // ------------------------------------------------------------ keyboard ----
  function deleteSel() {
    const idxs = selectedSorted()
    if (!idxs.length) return
    const now = performance.now()
    for (const i of idxs) {
      const n = notes[i]
      const r = rowOfNote(n)
      if (r) { const q = noteRect(n, r, i); ghosts.push({ ...q, color: colorOf(n.v), t: now, group: r.kind }) }
    }
    const drop = new Set(idxs)
    if (editNotes(idxs.length === 1 ? 'Delete note' : 'Delete notes', (ns) => {
      for (let i = ns.length - 1; i >= 0; i--) if (drop.has(i)) ns.splice(i, 1)
    })) {
      born = new Map()
      setSel(new Set())
      computeRows()
    }
  }
  function copySel() {
    const idxs = selectedSorted()
    if (!idxs.length) return false
    const list = idxs.map((i) => ({ ...notes[i] }))
    const lo = Math.min(...list.map((n) => n.at))
    const span = rhythmSpan(list)
    shared.clip = { notes: list.map((n) => ({ ...n, at: r4(n.at - lo) })), span }
    insertT = r4(lo + span)
    return true
  }
  function pasteAt(t, label = 'Paste notes') {
    const clip = shared.clip
    if (!clip || !clip.notes.length) return
    const start = notes.length
    const add = clip.notes.map((n) => ({ ...n, at: r4(t + n.at) }))
    if (!editNotes(label, (ns) => { for (const n of add) ns.push({ ...n }) })) return
    const now = performance.now()
    const next = new Set()
    for (let k = 0; k < add.length; k++) { next.add(start + k); born.set(start + k, now) }
    insertT = r4(t + clip.span)
    computeRows()
    setSel(next)
    revealTime(t)
  }
  function duplicateSel() {
    const idxs = selectedSorted()
    if (!idxs.length) return
    const list = idxs.map((i) => ({ ...notes[i] }))
    const lo = Math.min(...list.map((n) => n.at))
    const span = rhythmSpan(list)
    const start = notes.length
    const add = list.map((n) => ({ ...n, at: r4(n.at + span) }))
    if (!editNotes(idxs.length === 1 ? 'Duplicate note' : 'Duplicate notes', (ns) => { for (const n of add) ns.push({ ...n }) })) return
    const now = performance.now()
    const next = new Set()
    for (let k = 0; k < add.length; k++) { next.add(start + k); born.set(start + k, now) }
    insertT = r4(lo + 2 * span)
    computeRows()
    setSel(next)
    revealTime(lo + span)
  }
  function nudgeTime(dir, e) {
    const idxs = selectedSorted()
    if (!idxs.length) return
    const step = e.altKey ? 0.001 : shared.snap * (e.shiftKey ? 4 : 1)
    const minAt = Math.min(...idxs.map((i) => notes[i].at))
    const dt = dir < 0 ? -Math.min(step, minAt) : step
    if (!dt) return
    editNotes('Nudge notes', (ns) => { for (const i of idxs) if (ns[i]) ns[i].at = r4(Math.max(0, ns[i].at + dt)) }, 'roll-nudge-time')
    revealTime(notes[idxs[0]].at)
  }
  function nudgePitch(dir, e) {
    const idxs = selectedSorted()
    if (!idxs.length) return
    editNotes('Move notes up or down', (ns) => {
      for (const i of idxs) {
        const n = ns[i]
        if (!n) continue
        if (isPitched(n.v)) {
          const move = (name) => {
            if (e.shiftKey) {
              const m = midiOf(name)
              return m == null ? name : nameOf(clamp(m + 12 * dir, 12, 131))
            }
            const j = pitchIndexOf(name)
            if (j < 0) return name
            return pitchRows[clamp(j - dir, 0, pitchRows.length - 1)].name // rows run high to low
          }
          n.n = move(n.n)
          if (n.to) n.to = move(n.to)
        } else {
          const j = texIndexOf(n)
          if (j < 0) continue
          const tr = visTex[clamp(j - dir, 0, visTex.length - 1)]
          n.v = tr.v
          n.n = tr.mode
        }
      }
    }, 'roll-nudge-pitch')
    computeRows()
    if (shared.hear && performance.now() - lastHeard > 60) hear(notes[idxs[0]])
    revealNote(idxs[0])
  }
  function revealTime(t) {
    const vs = visSec()
    if (t < view.t0 || t > view.t0 + vs * 0.92) { takeView(); view.t0 = t - vs * 0.2; clampView() }
    invalidate()
  }
  function revealNote(i) {
    const n = notes[i]
    const r = n && rowOfNote(n)
    if (!r) return
    if (r.kind === 'tex') { if (r.vi < 0) { texPref = true; computeRows(); clampView() } revealTime(n.at); return }
    const gh = py1() - gy0()
    if (r.y < view.sy || r.y + r.h > view.sy + gh) { takeView(); view.sy = r.y - gh / 2; clampView() }
    revealTime(n.at)
  }

  function onKey(e) {
    if (mode !== 'ok') return
    const inHead = e.target !== root && e.target.closest && e.target.closest('.rl-head')
    if (e.key === 'Alt') { altDown = true; e.preventDefault(); updateCursor(hover, e); return }
    if (inHead && (e.key === 'Enter' || e.key === ' ' || e.key.startsWith('Arrow'))) return
    const mod = e.ctrlKey || e.metaKey
    const k = e.key.length === 1 ? e.key.toLowerCase() : e.key
    let handled = true
    if (k === 'Delete' || k === 'Backspace') { if (sel.size) deleteSel(); else handled = false }
    else if (mod && k === 'c') { if (!copySel()) handled = false }
    else if (mod && k === 'x') { if (copySel()) deleteSel(); else handled = false }
    else if (mod && k === 'v') { if (shared.clip) pasteAt(insertT); else handled = false }
    else if (mod && k === 'd') duplicateSel()
    else if (mod && k === 'a') setSel(new Set(notes.map((_, i) => i)))
    else if (!mod && (k === 'ArrowLeft' || k === 'ArrowRight')) { if (sel.size) nudgeTime(k === 'ArrowLeft' ? -1 : 1, e); else handled = false }
    else if (!mod && (k === 'ArrowUp' || k === 'ArrowDown')) { if (sel.size) nudgePitch(k === 'ArrowUp' ? 1 : -1, e); else handled = false }
    else if (k === 'Escape') { if (sel.size) setSel(new Set()); else handled = false }
    else if (!mod && (k === '+' || k === '=')) zoomAnimated(view.pps * 1.6, (gx0() + gx1()) / 2)
    else if (!mod && (k === '-' || k === '_')) zoomAnimated(view.pps / 1.6, (gx0() + gx1()) / 2)
    else handled = false
    if (handled) { e.preventDefault(); e.stopPropagation() }
  }
  function onKeyUp(e) {
    if (e.key === 'Alt') { altDown = false; e.preventDefault(); updateCursor(hover, e) }
    if (e.key.startsWith('Arrow')) endGestureMerge()
  }
  function onBlur() { altDown = false; root.dataset.kbd = 'false' }

  // ---------------------------------------------------------------- head ----
  function updateHead() {
    if (mode !== 'ok') return
    for (const b of root.querySelectorAll('.rl-tool')) b.setAttribute('aria-checked', String(b.dataset.tool === tool))
    for (const b of root.querySelectorAll('.rl-chip')) {
      const on = b.dataset.v === shared.instrument
      b.setAttribute('aria-checked', String(on))
      b.tabIndex = on ? 0 : -1
    }
    // off-key warning
    let bad = 0
    for (const n of notes) if (offKey(n)) bad++
    if (bad) {
      warnBtn.hidden = false
      warnBtn.innerHTML = `${ICON.warn}<span>${bad === 1 ? '1 note' : `${bad} notes`} off key</span>`
      warnBtn.setAttribute('aria-label', `${bad === 1 ? '1 note is' : `${bad} notes are`} outside ${keyName}. Select ${bad === 1 ? 'it' : 'them'}.`)
      warnBtn.title = `${bad === 1 ? 'This note is' : 'These notes are'} outside ${keyName}, so ${bad === 1 ? 'it' : 'they'} can clash when sounds overlap. Click to select ${bad === 1 ? 'it' : 'them'}, then drag onto a key row.`
    } else warnBtn.hidden = true
    $('.rl-menu-val').textContent = `${Math.round(shared.snap * 1000)} ms`
    hearBtn.setAttribute('aria-checked', String(shared.hear))
    hearBtn.innerHTML = shared.hear ? ICON.hear : ICON.mute
    if (firstEl) firstEl.dataset.gone = notes.length ? 'true' : 'false'
  }

  function buildMenu() {
    const snapItems = SNAPS.map((s) => `<button type="button" role="menuitemradio" class="rl-mi" data-snap="${s}" aria-checked="${s === shared.snap}">${ICON.check}<span>Snap to ${Math.round(s * 1000)} ms</span></button>`).join('')
    const rowItems = keyPcs
      ? `<div class="rl-msep" role="separator"></div><div class="rl-mh">Rows</div>
         <button type="button" role="menuitemradio" class="rl-mi" data-rows="key" aria-checked="${shared.rowsMode === 'key'}">${ICON.check}<span>Only notes in ${escapeHtml(keyName)}</span></button>
         <button type="button" role="menuitemradio" class="rl-mi" data-rows="all" aria-checked="${shared.rowsMode === 'all'}">${ICON.check}<span>Every note (piano)</span></button>`
      : ''
    menuEl.innerHTML = `<div class="rl-mh">Grid</div>${snapItems}${rowItems}<p class="rl-mnote">Hold Alt while dragging to place notes freely.</p>`
  }
  function openMenu() {
    buildMenu()
    menuEl.hidden = false
    menuBtn.setAttribute('aria-expanded', 'true')
    const cur = menuEl.querySelector('[aria-checked="true"]')
    if (cur) cur.focus({ preventScroll: true })
  }
  function closeMenu(refocus = false) {
    if (menuEl.hidden) return
    menuEl.hidden = true
    menuBtn.setAttribute('aria-expanded', 'false')
    if (refocus) menuBtn.focus({ preventScroll: true })
  }

  function onHeadClick(e) {
    const t = e.target.closest('button')
    if (!t || !root.contains(t)) return
    if (t.classList.contains('rl-tool')) { tool = t.dataset.tool; updateHead(); return }
    if (t.classList.contains('rl-chip')) { pickInstrument(t.dataset.v); return }
    if (t === menuBtn) { if (menuEl.hidden) openMenu(); else closeMenu(); return }
    if (t.classList.contains('rl-mi')) {
      if (t.dataset.snap) shared.snap = Number(t.dataset.snap)
      if (t.dataset.rows && t.dataset.rows !== shared.rowsMode) {
        shared.rowsMode = t.dataset.rows
        view.rh = 0
        computeRows()
        fitRowHeight()
        fitRows()
        clampView()
      }
      persist()
      closeMenu(true)
      updateHead()
      invalidate()
      return
    }
    if (t === hearBtn) { shared.hear = !shared.hear; persist(); updateHead(); return }
    if (t.dataset.z) {
      const ax = (gx0() + gx1()) / 2
      if (t.dataset.z === 'in') { takeView(); zoomAnimated(view.pps * 1.6, ax) }
      else if (t.dataset.z === 'out') { takeView(); zoomAnimated(view.pps / 1.6, ax) }
      else { fit(); invalidate() }
    }
  }
  function selectOffKey() {
    const next = new Set()
    notes.forEach((n, i) => { if (offKey(n)) next.add(i) })
    setSel(next)
    const first = [...next].sort((a, b) => notes[a].at - notes[b].at)[0]
    if (first != null) revealNote(first)
    root.focus({ preventScroll: true })
  }
  function pickInstrument(v) {
    shared.instrument = v
    if (isPitched(v)) shared.lastPitched = v
    persist()
    const idxs = isPitched(v) ? selectedSorted().filter((i) => isPitched(notes[i].v) && notes[i].v !== v) : []
    if (idxs.length) {
      editNotes(idxs.length === 1 ? 'Change instrument' : 'Change instruments', (ns) => { for (const i of idxs) if (ns[i]) ns[i].v = v })
      hear(notes[idxs[0]])
    } else {
      hear(sampleNote(v))
      computeRows()
      clampView()
    }
    updateHead()
    updateFoot()
    invalidate()
  }
  function onHeadKey(e) {
    const chip = e.target.closest && e.target.closest('.rl-chip')
    if (chip && (e.key === 'ArrowRight' || e.key === 'ArrowLeft')) {
      e.preventDefault()
      e.stopPropagation()
      const k = ORDER.indexOf(chip.dataset.v)
      const v = ORDER[(k + (e.key === 'ArrowRight' ? 1 : -1) + ORDER.length) % ORDER.length]
      pickInstrument(v)
      const b = root.querySelector(`.rl-chip[data-v="${v}"]`)
      if (b) b.focus()
      return
    }
    if (!menuEl.hidden) {
      const items = [...menuEl.querySelectorAll('.rl-mi')]
      const k = items.indexOf(document.activeElement)
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); closeMenu(true) }
      else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault()
        e.stopPropagation()
        const n = items[(k + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length]
        if (n) n.focus()
      }
    }
  }
  function onDocDown(e) { if (!menuEl.hidden && !e.target.closest('.rl-menu-wrap')) closeMenu() }

  // ---------------------------------------------------------------- foot ----
  function updateFoot() {
    if (mode !== 'ok') return
    let tip = ''
    const instr = isPitched(shared.instrument) ? shared.instrument : shared.lastPitched
    const h = drag ? null : hover
    if (drag && drag.type === 'move') tip = 'Hold Alt to place it off the grid'
    else if (drag && drag.type === 'resize') tip = 'Drag to make it ring longer or shorter'
    else if (drag && drag.type === 'glide') tip = 'Let go on the row it should slide to. Back on its own row removes the glide.'
    else if (drag && drag.type === 'level') tip = 'Up is louder, down is softer'
    else if (h && h.area === 'note') tip = h.part === 'glide' ? 'Drag the dot to change where the glide ends' : h.part === 'end' ? 'Drag to change how long it rings. Alt-drag to another row to make it glide.' : 'Drag to move. Shift-click adds to the selection. Delete removes.'
    else if (h && h.area === 'grid') tip = h.row && h.row.kind === 'tex' ? `Drag to draw ${h.row.label.toLowerCase()}. Alt places it off the grid.` : tool === 'select' ? 'Drag a box around notes to select them' : `Drag to draw a ${fullName(instr).toLowerCase()} note. Ctrl-drag selects. Alt places it off the grid.`
    else if (h && h.area === 'level') tip = 'Drag a dot up or down to set its level. Drag across the lane to paint levels.'
    else if (h && h.area === 'gutter') tip = 'Click a row to hear that note'
    else if (h && h.area === 'texhead') tip = texAll() ? 'Click to fold the texture rows away' : 'Click to show every texture row: paper swishes, taps and water'
    else if (h && h.area === 'ruler') tip = 'Click to set where Paste puts notes'
    else tip = sel.size ? 'Arrows nudge · Shift+arrows nudge further · Ctrl+D duplicates · Delete removes' : 'Wheel scrolls notes · Shift+wheel scrolls time · Ctrl+wheel zooms'
    if (tipEl.textContent !== tip) tipEl.textContent = tip

    let info = ''
    const hn = h && (h.area === 'note' || h.area === 'level') && h.i != null ? notes[h.i] : null
    if (drag && ['move', 'resize', 'glide', 'level', 'draw'].includes(drag.type) && drag.i != null && notes[drag.i]) info = describe(notes[drag.i])
    else if (hn) info = describe(hn)
    else if (sel.size > 1) info = `${sel.size} notes selected`
    else if (sel.size === 1 && notes[[...sel][0]]) info = describe(notes[[...sel][0]])
    else info = `${notes.length} ${notes.length === 1 ? 'note' : 'notes'}${layer && layer.start ? ` · layer starts at ${+Number(layer.start).toFixed(3)} s` : ''}`
    if (infoEl.textContent !== info) infoEl.textContent = info
  }
  function describe(n) {
    const what = isPitched(n.v) ? `${pretty(n.n)}${n.to ? ` gliding to ${pretty(n.to)}` : ''}` : n.n
    const off = offKey(n) ? ' · off key' : ''
    return `${fullName(n.v)} ${what} · at ${+n.at.toFixed(3)} s · rings ${+n.len.toFixed(2)} s · level ${Math.round((n.lv == null ? 1 : n.lv) * 100)}%${off}`
  }

  function onEmptyClick(e) {
    const t = e.target.closest('button')
    if (!t) return
    if (t.dataset.layer) { store.set({ layerId: t.dataset.layer }); return }
    if (t.dataset.act === 'add') {
      if (!kit.sound || !kit.sound.newLayer) return
      let id = null
      const ok = store.edit('Add notes layer', (d) => {
        const l = kit.sound.newLayer('notes')
        id = l.id
        d.layers.push(l)
      })
      if (ok && id) store.set({ layerId: id })
    }
  }

  // ---------------------------------------------------------------- size ----
  function resize() {
    if (destroyed) return
    // the inside of the stage (its border is not drawing room)
    const w = Math.max(0, stage.clientWidth)
    const h = Math.max(0, stage.clientHeight)
    const d = Math.min(3, window.devicePixelRatio || 1)
    if (w === W && h === H && d === dpr) return
    W = w
    H = h
    dpr = d
    canvas.width = Math.max(1, Math.round(W * dpr))
    canvas.height = Math.max(1, Math.round(H * dpr))
    canvas.style.width = `${W}px`
    canvas.style.height = `${H}px`
    if (mode === 'ok') {
      // The first real size after a hidden tab fits the layer. While the view is still that automatic
      // fit, a later size change (the toolbar wrapping, the window) fits again, so every note stays in view.
      if (needsFit || autoView) fit()
      clampView()
    }
    invalidate()
  }

  // -------------------------------------------------------------- wiring ----
  const offStore = store.on('change', (keys) => {
    if (destroyed) return
    if (keys.has('sound') || keys.has('layerId') || keys.has('project')) sync(keys.has('project'))
    if (keys.has('playhead') && playing && mode === 'ok') {
      const ph = playheadLocal()
      const vs = visSec()
      if (ph > view.t0 + vs * 0.94 || ph < view.t0) { view.t0 = Math.max(0, ph - vs * 0.1); clampView() }
      invalidate()
    }
  })
  const offAudio = audio && audio.onState ? audio.onState((s) => {
    const was = playing
    playing = Boolean(s && s.playing && s.label !== 'note')
    if (was !== playing) invalidate()
  }) : null

  const ro = new ResizeObserver(() => resize())
  ro.observe(stage)
  canvas.addEventListener('pointerdown', onDown)
  canvas.addEventListener('pointermove', onMove)
  canvas.addEventListener('pointerup', onUp)
  canvas.addEventListener('pointercancel', onUp)
  canvas.addEventListener('pointerleave', onLeave)
  canvas.addEventListener('wheel', onWheel, { passive: false })
  canvas.addEventListener('contextmenu', (e) => e.preventDefault())
  root.addEventListener('keydown', onKey)
  root.addEventListener('keyup', onKeyUp)
  root.addEventListener('blur', onBlur)
  head.addEventListener('click', onHeadClick)
  head.addEventListener('keydown', onHeadKey)
  emptyEl.addEventListener('click', onEmptyClick)
  warnBtn.addEventListener('click', () => selectOffKey())
  root.addEventListener('focus', () => { root.dataset.kbd = pointerFocusing ? 'false' : 'true' })
  document.addEventListener('pointerdown', onDocDown, true)
  const styleSig = () => `${Object.values(C).join('|')}|${numWeight} ${numFamily}`
  const onScheme = () => { if (destroyed) return; resolveColors(); invalidate() }
  darkMq.addEventListener('change', onScheme)
  // The page's styles can change after mount: the shell links a stylesheet or edits a <style>
  // (say `.rl { --rl-num: … }`), or flips a theme class or color-scheme on <html>, <body> or an
  // ancestor. Read the tokens again then, once per batch, and redraw only if one changed.
  let styleQueued = false
  const onStyles = () => {
    if (styleQueued || destroyed) return
    styleQueued = true
    queueMicrotask(() => {
      styleQueued = false
      if (destroyed) return
      const was = styleSig()
      resolveColors()
      if (styleSig() !== was) invalidate()
    })
  }
  const styleMo = new MutationObserver(onStyles)
  styleMo.observe(document.head, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ['href', 'media', 'disabled', 'rel'] })
  const themeAttrs = { attributes: true, attributeFilter: ['class', 'style', 'data-theme', 'data-scheme'] }
  for (let a = el; a && a.nodeType === 1; a = a.parentElement) styleMo.observe(a, themeAttrs)
  styleMo.observe(document.documentElement, themeAttrs)
  if (document.body) styleMo.observe(document.body, themeAttrs)
  const onSheetLoad = (e) => { if (e.target && e.target.tagName === 'LINK') onStyles() }
  document.addEventListener('load', onSheetLoad, true)
  // A web font that finishes loading changes text widths under the same font string.
  const onFontsLoaded = () => { if (destroyed) return; widths.clear(); digitW.clear(); invalidate() }
  if (document.fonts) {
    if (document.fonts.ready) document.fonts.ready.then(onFontsLoaded)
    document.fonts.addEventListener('loadingdone', onFontsLoaded)
  }

  resolveColors()
  playing = Boolean(audio && audio.playing && audio.label !== 'note')
  sync(true)
  resize()

  return {
    destroy() {
      if (destroyed) return
      destroyed = true
      if (raf) cancelAnimationFrame(raf)
      raf = 0
      if (offStore) offStore()
      if (offAudio) offAudio()
      ro.disconnect()
      document.removeEventListener('pointerdown', onDocDown, true)
      darkMq.removeEventListener('change', onScheme)
      styleMo.disconnect()
      document.removeEventListener('load', onSheetLoad, true)
      if (document.fonts) document.fonts.removeEventListener('loadingdone', onFontsLoaded)
      if (layerId) keepView(layerId)
      root.remove()
    },
    // For tests and the demo recording: geometry and state, read-only.
    test: {
      get view() { return { ...view } },
      get selection() { return [...sel].sort((a, b) => a - b) },
      get rows() { return rows.map((r) => ({ kind: r.kind, key: r.key, name: r.name || r.label, inKey: r.inKey, black: r.black, y: r.y, h: r.h })) },
      get mode() { return mode },
      get insertT() { return insertT },
      get playing() { return playing },
      get tool() { return tool },
      get settings() { return { snap: shared.snap, rowsMode: shared.rowsMode, hear: shared.hear, instrument: shared.instrument } },
      get numFonts() { return { ...numUsed, family: numFamily, weight: numWeight } },
      xOf: (t) => xOf(t),
      tOf: (x) => tOf(x),
      rowY(key) { const r = rowByKey.get(key); return r ? rowTop(r) + r.h / 2 : null },
      rowKeyOf(name) { return isNote(name) ? `p:${midiOf(name)}` : `t:${name}` },
      noteBox(i) { const n = notes[i]; const r = n && rowOfNote(n); return r ? noteRect(n, r, i) : null },
      get texOpen() { return texOpen() },
      texHeadY: () => texTop() + TEX_HEAD / 2,
      levelY: (lv) => yOfLv(lv),
      stemX(i) { const s = stems().find((q) => q.i === i); return s ? s.x : null },
      grid: () => ({ x0: gx0(), x1: gx1(), y0: gy0(), y1: gy1(), ly0: ly0(), ly1: ly1(), W, H }),
      offKeyCount: () => notes.filter(offKey).length,
      hThumb: () => hThumb(),
      vThumb: () => vThumb(),
      setView(v) { takeView(); Object.assign(view, v); clampView(); invalidate() },
      get autoView() { return autoView },
      redraw() { draw(performance.now()) },
    },
  }
}

const isNote = (s) => typeof s === 'string' && NOTE_RE.test(s)

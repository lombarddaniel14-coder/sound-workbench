// Shared controls for every editor module (CONTRACT-2.md, "UI"). Owner: agent fx-ui.
//
// Custom-styled, keyboard-friendly controls in the Outposts look. No raw browser
// controls, no dependencies. The styles live in ./panels.css, which this module
// links by itself the first time a control is made (so a module that only imports
// controls.js still looks right).
//
//   import { slider, toggle, segmented, dropdown, menu, popover, numberField,
//            button, paramControl, toast, tooltip, icon, renderClock, guessEditMs, focusQuietly } from './controls.js'
//
// Tooltips: tooltip(el, text) gives an element the branded tooltip. A plain title= anywhere on
// the page is turned into one the first time the pointer or focus reaches it, so the browser's
// own tooltip never shows. A tooltip never opens under a pointer that has not moved (the page
// scrolled under it), nor for focus that code moved (a menu handing focus back to its key).
//
//   const s = slider({ label: 'Room size', min: 0, max: 1, step: 0.01, value: 0.5, default: 0.5,
//                      unit: '%', onInput: (v) => ..., onCommit: (v) => ... })
//   parent.append(s.el); s.set(0.7) /* no callbacks */; s.value; s.setDisabled(true); s.destroy()
//
// Every control returns { el, value (getter), set(v), setDisabled(bool), focus(), destroy(), busy }
// where `busy` is true while the person is dragging or typing in it (set() is ignored then,
// so a re-render can never yank a slider out of someone's hand).
//
// Slider: drag (Shift = fine), click the track to jump, keyboard (arrows, Shift+arrows,
// PageUp/PageDown, Home/End), mouse wheel over the track, double-click to the default,
// click the value to type one ("1.2k", "350 ms", "Eb5", "60%"). onInput fires on every
// change, onCommit once when the gesture ends (pointer up, key up, wheel idle, typed value),
// which is when a caller should call store.endMerge().
// A slider given defer() asks it at each change: while it says yes (the sound takes long to
// render), the slider moves and its readout follows, but onInput waits for the end of the
// gesture (pointer up; keys 300 ms after the last one), then fires once, then onCommit.
// renderClock(store).deferFor(...) is the usual defer: it times the render that follows each
// edit, and guessEditMs guesses before the first one.
// Typing is only offered when the readout can be read back as the same value: a slider
// whose custom format(v) has no matching parse (kit/gen's '1.2 kHz' over a 0-1 amount) shows
// a plain readout instead, so typed text can never mean something other than what it shows.

const NS = 'http://www.w3.org/2000/svg'

// ------------------------------------------------------------------ styles ----
let stylesAdded = false
/** Link ./panels.css once, unless the page already has it. */
export function ensureStyles() {
  if (stylesAdded || typeof document === 'undefined') return
  stylesAdded = true
  installTips()
  const have = [...document.querySelectorAll('link[rel="stylesheet"]')].some((l) => /\/editor\/panels\.css(\?|$)/.test(l.href))
  if (have) return
  const link = document.createElement('link')
  link.rel = 'stylesheet'
  link.href = new URL('./panels.css', import.meta.url).href
  link.dataset.swPanels = ''
  document.head.append(link)
}

// ------------------------------------------------------------------- icons ----
// 20x20, drawn with a 2.1px round stroke so they read at 16-22px. currentColor.
const S = 'fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"'
const F = 'fill="currentColor"'
const SPK = `<path d="M2.8 7.6h2.9l3.9-3.3v11.4l-3.9-3.3H2.8z" ${F} stroke="currentColor" stroke-width="1.5" stroke-linejoin="round"/>`
const ICONS = {
  play: `<path d="M6 3.8v12.4l10-6.2z" ${F} stroke="currentColor" stroke-width="1.4" stroke-linejoin="round"/>`,
  stop: `<rect x="4.6" y="4.6" width="10.8" height="10.8" rx="2.2" ${F}/>`,
  loop: `<path d="M4 9.2V8a3 3 0 0 1 3-3h8.4M12.6 2.4L15.4 5l-2.8 2.6M16 10.8V12a3 3 0 0 1-3 3H4.6M7.4 17.6L4.6 15l2.8-2.6" ${S}/>`,
  cut: `<circle cx="5.6" cy="14.6" r="2.6" ${S}/><circle cx="14.4" cy="14.6" r="2.6" ${S}/><path d="M7.4 12.7L15 3.2M12.6 12.7L5 3.2" ${S}/>`,
  keep: `<path d="M5.8 2.6v11.6h11.6M2.6 5.8h11.6v11.6" ${S}/>`,
  mute: `${SPK}<path d="M12.6 7.6l4.8 4.8M17.4 7.6l-4.8 4.8" ${S}/>`,
  fadein: `<path d="M2.6 16.4L11.4 4.6h6" ${S}/><path d="M2.6 16.4h14.8" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" opacity=".45"/>`,
  fadeout: `<path d="M2.6 4.6h6l8.8 11.8" ${S}/><path d="M2.6 16.4h14.8" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" opacity=".45"/>`,
  reverse: `<path d="M3.4 6.6h12.2M12.4 3.4l3.2 3.2-3.2 3.2M16.6 13.4H4.4M7.6 10.2l-3.2 3.2 3.2 3.2" ${S}/>`,
  louder: `${SPK}<path d="M12.6 10h5M15.1 7.5v5" ${S}/>`,
  quieter: `${SPK}<path d="M12.6 10h5" ${S}/>`,
  plus: `<path d="M10 4.2v11.6M4.2 10h11.6" ${S} stroke-width="2.6"/>`,
  minus: `<path d="M4.2 10h11.6" ${S} stroke-width="2.6"/>`,
  trash: `<path d="M3.6 5.4h12.8M8 5.2V3.6h4v1.6M5.2 5.6l.9 10.6a1.6 1.6 0 0 0 1.6 1.4h4.6a1.6 1.6 0 0 0 1.6-1.4l.9-10.6M8.4 8.6v5.8M11.6 8.6v5.8" ${S}/>`,
  undo: `<path d="M6.6 4.2L3.2 7.6 6.6 11" ${S}/><path d="M3.6 7.6h8a4.6 4.6 0 0 1 0 9.2H8.2" ${S}/>`,
  redo: `<path d="M13.4 4.2l3.4 3.4-3.4 3.4" ${S}/><path d="M16.4 7.6h-8a4.6 4.6 0 0 0 0 9.2h3.4" ${S}/>`,
  upload: `<path d="M10 13.2V3.4M6 7.2l4-3.8 4 3.8" ${S}/><path d="M3.4 12.6v2.6a2 2 0 0 0 2 2h9.2a2 2 0 0 0 2-2v-2.6" ${S}/>`,
  download: `<path d="M10 3.4v9.8M6 9.4l4 3.8 4-3.8" ${S}/><path d="M3.4 12.6v2.6a2 2 0 0 0 2 2h9.2a2 2 0 0 0 2-2v-2.6" ${S}/>`,
  wand: `<path d="M3.2 16.8l9.4-9.4M11.2 5.6l3.2 3.2" ${S}/><path d="M14.8 1.8l.7 1.8 1.8.7-1.8.7-.7 1.8-.7-1.8-1.8-.7 1.8-.7zM5.6 2.6l.5 1.2 1.2.5-1.2.5-.5 1.2-.5-1.2-1.2-.5 1.2-.5zM16.6 11.4l.5 1.2 1.2.5-1.2.5-.5 1.2-.5-1.2-1.2-.5 1.2-.5z" ${F}/>`,
  dice: `<rect x="2.8" y="2.8" width="14.4" height="14.4" rx="3.4" ${S}/><circle cx="6.9" cy="6.9" r="1.35" ${F}/><circle cx="13.1" cy="6.9" r="1.35" ${F}/><circle cx="10" cy="10" r="1.35" ${F}/><circle cx="6.9" cy="13.1" r="1.35" ${F}/><circle cx="13.1" cy="13.1" r="1.35" ${F}/>`,
  sparkle: `<path d="M8.4 2.4l1.7 4.6 4.6 1.7-4.6 1.7-1.7 4.6-1.7-4.6-4.6-1.7 4.6-1.7z" ${F} stroke="currentColor" stroke-width="1.1" stroke-linejoin="round"/><path d="M15.2 11.8l.8 2 2 .8-2 .8-.8 2-.8-2-2-.8 2-.8z" ${F}/>`,
  note: `<path d="M7.6 15.2V4.4l9-1.8v10.4" ${S}/><ellipse cx="5.4" cy="15.4" rx="2.4" ry="1.9" ${F}/><ellipse cx="14.4" cy="13.2" rx="2.4" ry="1.9" ${F}/>`,
  wave: `<path d="M1.8 10h2l1.4-4.6 2.2 9.4 2.4-12 2.4 12 2.2-9.4L15.8 10h2.4" ${S}/>`,
  layers: `<path d="M10 2.8l7.4 3.8L10 10.4 2.6 6.6z" ${S}/><path d="M2.6 10.2L10 14l7.4-3.8M2.6 13.6L10 17.4l7.4-3.8" ${S}/>`,
  folder: `<path d="M2.6 5.6a1.6 1.6 0 0 1 1.6-1.6h3.6l1.8 2h6.2a1.6 1.6 0 0 1 1.6 1.6v7.6a1.6 1.6 0 0 1-1.6 1.6H4.2a1.6 1.6 0 0 1-1.6-1.6z" ${S}/>`,
  // extras used by the panels
  grip: `<circle cx="7.4" cy="4.8" r="1.45" ${F}/><circle cx="12.6" cy="4.8" r="1.45" ${F}/><circle cx="7.4" cy="10" r="1.45" ${F}/><circle cx="12.6" cy="10" r="1.45" ${F}/><circle cx="7.4" cy="15.2" r="1.45" ${F}/><circle cx="12.6" cy="15.2" r="1.45" ${F}/>`,
  chevron: `<path d="M5.4 7.6L10 12.2l4.6-4.6" ${S} stroke-width="2.4"/>`,
  up: `<path d="M10 15.6V4.6M5.6 9L10 4.6 14.4 9" ${S}/>`,
  down: `<path d="M10 4.4v11M5.6 11L10 15.4 14.4 11" ${S}/>`,
  close: `<path d="M5.2 5.2l9.6 9.6M14.8 5.2l-9.6 9.6" ${S} stroke-width="2.4"/>`,
  check: `<path d="M4.2 10.4l3.6 3.6 8-8" ${S} stroke-width="2.6"/>`,
  power: `<path d="M10 2.8v6.6" ${S} stroke-width="2.4"/><path d="M6 5.4a6.2 6.2 0 1 0 8 0" ${S}/>`,
  region: `<path d="M5.4 3.4H3.2v13.2h2.2M14.6 3.4h2.2v13.2h-2.2" ${S}/><rect x="7.2" y="7.2" width="5.6" height="5.6" rx="1.2" ${F} opacity=".85"/>`,
  ab: `<path d="M2.6 15.4L5.8 4.6h1.2l3.2 10.8M3.8 11.6h5.2" ${S}/><path d="M12.4 4.6h3a2.6 2.6 0 0 1 0 5.2h-3zm0 5.2h3.4a2.8 2.8 0 0 1 0 5.6h-3.4z" ${S}/>`,
  sliders: `<path d="M3 5.4h8.2M15.4 5.4H17M3 14.6h2.4M9.6 14.6H17" ${S}/><circle cx="13.2" cy="5.4" r="2.1" ${S}/><circle cx="7.6" cy="14.6" r="2.1" ${S}/>`,
  search: `<circle cx="8.6" cy="8.6" r="5.2" ${S}/><path d="M12.6 12.6l4.4 4.4" ${S} stroke-width="2.4"/>`,
  info: `<circle cx="10" cy="10" r="7.6" ${S}/><path d="M10 9v5" ${S} stroke-width="2.4"/><circle cx="10" cy="6.2" r="1.3" ${F}/>`,
  warn: `<path d="M10 3.6L18 16.6H2z" ${S}/><path d="M10 8.4v3.8" ${S} stroke-width="2.3"/><circle cx="10" cy="14.4" r="1.15" ${F}/>`,
  key: `<path d="M4.6 2.8v14.4M9.2 2.8v14.4M13.8 2.8v14.4" ${S} stroke-width="1.6" opacity=".55"/><rect x="2.6" y="2.8" width="14.8" height="14.4" rx="2.6" ${S}/><path d="M6.9 2.8v8.4M11.5 2.8v8.4" stroke="currentColor" stroke-width="3.2" stroke-linecap="round"/>`,
  reset: `<path d="M4.2 10a5.8 5.8 0 1 0 1.9-4.3" ${S}/><path d="M3.4 3.4v3.8h3.8" ${S}/>`,
}

/** Names icon() knows. */
export const ICON_NAMES = Object.freeze(Object.keys(ICONS))

/** An inline SVG string for a small icon ('play', 'trash', 'dice'...). Unknown names give an empty box. */
export function icon(name, { size, cls = '', label } = {}) {
  const body = ICONS[name] || ICONS[String(name || '').toLowerCase()] || ''
  const dim = size ? ` width="${size}" height="${size}"` : ''
  const a11y = label ? ` role="img" aria-label="${esc(label)}"` : ' aria-hidden="true" focusable="false"'
  return `<svg class="swc-ic${cls ? ` ${cls}` : ''}" viewBox="0 0 20 20"${dim}${a11y}>${body}</svg>`
}

// ----------------------------------------------------------------- helpers ----
const clamp = (v, a, b) => Math.min(b, Math.max(a, v))
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c])
let uid = 0
const nextId = (p) => `${p}-${++uid}`
const reduced = () => typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches

function h(tag, cls, attrs = {}, html) {
  const e = document.createElement(tag)
  if (cls) e.className = cls
  for (const [k, v] of Object.entries(attrs)) {
    if (v == null || v === false) continue
    e.setAttribute(k, v === true ? '' : v)
  }
  if (html != null) e.innerHTML = html
  return e
}

function decimalsOf(step) {
  if (!(step > 0)) return 3
  const s = String(step)
  if (s.includes('e-')) return Number(s.split('e-')[1])
  const i = s.indexOf('.')
  return i < 0 ? 0 : s.length - i - 1
}

const FLATS = ['C', 'Db', 'D', 'Eb', 'E', 'F', 'Gb', 'G', 'Ab', 'A', 'Bb', 'B']
const PC = { c: 0, d: 2, e: 4, f: 5, g: 7, a: 9, b: 11 }

/** A MIDI note number as a name with flats: 63 -> 'Eb4'. */
export function noteName(m) {
  const n = Math.round(Number(m) || 0)
  return FLATS[((n % 12) + 12) % 12] + (Math.floor(n / 12) - 1)
}

// 'Eb5' -> 75, 'A4 +20c' / 'a4+20c' -> 69.2 (cents, as kit/gen's noteLabel writes them)
function noteNumber(text) {
  const m = /^([a-g])([b#♭♯]?)(-?\d{1,2})\s*(?:([+-]\d{1,3}(?:\.\d+)?)c)?$/i.exec(String(text).trim())
  if (!m) return null
  const shift = m[2] === 'b' || m[2] === '♭' ? -1 : m[2] ? 1 : 0
  const cents = m[4] ? Number(m[4]) / 100 : 0
  return Number(((Number(m[3]) + 1) * 12 + PC[m[1].toLowerCase()] + shift + cents).toFixed(4))
}

const fixed = (v, dp) => {
  const r = Number(v.toFixed(dp))
  return (Object.is(r, -0) ? 0 : r).toFixed(dp)
}
const signOf = (v) => (v > 0 ? '+' : v < 0 ? '-' : '')

/**
 * A value the way a person reads it, from a param schema ({ unit, step, kind, options }).
 * '%' -> 0..1 shown as 0-100%, 'Hz' -> 1.2 kHz, 's' -> 350 ms, 'note' -> Eb5, 'dB' -> +3 dB.
 */
export function formatValue(spec = {}, v) {
  if (spec.kind === 'bool') return v ? 'On' : 'Off'
  if (spec.kind === 'choice') return ((spec.options || []).find(([o]) => o === v) || [v, String(v)])[1]
  const n = Number(v)
  if (!Number.isFinite(n)) return String(v)
  const dp = Math.min(3, decimalsOf(spec.step))
  const bip = spec.min < 0
  switch (spec.unit) {
    case '%': return `${bip && n > 0 ? '+' : ''}${Math.round(n * 100)}%`
    case 'dB': return n === 0 ? '0 dB' : `${signOf(n)}${fixed(Math.abs(n), Math.min(dp, 1))} dB`
    case 'Hz': return n >= 1000 ? `${fixed(n / 1000, n >= 10000 ? 1 : 2)} kHz` : `${Math.round(n)} Hz`
    case 'ms': return `${n < 10 && dp ? fixed(n, 1) : Math.round(n)} ms`
    case 's': return n < 1 ? `${Math.round(n * 1000)} ms` : `${fixed(n, 2)} s`
    case '×': return `${fixed(n, 2)}×`
    case 'note': return spec.min === 0 && n === 0 ? 'Off' : noteName(n)
    case 'st': return n === 0 ? '0 st' : `${signOf(n)}${fixed(Math.abs(n), dp)} st`
    case undefined: case null: case '': return `${bip && n > 0 ? '+' : ''}${fixed(n, dp)}`
    default: return `${bip && n > 0 ? '+' : ''}${fixed(n, dp)} ${spec.unit}`
  }
}

/** Typed text back to a value for that schema, or null when it is not a number. */
export function parseValue(spec = {}, text) {
  let t = String(text ?? '').trim().toLowerCase().replace(/[−–]/g, '-').replace(/,/g, '.').replace(/\s+/g, '')
  if (!t) return null
  if (spec.unit === 'note') {
    if (t === 'off' && Number(spec.min) === 0) return 0   // formatValue shows 0 as 'Off' there
    const m = noteNumber(t)
    if (m != null) return m
  }
  let mult = 1
  if (spec.unit === '%') { t = t.replace(/%$/, ''); mult = 0.01 }
  else if (spec.unit === 's') { if (/ms$/.test(t)) { t = t.replace(/ms$/, ''); mult = 0.001 } else t = t.replace(/s$/, '') }
  else if (spec.unit === 'ms') { if (/ms$/.test(t)) t = t.replace(/ms$/, ''); else if (/s$/.test(t)) { t = t.replace(/s$/, ''); mult = 1000 } }
  else if (spec.unit === 'Hz') { t = t.replace(/hz$/, ''); if (/k$/.test(t)) { t = t.replace(/k$/, ''); mult = 1000 } }
  else if (spec.unit) t = t.replace(new RegExp(`${spec.unit.toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`), '')
  t = t.replace(/x$/, '').replace(/st$/, '').replace(/db$/, '')
  const n = Number(t)
  return Number.isFinite(n) ? n * mult : null
}

/** Whether a numeric schema reads best on a log slider: frequencies, ratios, and ranges over 50x. */
export function autoLog(spec = {}) {
  if (spec.kind || !(spec.min > 0) || !(spec.max > spec.min)) return false
  return spec.unit === 'Hz' || spec.unit === '×' || spec.max / spec.min >= 50
}

// Scrolling a panel with the wheel should not grab every slider it passes over.
let lastScroll = -1e9
if (typeof document !== 'undefined') {
  document.addEventListener('scroll', () => { lastScroll = performance.now() }, { capture: true, passive: true })
}

// ----------------------------------------------------------------- button ----
/**
 * A clay key. kind: '' | 'gold' | 'green' | 'blue' | 'danger' | 'ghost'; size: 'md' | 'sm'.
 * Returns the <button>.
 */
export function button({ label = '', icon: ic, kind = '', size = 'md', title, onClick, pressed, cls = '', iconOnly = false, type = 'button' } = {}) {
  ensureStyles()
  const b = h('button', `swc-key${kind ? ` swc-${kind}` : ''}${size === 'sm' ? ' swc-sm' : ''}${iconOnly ? ' swc-iconly' : ''}${cls ? ` ${cls}` : ''}`, { type })
  b.innerHTML = `${ic ? icon(ic) : ''}${label && !iconOnly ? `<span>${esc(label)}</span>` : ''}`
  if (iconOnly && label) b.setAttribute('aria-label', label)
  if (pressed != null) b.setAttribute('aria-pressed', String(Boolean(pressed)))
  if (title) tooltip(b, title)
  if (onClick) b.addEventListener('click', onClick)
  return b
}

// ----------------------------------------------------------------- slider ----
/**
 * A slider with a label and a value you can type.
 * opts: { label, min, max, step, value, default, unit, log, format(v), parse(text), what,
 *         quantize(v) (e.g. snap to a key), onInput(v), onCommit(v), disabled, cls, compact, origin,
 *         typing, defer() }
 * defer: asked at each change; true = hold onInput until the gesture ends (see the top of this file).
 * typing: whether clicking the value lets you type one. Default: yes, unless a custom format
 * is given without a parse and its text does not read back as the same value (then the value
 * is a plain readout; drag, keys, wheel and double-click still work).
 */
export function slider(opts = {}) {
  ensureStyles()
  const min = Number(opts.min ?? 0)
  const max = Number(opts.max ?? 1)
  const step = Number(opts.step) > 0 ? Number(opts.step) : 0
  const dp = decimalsOf(step || 0.001)
  const spec = { unit: opts.unit, step, min, max }
  const log = Boolean(opts.log) && min > 0 && max > min
  const def = opts.default != null && Number.isFinite(Number(opts.default)) ? Number(opts.default) : null
  const fmt = typeof opts.format === 'function' ? opts.format : (v) => formatValue(spec, v)
  const parse = typeof opts.parse === 'function' ? opts.parse : (t) => parseValue(spec, t)
  let { onInput, onCommit, quantize } = opts
  let defer = typeof opts.defer === 'function' ? opts.defer : null
  let disabled = Boolean(opts.disabled)

  const snap = (v) => {
    let x = clamp(Number(v), min, max)
    if (!Number.isFinite(x)) x = def ?? min
    if (step) x = Number((min + Math.round((x - min) / step) * step).toFixed(dp))
    return clamp(x, min, max)
  }
  const toPos = (v) => (max === min ? 0 : log ? Math.log(v / min) / Math.log(max / min) : (v - min) / (max - min))
  const fromPos = (p) => { p = clamp(p, 0, 1); return log ? min * Math.pow(max / min, p) : min + p * (max - min) }
  const q = (v) => { let x = snap(v); if (typeof quantize === 'function') { const y = Number(quantize(x)); if (Number.isFinite(y)) x = snap(y) } return x }
  // where the fill starts: 0 for -x..+x, 1 for ratios, else the bottom
  const origin = opts.origin != null ? Number(opts.origin) : min < 0 && max > 0 ? 0 : (opts.unit === '×' && min < 1 && max > 1 ? 1 : min)

  // Typed text must mean what the readout shows. A custom format with no matching parse
  // (e.g. '1.2 kHz' drawn over a 0-1 amount) is checked across the range: every readout must
  // parse back to a value that reads the same, or the readout is not typeable.
  const readsBack = () => {
    const probe = new Set([min, max])
    if (def != null) probe.add(snap(def))
    for (let i = 1; i < 40; i++) probe.add(snap(fromPos(i / 40)))
    try {
      for (const v of probe) {
        const text = fmt(v)
        const n = parse(text)
        if (n == null || !Number.isFinite(Number(n)) || fmt(snap(n)) !== text) return false
      }
      return true
    } catch { return false }
  }
  const typing = opts.typing != null
    ? Boolean(opts.typing)
    : !(typeof opts.format === 'function' && typeof opts.parse !== 'function') || readsBack()

  let value = snap(opts.value ?? def ?? min)
  const id = nextId('swc-s')
  const root = h('div', `swc-slider${opts.compact ? ' swc-compact' : ''}${opts.cls ? ` ${opts.cls}` : ''}${typing ? '' : ' swc-s-notype'}`)
  const top = h('div', 'swc-s-top')
  const lab = h('span', 'swc-s-label', { id: `${id}-l` })
  lab.textContent = opts.label || ''
  // a plain readout when typing is off; the track's aria-valuetext already says it to a screen reader
  const val = typing
    ? h('button', 'swc-s-val', { type: 'button', 'aria-label': `${opts.label || 'Value'}: type a value` })
    : h('span', 'swc-s-val swc-s-static', { 'aria-hidden': 'true' })
  top.append(lab, val)
  const track = h('div', 'swc-s-track', {
    role: 'slider', tabindex: '0', 'aria-labelledby': `${id}-l`,
    'aria-valuemin': String(min), 'aria-valuemax': String(max),
  })
  const rail = h('div', 'swc-s-rail')
  const fill = h('div', 'swc-s-fill')
  const thumb = h('div', 'swc-s-thumb')
  rail.append(fill)
  if (def != null && (def !== min || origin !== min)) {
    const mark = h('div', 'swc-s-def')
    mark.style.left = `${toPos(snap(def)) * 100}%`
    rail.append(mark)
  }
  rail.append(thumb)
  track.append(rail)
  root.append(top, track)
  if (opts.what || def != null) {
    const lines = [opts.label || 'Value']
    if (opts.what) lines.push(opts.what)
    if (def != null) lines.push(`Double-click the slider to reset it to ${fmt(snap(def))}.`)
    tooltip(lab, lines.join('\n'))
  }

  let drag = null
  let editing = null
  let pending = false   // changed since the last commit
  let held = false      // changed while defer() said wait: onInput has not seen it yet
  let wheelTimer = 0
  let keyTimer = 0
  let animTimer = 0

  function paint(animate = false) {
    const p = clamp(toPos(value), 0, 1)
    const o = clamp(toPos(clamp(origin, min, max)), 0, 1)
    if (animate && !reduced()) {
      root.classList.add('swc-anim')
      clearTimeout(animTimer)
      animTimer = setTimeout(() => root.classList.remove('swc-anim'), 280)
    }
    thumb.style.left = `${p * 100}%`
    fill.style.left = `${Math.min(p, o) * 100}%`
    fill.style.width = `${Math.abs(p - o) * 100}%`
    const text = fmt(value)
    if (!editing) val.textContent = text
    track.setAttribute('aria-valuenow', String(value))
    track.setAttribute('aria-valuetext', text)
    root.classList.toggle('swc-at-default', def != null && Math.abs(value - snap(def)) < 1e-9)
  }

  function change(v) {
    const nv = q(v)
    if (nv === value) return false
    value = nv
    paint()
    pending = true
    // a slow sound: move and read out now, hand the value over once the gesture ends
    if (held || (defer && defer())) { held = true; return true }
    if (onInput) onInput(value)
    return true
  }
  function commit() {
    clearTimeout(keyTimer)
    if (!pending) return
    pending = false
    if (held) { held = false; if (onInput) onInput(value) }
    if (onCommit) onCommit(value)
  }

  const posAt = (x) => { const r = rail.getBoundingClientRect(); return r.width ? (x - r.left) / r.width : 0 }

  track.addEventListener('pointerdown', (e) => {
    if (disabled || e.button !== 0 || editing) return
    e.preventDefault()
    track.focus({ preventScroll: true })
    try { track.setPointerCapture(e.pointerId) } catch { /* fine */ }
    const onThumb = Boolean(e.target.closest('.swc-s-thumb'))
    drag = { id: e.pointerId, x: e.clientX, pos: toPos(value), off: 0, fine: false }
    if (onThumb) drag.off = posAt(e.clientX) - drag.pos
    else { drag.pos = clamp(posAt(e.clientX), 0, 1); change(fromPos(drag.pos)) }
    root.classList.add('swc-drag')
  })
  track.addEventListener('pointermove', (e) => {
    if (!drag || e.pointerId !== drag.id) return
    const w = rail.getBoundingClientRect().width || 1
    if (e.shiftKey) {
      drag.pos = clamp(drag.pos + ((e.clientX - drag.x) / w) * 0.2, 0, 1)
      drag.fine = true
    } else {
      if (drag.fine) { drag.off = posAt(e.clientX) - drag.pos; drag.fine = false }
      drag.pos = clamp(posAt(e.clientX) - drag.off, 0, 1)
    }
    drag.x = e.clientX
    change(fromPos(drag.pos))
  })
  const endDrag = (e) => {
    if (!drag || (e && e.pointerId !== drag.id)) return
    drag = null
    root.classList.remove('swc-drag')
    commit()
  }
  track.addEventListener('pointerup', endDrag)
  track.addEventListener('pointercancel', endDrag)
  track.addEventListener('lostpointercapture', endDrag)
  track.addEventListener('dblclick', (e) => {
    if (disabled || def == null) return
    e.preventDefault()
    change(def)
    commit()
    paint(true)
  })

  function nudge(dir, big) {
    if (log) {
      let n = q(fromPos(toPos(value) + dir * (big ? 0.1 : 0.02)))
      if (n === value) n = q(value + dir * (step || (max - min) / 100))
      return n
    }
    const span = max - min
    let inc = step && span / step <= 100 ? step : span / 100
    if (step) inc = Math.max(step, Math.round(inc / step) * step)
    let n = q(value + dir * inc * (big ? 10 : 1))
    // a quantized slider (a key) may need a bigger hop to reach the next allowed value
    for (let k = 2; n === value && k <= 24; k++) n = q(value + dir * inc * k)
    return n
  }

  track.addEventListener('keydown', (e) => {
    if (disabled) return
    clearTimeout(keyTimer)
    let n = null
    switch (e.key) {
      case 'ArrowRight': case 'ArrowUp': n = nudge(1, e.shiftKey); break
      case 'ArrowLeft': case 'ArrowDown': n = nudge(-1, e.shiftKey); break
      case 'PageUp': n = nudge(1, true); break
      case 'PageDown': n = nudge(-1, true); break
      case 'Home': n = q(min); break
      case 'End': n = q(max); break
      case 'Enter': if (!typing) return; startEdit(); e.preventDefault(); e.stopPropagation(); return
      default: return
    }
    e.preventDefault()
    e.stopPropagation()
    change(n)
  })
  // keys commit on release; held ones (a slow sound) wait until the keys go quiet for 300 ms
  track.addEventListener('keyup', () => {
    if (!held) { commit(); return }
    clearTimeout(keyTimer)
    keyTimer = setTimeout(commit, 300)
  })
  track.addEventListener('blur', () => commit())

  track.addEventListener('wheel', (e) => {
    if (disabled) return
    if (Math.abs(e.deltaX) > Math.abs(e.deltaY) || !e.deltaY) return
    if (performance.now() - lastScroll < 350 && document.activeElement !== track) return
    e.preventDefault()
    change(nudge(e.deltaY < 0 ? 1 : -1, e.shiftKey))
    clearTimeout(wheelTimer)
    wheelTimer = setTimeout(commit, 380)
  }, { passive: false })

  // ---- typing a value
  function startEdit() {
    if (disabled || editing || !typing) return
    const inp = h('input', 'swc-s-input', { type: 'text', inputmode: 'decimal', spellcheck: 'false', 'aria-label': `${opts.label || 'Value'}` })
    inp.value = fmt(value)
    editing = inp
    val.replaceWith(inp)
    inp.focus()
    inp.select()
    let done = false
    const finish = (ok) => {
      if (done) return
      done = true
      const text = inp.value
      editing = null
      inp.replaceWith(val)
      paint()
      if (ok) {
        const n = parse(text)
        if (n == null) root.classList.add('swc-shake')
        else { change(n); commit() }
        setTimeout(() => root.classList.remove('swc-shake'), 320)
      }
    }
    inp.addEventListener('keydown', (e) => {
      e.stopPropagation()
      if (e.key === 'Enter') { e.preventDefault(); finish(true); track.focus({ preventScroll: true }) }
      else if (e.key === 'Escape') { e.preventDefault(); finish(false); track.focus({ preventScroll: true }) }
    })
    inp.addEventListener('blur', () => finish(true))
  }
  if (typing) val.addEventListener('click', startEdit)

  function setDisabled(b) {
    disabled = Boolean(b)
    root.classList.toggle('swc-disabled', disabled)
    track.setAttribute('aria-disabled', String(disabled))
    track.tabIndex = disabled ? -1 : 0
    if (typing) val.disabled = disabled
  }
  setDisabled(disabled)
  paint()

  return {
    el: root,
    get value() { return value },
    // held counts as busy: a re-render must not pull back a value that is about to be committed
    get busy() { return Boolean(drag || editing || held) },
    get typing() { return typing },
    set(v, { animate = true } = {}) {
      if (drag || editing || held) return
      const nv = snap(v)
      if (nv === value) return
      value = nv
      paint(animate)
    },
    setDisabled,
    setQuantize(fn) { quantize = fn },
    setHandlers(h2 = {}) {
      if ('onInput' in h2) onInput = h2.onInput
      if ('onCommit' in h2) onCommit = h2.onCommit
      if ('defer' in h2) defer = typeof h2.defer === 'function' ? h2.defer : null
    },
    focus() { track.focus() },
    destroy() { clearTimeout(wheelTimer); clearTimeout(keyTimer); clearTimeout(animTimer); root.remove() },
  }
}

// ------------------------------------------------------------ render clock ---
/**
 * Times what an edit costs, render included, so a slider over a slow sound (a minute of audio
 * through a pitch shift) waits for the release instead of rendering on every move.
 *   const clock = renderClock(store)
 *   const ok = clock.edit(() => store.edit(...), 'op-o_3')  // runs it, renders it now (cached
 *                                                           // for the frame), times both
 *   paramControl(key, spec, v, { defer: clock.deferFor('op-o_3', () => guessEditMs(store, 'master', 'o_3')) })
 * The edit and its render are timed together because a module listening to the store may
 * render inside store.edit itself. deferFor(key, guess) says "wait" while the last timed edit
 * under that key took over `limit` ms; before the key has been timed, the guess decides.
 */
export function renderClock(store, limit = 150) {
  let ms = 0
  const seen = new Map()
  return {
    edit(fn, key) {
      const t0 = performance.now()
      const ok = fn()
      if (ok) {
        try { if (store && typeof store.render === 'function') store.render() } catch { /* the store reports its own errors */ }
        ms = performance.now() - t0
        // one fast edit (a Reset to a setting that does nothing) halves what a slow key
        // remembers rather than wiping it
        if (key != null) seen.set(key, Math.max(ms, (seen.get(key) || 0) / 2))
      }
      return ok
    },
    deferFor(key, guess) {
      return () => {
        const known = seen.get(key)
        if (known != null) return known > limit
        if (typeof guess !== 'function') return ms > limit
        try { return guess() > limit } catch { return false }
      }
    },
    slow: () => ms > limit,
    reset() { ms = 0; seen.clear() },
    get ms() { return ms },
  }
}

// What one change to a step costs to render again, in ms per second of audio it works on
// (Chromium on this ThinkPad, a 60 s upload: Pitch 1.0-1.4 s a change, Chorus 0.3 s, Reverb
// 0.2 s, Speed 0.16 s, Distortion 0.11 s, every other step under 0.1 s). Only a first guess,
// for a slider whose own edits have not been timed yet.
const STEP_COST = { pitch: 24, stretch: 24, chorus: 6, reverb: 4, speed: 3, distort: 2, compress: 2, tremolo: 2, eq3: 1 }
const BASE_COST = 0.6

/**
 * About how many ms a change will take to render: to step `opId` of chain `chainId` ('master' or
 * a layer id), or to the layer `chainId` itself (opId null: a generator setting). Counts that
 * step and every step after it, the master chain after a layer's, and the mix drawn again.
 */
export function guessEditMs(store, chainId = 'master', opId = null) {
  const s = store && store.get().sound
  if (!s) return 0
  let r = null
  try { r = store.render() } catch { r = null }
  if (!r) return 0
  const SR = 44100
  const mixSec = r.mix ? r.mix.length / SR : Number(r.duration) || 0
  const per = (o) => (o && o.on !== false ? STEP_COST[o.type] ?? BASE_COST : 0)
  const from = (chain) => { const i = opId ? chain.findIndex((o) => o.id === opId) : 0; return chain.slice(Math.max(0, i)) }
  const master = Array.isArray(s.fx) ? s.fx : []
  let cost = mixSec * BASE_COST
  if (chainId === 'master') {
    for (const o of from(master)) cost += per(o) * mixSec
    return cost
  }
  const l = (s.layers || []).find((x) => x.id === chainId)
  const lsec = l && r.layers && r.layers[l.id] ? r.layers[l.id].length / SR : mixSec
  for (const o of from(l && Array.isArray(l.fx) ? l.fx : [])) cost += per(o) * lsec
  for (const o of master) cost += per(o) * mixSec
  return cost
}

// ----------------------------------------------------------------- toggle ----
/** An on/off switch. opts: { label, value, onChange(bool), title, size: 'md'|'sm', hideLabel } */
export function toggle(opts = {}) {
  ensureStyles()
  let value = Boolean(opts.value)
  let disabled = Boolean(opts.disabled)
  const b = h('button', `swc-toggle${opts.size === 'sm' ? ' swc-sm' : ''}${opts.cls ? ` ${opts.cls}` : ''}`, { type: 'button', role: 'switch' })
  b.innerHTML = `<span class="swc-t-track"><span class="swc-t-knob"></span></span>${opts.label && !opts.hideLabel ? `<span class="swc-t-label">${esc(opts.label)}</span>` : ''}`
  if (opts.label && opts.hideLabel) b.setAttribute('aria-label', opts.label)
  if (opts.title) tooltip(b, opts.title)
  const paint = () => b.setAttribute('aria-checked', String(value))
  b.addEventListener('click', (e) => {
    e.stopPropagation()
    if (disabled) return
    value = !value
    paint()
    if (opts.onChange) opts.onChange(value)
  })
  paint()
  return {
    el: b,
    get value() { return value },
    busy: false,
    set(v) { value = Boolean(v); paint() },
    setDisabled(d) { disabled = Boolean(d); b.disabled = disabled },
    focus() { b.focus() },
    destroy() { b.remove() },
  }
}

// -------------------------------------------------------------- segmented ----
/**
 * One choice out of a few, as a row of keys with a sliding gold marker.
 * opts: { label, options: [[value, label, iconName?]], value, onChange(value), title, size }
 */
export function segmented(opts = {}) {
  ensureStyles()
  const options = opts.options || []
  let value = opts.value
  let disabled = false
  const id = nextId('swc-g')
  const root = h('div', `swc-seg${opts.size === 'sm' ? ' swc-sm' : ''}${opts.cls ? ` ${opts.cls}` : ''}`)
  let lab = null
  if (opts.label) {
    lab = h('span', 'swc-seg-label', { id: `${id}-l` })
    lab.textContent = opts.label
    if (opts.what) tooltip(lab, opts.what)
    root.append(lab)
  }
  const group = h('div', 'swc-seg-btns', { role: 'radiogroup', ...(opts.label ? { 'aria-labelledby': `${id}-l` } : { 'aria-label': opts.ariaLabel || 'Choice' }) })
  const marker = h('span', 'swc-seg-mark', { 'aria-hidden': 'true' })
  group.append(marker)
  const btns = options.map(([v, l, ic]) => {
    const b = h('button', 'swc-seg-btn', { type: 'button', role: 'radio' })
    b.innerHTML = `${ic ? icon(ic) : ''}<span>${esc(l)}</span>`
    b.dataset.value = String(v)
    b.addEventListener('click', () => pick(v, true))
    group.append(b)
    return b
  })
  root.append(group)
  if (opts.title) tooltip(group, opts.title)

  function placeMarker(animate) {
    const i = options.findIndex(([v]) => v === value)
    const b = btns[i]
    if (!b || !b.offsetWidth) { marker.style.opacity = '0'; return }
    if (!animate) marker.style.transition = 'none'
    marker.style.opacity = '1'
    marker.style.transform = `translateX(${b.offsetLeft}px)`
    marker.style.width = `${b.offsetWidth}px`
    if (!animate) { void marker.offsetWidth; marker.style.transition = '' }
  }
  function paint(animate) {
    btns.forEach((b, i) => {
      const on = options[i][0] === value
      b.setAttribute('aria-checked', String(on))
      b.tabIndex = on || (i === 0 && !options.some(([v]) => v === value)) ? 0 : -1
    })
    placeMarker(animate)
  }
  function pick(v, fire) {
    if (disabled) return
    const changed = v !== value
    value = v
    paint(true)
    if (fire && changed && opts.onChange) opts.onChange(v)
  }
  group.addEventListener('keydown', (e) => {
    const i = options.findIndex(([v]) => v === value)
    let j = null
    if (e.key === 'ArrowRight' || e.key === 'ArrowDown') j = (i + 1) % options.length
    else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') j = (i - 1 + options.length) % options.length
    else if (e.key === 'Home') j = 0
    else if (e.key === 'End') j = options.length - 1
    if (j == null) return
    e.preventDefault()
    e.stopPropagation()
    pick(options[j][0], true)
    btns[j].focus()
  })
  const ro = typeof ResizeObserver === 'function' ? new ResizeObserver(() => placeMarker(false)) : null
  if (ro) ro.observe(group)
  paint(false)
  requestAnimationFrame(() => placeMarker(false))
  return {
    el: root,
    get value() { return value },
    busy: false,
    set(v) { if (v !== value) { value = v; paint(true) } },
    setDisabled(d) { disabled = Boolean(d); btns.forEach((b) => { b.disabled = disabled }) },
    focus() { (btns.find((b) => b.tabIndex === 0) || btns[0])?.focus() },
    destroy() { if (ro) ro.disconnect(); root.remove() },
  }
}

// ----------------------------------------------------------------- popover ---
const openPops = new Set()

/** Pixels kept free at the bottom of the window: the transport bar (the shell's --swc-toast-bottom). */
function bottomReserve() {
  if (typeof document === 'undefined') return 8
  const v = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--swc-toast-bottom'))
  return Number.isFinite(v) && v > 8 ? v : 8
}

/** Scroll `scroller` so `el` sits in its middle (no other box on the page moves). */
function centerIn(scroller, el) {
  if (!scroller || !el) return
  let y = 0
  for (let e = el; e && e !== scroller; e = e.offsetParent) y += e.offsetTop
  scroller.scrollTop = Math.max(0, Math.round(y - (scroller.clientHeight - el.offsetHeight) / 2))
}

/**
 * Float `content` next to `anchor` (in document.body, position fixed, so no panel clips it).
 * opts: { placement: 'bottom-start'|'bottom-end'|'top-start'|'top-end', offset, onClose(reason),
 *         cls, minWidth, keepOthers }  -> { el, close(reason), reposition() }
 */
export function popover(anchor, content, opts = {}) {
  ensureStyles()
  if (!opts.keepOthers) for (const p of [...openPops]) p.close('other')
  const box = h('div', `swc-pop${opts.cls ? ` ${opts.cls}` : ''}`)
  box.append(content)
  document.body.append(box)
  const placement = opts.placement || 'bottom-start'
  const off = opts.offset ?? 8
  let closed = false

  function reposition() {
    if (closed) return
    const r = anchor.getBoundingClientRect()
    const vw = window.innerWidth
    const vh = window.innerHeight
    if (opts.minWidth === 'anchor') box.style.minWidth = `${Math.round(r.width)}px`
    else if (opts.minWidth) box.style.minWidth = `${opts.minWidth}px`
    // measured without un-capping the height: un-capping would throw away the scroll position
    const keep = box.scrollTop
    const bw = box.offsetWidth
    // a list that opens downwards stops above the transport bar (the shell keeps
    // --swc-toast-bottom just above it), unless it opens from inside that bar
    const reserve = bottomReserve()
    const floor = r.bottom > vh - reserve ? vh - 8 : vh - reserve
    const below = floor - r.bottom - off
    const above = r.top - off - 8
    let wantTop = placement.startsWith('top')
    const bh = box.scrollHeight + (box.offsetHeight - box.clientHeight)
    if (!wantTop && bh > below && above > below) wantTop = true
    if (wantTop && bh > above && below > above) wantTop = false
    const room = Math.max(120, wantTop ? above : below)
    box.style.maxHeight = `${Math.floor(room)}px`
    const h2 = Math.min(bh, room)
    let x = placement.endsWith('end') ? r.right - bw : r.left
    x = clamp(x, 8, Math.max(8, vw - bw - 8))
    const y = wantTop ? r.top - off - h2 : r.bottom + off
    box.style.left = `${Math.round(x)}px`
    box.style.top = `${Math.round(y)}px`
    box.dataset.side = wantTop ? 'top' : 'bottom'
    box.style.transformOrigin = `${clamp(r.left + r.width / 2 - x, 0, bw)}px ${wantTop ? '100%' : '0'}`
    if (box.scrollTop !== keep) box.scrollTop = keep
  }

  function onDown(e) {
    if (box.contains(e.target) || anchor.contains(e.target)) return
    close('outside')
  }
  function onKey(e) {
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close('escape'); focusQuietly(anchor) }
  }
  function onScroll(e) {
    if (box.contains(e.target)) return
    if (!anchor.isConnected) { close('gone'); return }
    reposition()
  }
  function onResize() { close('resize') }

  function close(reason = 'close') {
    if (closed) return
    closed = true
    openPops.delete(api)
    document.removeEventListener('pointerdown', onDown, true)
    document.removeEventListener('keydown', onKey, true)
    document.removeEventListener('scroll', onScroll, true)
    window.removeEventListener('resize', onResize)
    anchor.removeAttribute?.('data-swc-open')
    if (reduced()) box.remove()
    else {
      box.classList.add('swc-out')
      setTimeout(() => box.remove(), 110)
    }
    if (opts.onClose) opts.onClose(reason)
  }
  const api = { el: box, close, reposition, get closed() { return closed } }
  openPops.add(api)
  anchor.setAttribute?.('data-swc-open', '')
  reposition()
  requestAnimationFrame(reposition)
  setTimeout(() => {
    if (closed) return
    document.addEventListener('pointerdown', onDown, true)
  }, 0)
  document.addEventListener('keydown', onKey, true)
  document.addEventListener('scroll', onScroll, true)
  window.addEventListener('resize', onResize)
  return api
}

/** Close every open popover or menu. */
export function closePopovers() { for (const p of [...openPops]) p.close('other') }

// -------------------------------------------------------------------- menu ---
/**
 * A pop-up menu under `anchor`.
 * items: [{ value, label, what?, icon?, color?, hint?, checked?, disabled?, why? } | { group: 'Title' } | { separator: true }]
 *   why: shown instead of `what` while the item is disabled ('Select a part on the waveform first').
 * opts: { onPick(value, item), search: bool, placeholder, title, placement, cls, minWidth, onClose }
 * -> { el, close() }. Arrow keys, Enter, Escape, Home/End; typing filters when search is on.
 * A checked item opens scrolled to the middle of the list.
 */
export function menu(anchor, items, opts = {}) {
  ensureStyles()
  const box = h('div', `swc-menu${opts.cls ? ` ${opts.cls}` : ''}`)
  if (opts.title) {
    const t = h('div', 'swc-menu-title')
    t.textContent = opts.title
    box.append(t)
  }
  let input = null
  if (opts.search) {
    const wrap = h('label', 'swc-menu-search')
    wrap.innerHTML = icon('search')
    input = h('input', '', { type: 'text', placeholder: opts.placeholder || 'Search', spellcheck: 'false', 'aria-label': opts.placeholder || 'Search' })
    wrap.append(input)
    box.append(wrap)
  }
  const list = h('div', 'swc-menu-list', { role: 'menu' })
  box.append(list)
  const rows = []
  let group = null
  let groupName = ''
  for (const it of items) {
    if (it.separator) { list.append(h('div', 'swc-menu-sep', { role: 'separator' })); continue }
    if (it.group != null) {
      groupName = String(it.group)
      group = h('div', 'swc-menu-group', { role: 'presentation' })
      group.innerHTML = `${it.color ? `<i style="background:${esc(it.color)}"></i>` : ''}<span>${esc(it.group)}</span>`
      list.append(group)
      continue
    }
    const checkable = it.checked != null
    const b = h('button', 'swc-menu-item', { type: 'button', role: checkable ? 'menuitemradio' : 'menuitem', tabindex: '-1' })
    if (checkable) b.setAttribute('aria-checked', String(Boolean(it.checked)))
    if (it.disabled) b.setAttribute('aria-disabled', 'true')
    const lead = it.icon ? icon(it.icon) : it.color ? `<i class="swc-dot" style="background:${esc(it.color)}"></i>` : ''
    const sub = it.disabled && it.why
      ? `<small class="swc-mi-why">${icon('region')}<span>${esc(it.why)}</span></small>`
      : it.what ? `<small>${esc(it.what)}</small>` : ''
    b.innerHTML = `${lead ? `<span class="swc-mi-lead">${lead}</span>` : ''}<span class="swc-mi-text"><b>${esc(it.label)}</b>${sub}</span>${it.hint ? `<span class="swc-mi-hint">${esc(it.hint)}</span>` : ''}${checkable ? `<span class="swc-mi-check">${icon('check')}</span>` : ''}`
    b.addEventListener('click', () => choose(rows.find((r) => r.el === b)))
    b.addEventListener('pointermove', () => { if (active !== b && !it.disabled) setActive(b, false) })
    list.append(b)
    rows.push({ el: b, it, group, text: `${it.label} ${it.what || ''} ${groupName}`.toLowerCase() })
  }
  if (rows.some((r) => r.it.disabled && r.it.why)) box.classList.add('swc-menu-why')
  const empty = h('div', 'swc-menu-empty', { hidden: true })
  empty.textContent = 'Nothing matches.'
  list.append(empty)

  let active = null
  const visible = () => rows.filter((r) => !r.el.hidden && r.it.disabled !== true)
  function setActive(el, scroll = true) {
    if (active) active.classList.remove('swc-active')
    active = el
    if (!el) return
    el.classList.add('swc-active')
    if (scroll) el.scrollIntoView({ block: 'nearest' })
    if (!input) el.focus({ preventScroll: true })
  }
  function choose(row) {
    if (!row || row.it.disabled) return
    pop.close('pick')
    // focus goes home without popping the key's own tooltip over what the pick just opened
    focusQuietly(anchor)
    if (opts.onPick) opts.onPick(row.it.value, row.it)
  }
  function filter() {
    const q = input.value.trim().toLowerCase()
    const words = q.split(/\s+/).filter(Boolean)
    const groupsSeen = new Map()
    for (const r of rows) {
      const ok = words.every((w) => r.text.includes(w))
      r.el.hidden = !ok
      if (r.group) groupsSeen.set(r.group, (groupsSeen.get(r.group) || false) || ok)
    }
    for (const [g, any] of groupsSeen) g.hidden = !any
    for (const s of list.querySelectorAll('.swc-menu-sep')) s.hidden = Boolean(q)
    // a match that is switched off still shows (with why), so it is not "Nothing matches"
    empty.hidden = rows.some((r) => !r.el.hidden)
    const v = visible()
    setActive(v[0] ? v[0].el : null)
    pop.reposition()
  }
  let typed = ''
  let typedAt = 0
  box.addEventListener('keydown', (e) => {
    const v = visible()
    const i = v.findIndex((r) => r.el === active)
    if (e.key === 'ArrowDown') { e.preventDefault(); setActive((v[i + 1] || v[0])?.el) }
    else if (e.key === 'ArrowUp') { e.preventDefault(); setActive((v[i - 1] || v[v.length - 1])?.el) }
    else if (e.key === 'Home' && !input) { e.preventDefault(); setActive(v[0]?.el) }
    else if (e.key === 'End' && !input) { e.preventDefault(); setActive(v[v.length - 1]?.el) }
    else if (e.key === 'Enter') { e.preventDefault(); choose(rows.find((r) => r.el === active)) }
    else if (e.key === 'Tab') { pop.close('tab') }
    else if (!input && e.key.length === 1 && /\S/.test(e.key)) {
      const now = performance.now()
      typed = now - typedAt > 700 ? e.key.toLowerCase() : typed + e.key.toLowerCase()
      typedAt = now
      const hit = v.find((r) => r.it.label.toLowerCase().startsWith(typed))
      if (hit) setActive(hit.el)
    } else return
    e.stopPropagation()
  })
  if (input) input.addEventListener('input', filter)

  const pop = popover(anchor, box, {
    placement: opts.placement, minWidth: opts.minWidth, cls: 'swc-pop-menu',
    onClose: (reason) => { anchor.setAttribute?.('aria-expanded', 'false'); if (opts.onClose) opts.onClose(reason) },
  })
  anchor.setAttribute?.('aria-expanded', 'true')
  const checked = rows.find((r) => r.it.checked)
  const first = checked && !checked.it.disabled ? checked : visible()[0]
  if (input) input.focus()
  setActive(first?.el || null, false)
  // a long list opens on its checked item, in the middle, not on the first one
  if (checked) centerIn(pop.el, checked.el)
  return { el: box, close: (r) => pop.close(r) }
}

// ---------------------------------------------------------------- dropdown ---
/** A key that opens a menu of options. opts: { label, options: [[value, label, what?]], value, onChange, title, size } */
export function dropdown(opts = {}) {
  ensureStyles()
  let value = opts.value
  let disabled = false
  let open = null
  const id = nextId('swc-d')
  const root = h('div', `swc-dd${opts.size === 'sm' ? ' swc-sm' : ''}${opts.cls ? ` ${opts.cls}` : ''}`)
  if (opts.label) {
    const lab = h('span', 'swc-dd-label', { id: `${id}-l` })
    lab.textContent = opts.label
    if (opts.what) tooltip(lab, opts.what)
    root.append(lab)
  }
  const b = h('button', 'swc-dd-btn', { type: 'button', 'aria-haspopup': 'menu', 'aria-expanded': 'false' })
  if (opts.label) b.setAttribute('aria-labelledby', `${id}-l ${id}-v`)
  root.append(b)
  if (opts.title) tooltip(b, opts.title)
  const paint = () => {
    const o = (opts.options || []).find(([v]) => v === value)
    b.innerHTML = `<span class="swc-dd-v" id="${id}-v">${esc(o ? o[1] : String(value ?? ''))}</span>${icon('chevron', { cls: 'swc-dd-chev' })}`
  }
  b.addEventListener('click', () => {
    if (disabled) return
    if (open) { open.close(); return }
    open = menu(b, (opts.options || []).map(([v, l, what]) => ({ value: v, label: l, what, checked: v === value })), {
      minWidth: 'anchor',
      onClose: () => { open = null },
      onPick: (v) => {
        if (v === value) return
        value = v
        paint()
        if (opts.onChange) opts.onChange(v)
      },
    })
  })
  b.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); e.stopPropagation(); b.click() }
  })
  paint()
  return {
    el: root,
    get value() { return value },
    busy: false,
    set(v) { if (v !== value) { value = v; paint() } },
    setDisabled(d) { disabled = Boolean(d); b.disabled = disabled },
    focus() { b.focus() },
    destroy() { root.remove() },
  }
}

// ------------------------------------------------------------ number field ---
/**
 * A typed number with - and + keys. opts: { label, value, min, max, step, unit, format, parse, onCommit(v), width }
 * ArrowUp/ArrowDown step it; Enter or leaving the field commits; a bad value shakes and reverts.
 */
export function numberField(opts = {}) {
  ensureStyles()
  const min = opts.min ?? -Infinity
  const max = opts.max ?? Infinity
  const step = Number(opts.step) > 0 ? Number(opts.step) : 1
  const spec = { unit: opts.unit, step, min, max }
  const fmt = opts.format || ((v) => formatValue(spec, v))
  const parse = opts.parse || ((t) => parseValue(spec, t))
  const dp = decimalsOf(step)
  const snap = (v) => clamp(Number((Math.round(Number(v) / step) * step).toFixed(dp)), min, max)
  let value = snap(opts.value ?? 0)
  let disabled = false
  const id = nextId('swc-n')
  const root = h('div', `swc-num${opts.cls ? ` ${opts.cls}` : ''}`)
  if (opts.label) {
    const lab = h('label', 'swc-num-label', { for: `${id}-i` })
    lab.textContent = opts.label
    if (opts.what) tooltip(lab, opts.what)
    root.append(lab)
  }
  const box = h('div', 'swc-num-box')
  const dec = h('button', 'swc-num-step', { type: 'button', tabindex: '-1', 'aria-label': 'Less' }, icon('minus'))
  const inp = h('input', 'swc-num-input', { id: `${id}-i`, type: 'text', inputmode: 'decimal', spellcheck: 'false' })
  if (opts.width) inp.style.width = `${opts.width}px`
  const inc = h('button', 'swc-num-step', { type: 'button', tabindex: '-1', 'aria-label': 'More' }, icon('plus'))
  box.append(dec, inp, inc)
  root.append(box)
  const paint = () => { inp.value = fmt(value) }
  function commit(v) {
    const nv = snap(v)
    const changed = nv !== value
    value = nv
    paint()
    if (changed && opts.onCommit) opts.onCommit(value)
  }
  function fromText() {
    const n = parse(inp.value)
    if (n == null) { root.classList.add('swc-shake'); setTimeout(() => root.classList.remove('swc-shake'), 320); paint(); return }
    commit(n)
  }
  inp.addEventListener('keydown', (e) => {
    e.stopPropagation()
    if (e.key === 'Enter') { e.preventDefault(); fromText(); inp.select() }
    else if (e.key === 'Escape') { e.preventDefault(); paint(); inp.blur() }
    else if (e.key === 'ArrowUp') { e.preventDefault(); commit(value + step * (e.shiftKey ? 10 : 1)); inp.select() }
    else if (e.key === 'ArrowDown') { e.preventDefault(); commit(value - step * (e.shiftKey ? 10 : 1)); inp.select() }
  })
  inp.addEventListener('focus', () => inp.select())
  inp.addEventListener('blur', fromText)
  dec.addEventListener('click', () => { if (!disabled) commit(value - step) })
  inc.addEventListener('click', () => { if (!disabled) commit(value + step) })
  paint()
  return {
    el: root,
    get value() { return value },
    get busy() { return document.activeElement === inp },
    set(v) { if (document.activeElement === inp) return; value = snap(v); paint() },
    setDisabled(d) { disabled = Boolean(d); inp.disabled = disabled; dec.disabled = disabled; inc.disabled = disabled },
    focus() { inp.focus() },
    destroy() { root.remove() },
  }
}

// ------------------------------------------------------------ param control --
/**
 * The right control for one parameter of a schema (kit/fx ops and kit/gen share the shape):
 * number -> slider (log for Hz, ratios and wide ranges), 'choice' -> segmented keys (few, short
 * options) or a dropdown, 'bool' -> toggle. opts: { onInput(v), onCommit(v), format(spec, v), parse(spec, text),
 * quantize, compact, typing, defer() (sliders only, see slider) }. A number shown in real-world units worked out from its raw amount
 * (kit/gen's spec.display: '1.2 kHz' for a 0-1 cutoff) is not typeable unless a parse is given:
 * the text field would otherwise read '1200' as 1200% of the amount.
 * Choices and toggles call onInput then onCommit on each change.
 */
export function paramControl(key, spec = {}, value, opts = {}) {
  const { onInput, onCommit } = opts
  const once = (v) => { if (onInput) onInput(v); if (onCommit) onCommit(v) }
  let c
  if (spec.kind === 'bool') {
    c = toggle({ label: spec.name || key, value, onChange: once, title: spec.what, cls: 'swc-param-toggle' })
  } else if (spec.kind === 'choice') {
    const options = spec.options || []
    const chars = options.reduce((n, o) => n + String(o[1]).length, 0)
    c = options.length <= 5 && chars <= 34
      ? segmented({ label: spec.name || key, options, value, onChange: once, what: spec.what, size: 'sm' })
      : dropdown({ label: spec.name || key, options, value, onChange: once, what: spec.what, size: 'sm' })
  } else {
    c = slider({
      label: spec.name || key, min: spec.min, max: spec.max, step: spec.step, value, default: spec.default,
      unit: spec.unit, log: opts.log ?? autoLog(spec), what: spec.what, format: opts.format && ((v) => opts.format(spec, v)),
      parse: opts.parse && ((t) => opts.parse(spec, t)),
      typing: opts.typing ?? (spec.display && opts.format && !opts.parse ? false : undefined),
      quantize: opts.quantize, onInput, onCommit, compact: opts.compact, defer: opts.defer,
    })
  }
  c.el.dataset.param = key
  c.el.classList.add('swc-param')
  return Object.assign(c, { key, spec })
}

// ------------------------------------------------------------------- toast ---
let toastBox = null
/**
 * A short message at the bottom right. opts: { action: 'Undo', onAction(), duration (ms), kind: 'info'|'ok'|'error', icon }
 * -> { el, close() }. Hovering pauses the timer. At most four stay on screen. The same message
 * while it still shows (a refused step said twice, Save pressed again) is not stacked: that
 * toast stays, starts its timer again and gives a small nudge (its action now does the newest one).
 */
export function toast(message, opts = {}) {
  ensureStyles()
  if (!toastBox || !toastBox.isConnected) {
    toastBox = h('div', 'swc-toasts', { 'aria-live': 'polite', role: 'region', 'aria-label': 'Messages' })
    document.body.append(toastBox)
  }
  const kind = opts.kind || 'info'
  const text = String(message ?? '')
  const same = [...toastBox.children].find((c) => c._swcToast && !c.classList.contains('swc-out') && c._swcToast.matches(text, kind, opts))
  if (same) return same._swcToast.again(opts)
  const t = h('div', `swc-toast swc-toast-${kind}`, { role: kind === 'error' ? 'alert' : 'status' })
  const ic = opts.icon || (kind === 'error' ? 'warn' : kind === 'ok' ? 'check' : null)
  t.innerHTML = `${ic ? `<span class="swc-toast-ic">${icon(ic)}</span>` : ''}<span class="swc-toast-msg">${esc(text)}</span>`
  let cur = opts
  let closed = false
  let timer = 0
  const close = () => {
    if (closed) return
    closed = true
    clearTimeout(timer)
    if (reduced()) t.remove()
    else { t.classList.add('swc-out'); setTimeout(() => t.remove(), 180) }
  }
  if (opts.action) {
    const a = h('button', 'swc-toast-act', { type: 'button' })
    a.innerHTML = `${opts.action === 'Undo' ? icon('undo') : ''}<span>${esc(opts.action)}</span>`
    a.addEventListener('click', () => { close(); if (cur.onAction) cur.onAction() })
    t.append(a)
  }
  const x = h('button', 'swc-toast-x', { type: 'button', 'aria-label': 'Dismiss' }, icon('close'))
  x.addEventListener('click', close)
  t.append(x)
  toastBox.append(t)
  const live = [...toastBox.children].filter((c) => !c.classList.contains('swc-out'))
  while (live.length > 4) { const old = live.shift(); old.classList.add('swc-out'); setTimeout(() => old.remove(), 180) }
  const msOf = (o) => o.duration ?? (o.action ? 7000 : 4000)
  let ms = msOf(opts)
  let hover = false
  const arm = () => { clearTimeout(timer); if (ms > 0 && !hover) timer = setTimeout(close, ms) }
  t.addEventListener('pointerenter', () => { hover = true; clearTimeout(timer) })
  t.addEventListener('pointerleave', () => { hover = false; arm() })
  t.addEventListener('focusin', () => { hover = true; clearTimeout(timer) })
  t.addEventListener('focusout', () => { hover = false; arm() })
  arm()
  const api = { el: t, close }
  t._swcToast = {
    matches: (m, k, o) => m === text && k === kind && Boolean(o.action) === Boolean(opts.action) && (o.action || '') === (opts.action || ''),
    again(o) {
      cur = o
      ms = Math.max(ms, msOf(o))
      arm()
      if (!reduced()) { t.classList.remove('swc-again'); void t.offsetWidth; t.classList.add('swc-again') }
      return api
    },
  }
  return api
}

// ----------------------------------------------------------------- tooltip ---
let tipEl = null
let tipFor = null
let tipTimer = 0
let tipsOn = false
let lastX = null          // where the pointer last moved to
let lastY = null
let restingOn = null      // a tip owner that came under a pointer that did not move (content scrolled)
let quietFocus = null     // focus moved by code (a menu closing): no focus tooltip for it

/**
 * Plain title= attributes become branded tooltips: from `start` up, every title moves into
 * data-swc-tip (so the browser's own tooltip never shows beside ours). Returns the nearest
 * element that has a tooltip, or null.
 */
function adoptTitles(start) {
  let owner = null
  for (let e = start; e && e.nodeType === 1; e = e.parentElement) {
    if (e.hasAttribute('title')) {
      const t = e.getAttribute('title')
      e.removeAttribute('title')
      // a title set after tooltip() (a module that re-renders it) is the newer text
      if (t.trim() && e.dataset) e.dataset.swcTip = t
    }
    if (!owner && e.dataset && e.dataset.swcTip) owner = e
  }
  return owner
}

/** Move focus to `el` (e.g. back to the key that opened a menu) without its focus tooltip. */
export function focusQuietly(el) {
  if (!el || typeof el.focus !== 'function') return
  quietFocus = el
  try { el.focus({ preventScroll: true }) } finally { quietFocus = null }
}

function showTip(target) {
  const text = target.dataset.swcTip
  if (!text) return
  if (!tipEl || !tipEl.isConnected) {
    tipEl = h('div', 'swc-tip', { role: 'tooltip' })
    document.body.append(tipEl)
  }
  tipFor = target
  const [first, ...rest] = text.split('\n')
  tipEl.innerHTML = rest.length ? `<b>${esc(first)}</b>${rest.map(esc).join('<br>')}` : esc(first)
  tipEl.hidden = false
  tipEl.classList.remove('swc-in')
  const r = target.getBoundingClientRect()
  const tr = tipEl.getBoundingClientRect()
  const x = clamp(r.left + r.width / 2 - tr.width / 2, 8, window.innerWidth - tr.width - 8)
  let y = r.top - tr.height - 8
  if (y < 8) y = r.bottom + 8
  tipEl.style.left = `${Math.round(x)}px`
  tipEl.style.top = `${Math.round(y)}px`
  void tipEl.offsetWidth
  tipEl.classList.add('swc-in')
}
function hideTip() {
  clearTimeout(tipTimer)
  tipFor = null
  if (tipEl) tipEl.hidden = true
}
/** Whether `t` is what the pointer is over now (a scroll may have moved it away). */
function underPointer(t) {
  if (lastX == null || typeof document.elementFromPoint !== 'function') return true
  const e = document.elementFromPoint(lastX, lastY)
  return Boolean(e && t.contains(e))
}
function hoverTip(t) {
  clearTimeout(tipTimer)
  tipTimer = setTimeout(() => { if (t.isConnected && t.matches(':hover') && underPointer(t)) showTip(t) }, 450)
}
// A scroll hides the tooltip on screen (it would float away from its element). A hover still
// waiting keeps waiting: it opens only if its element is still under the pointer by then,
// so a key scrolled into view just before the pointer reached it still gets its tooltip.
function scrollTip() {
  if (tipFor || (tipEl && !tipEl.hidden)) { tipFor = null; if (tipEl) tipEl.hidden = true }
}
function installTips() {
  if (tipsOn || typeof document === 'undefined') return
  tipsOn = true
  document.addEventListener('pointerover', (e) => {
    const t = adoptTitles(e.target instanceof Element ? e.target : null)
    // The pointer did not move: the page moved under it (a panel scrolled to a new step, a
    // list grew). A tooltip popping up there would cover what just appeared; wait for a move.
    const still = e.pointerType !== 'touch' && e.clientX === lastX && e.clientY === lastY
    restingOn = null
    if (t === tipFor) return
    clearTimeout(tipTimer)
    if (!t) { hideTip(); return }
    if (tipFor) hideTip()
    if (still) { restingOn = t; return }
    hoverTip(t)
  }, true)
  document.addEventListener('pointermove', (e) => {
    const moved = e.clientX !== lastX || e.clientY !== lastY
    lastX = e.clientX
    lastY = e.clientY
    if (moved && restingOn) {
      const t = restingOn
      restingOn = null
      if (t !== tipFor && t.isConnected) hoverTip(t)
    }
  }, { capture: true, passive: true })
  document.addEventListener('pointerdown', () => { restingOn = null; hideTip() }, true)
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') hideTip() }, true)
  document.addEventListener('focusin', (e) => {
    const target = e.target instanceof Element ? e.target : null
    const t = adoptTitles(target)
    if (t && target !== quietFocus && t.matches(':focus-visible')) { clearTimeout(tipTimer); tipTimer = setTimeout(() => showTip(t), 250) } else hideTip()
  })
  document.addEventListener('focusout', hideTip)
  window.addEventListener('scroll', scrollTip, true)
}

/**
 * A custom tooltip on hover (after a short wait) and on keyboard focus. A '\n' splits a bold
 * first line from the rest. Pass '' to remove. Returns the element.
 */
export function tooltip(el, text) {
  ensureStyles()
  installTips()
  if (text) {
    el.dataset.swcTip = String(text)
    el.removeAttribute('title')
  } else delete el.dataset.swcTip
  if (tipFor === el) { if (text) showTip(el); else hideTip() }
  return el
}

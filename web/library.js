// Projects, the sound library, upload and export (CONTRACT-2.md, "UI"). Owner: agent library-ui.
//
//   import { mountProjectSwitcher, mountLibrary, openExport, exportAll, confirmLeave } from './library.js'
//
//   mountProjectSwitcher(el, ctx)  -> { destroy(), open() }     top bar: current project + menu of projects
//   mountLibrary(el, ctx)          -> { destroy(), upload(files), focusSearch() }   left-rail Library tab
//   openExport(ctx, { sound })     -> Promise<{ path, name, ... } | null>   one sound to WAV / MP3 / OGG
//   exportAll(ctx, sounds)         -> Promise<[{ id, name, path?, error? }]> many sounds, with a progress list
//   confirmLeave(ctx)              -> Promise<boolean>   Save / Don't save / Cancel when the open sound is dirty
//   uploadFiles(ctx, files, opts)  -> Promise<[saved sound]>   each file -> a new sound with one audio layer
//   openSound(ctx, sound, opts)    -> Promise<boolean>   guarded open + load its audio; with no opts.tab the
//                                     detail tab follows the first layer (gen: generate, audio: effects, notes: notes)
//   openNewSound(ctx, 'gen' | 'notes' | 'upload' | 'empty', { tab }), openGenerator(ctx), openProjectDialog(ctx, { project })
//                                     'notes' and 'empty' make the same blank sound; both open on the Notes tab unless
//                                     opts.tab says otherwise (the New menu opens Empty sound on 'effects').
//
//   ctx = { store, audio, api, kit }  plus, optional: toast(message, { action, onAction, kind, duration }),
//         dropTarget (the element that takes dropped files; default: the rail around the library).
//
// No LLM, no network beyond the workbench's own server. Lengths and thumbnails of sounds that are
// not open are rendered off the main thread in a module Worker (kit/sound.js, kit/wav.js).

import { button, toggle, segmented, menu, dropdown, popover, toast as swToast, tooltip, icon, closePopovers } from './editor/controls.js'

// ------------------------------------------------------------------ constants ----
const SR = 44100
const BUCKETS = 40                    // peaks in a row thumbnail
const PREVIEW_BUCKETS = 160           // peaks in the export preview
const MAX_UPLOAD = 50 * 1024 * 1024   // the server's limit
const LONG_UPLOAD = 60                // s: a layer may last at most this once rendered (kit/sound.js SOUND_LIMITS.seconds)
const AUDIO_EXT = ['wav', 'wave', 'mp3', 'ogg', 'oga', 'opus', 'flac', 'm4a', 'aac', 'aif', 'aiff', 'webm']
const ACCEPT = 'audio/*,' + AUDIO_EXT.map((e) => `.${e}`).join(',')
const FORMATS = [['wav', 'WAV'], ['mp3', 'MP3'], ['ogg', 'OGG']]
const FORMAT_WHAT = {
  wav: 'Full quality. The biggest file; every engine reads it.',
  mp3: 'Small, and plays everywhere.',
  ogg: 'Small, and the usual pick for Unity, Godot and the web.',
}
// A peak above this would clip once written (16-bit WAV, or an MP3/OGG decoder's overshoot).
const CLIP_DB = -0.1
// "Turn it down to fit" brings the peak to this.
const FIT_DB = -1
// The four ways to start a sound, named the same everywhere (the shell's New sound menu uses these words too).
const NEW_WAYS = [
  { value: 'gen', label: 'Generate', icon: 'wand', what: 'Coin, laser, jump, explosion: pick a kind and roll the dice.' },
  { value: 'notes', label: 'Compose with notes', icon: 'note', what: 'Draw notes on a grid with nine instruments.' },
  { value: 'upload', label: 'Upload a file', icon: 'upload', what: 'WAV, MP3, OGG and more. Then cut, fade and add effects.' },
  { value: 'empty', label: 'Empty sound', icon: 'layers', what: 'Start blank, then add notes, a generator or a file as layers.' },
]
// The detail tab a sound opens on, by the kind of its first layer (the shell's boot() does the same).
const TAB_OF_KIND = { gen: 'generate', audio: 'effects', notes: 'notes' }
const SORTS = [
  ['recent', 'Recently changed'],
  ['name', 'Name'],
  ['slot', 'Slot'],
  ['length', 'Length'],
]
// Loudness tiers in words a game developer reads (kit/language.js TIERS gives the dB).
const TIER_UI = { big: 'Big moment', small: 'Smaller moment', notice: 'Notice', tap: 'Tap or click', none: 'No leveling' }
const TIER_WHAT = {
  big: 'The loudest: wins, level-ups, big rewards.',
  small: 'Pickups, jumps, everyday actions.',
  notice: 'Warnings and refusals: heard, never loud.',
  tap: 'The quietest: buttons, taps, menus.',
  none: 'Left as it is: no leveling.',
}
const TIER_FALLBACK = { big: { db: -20 }, small: { db: -24 }, notice: { db: -28 }, tap: { db: -32 } }

// Quick starts for a new game project: slot name and loudness tier.
const STARTERS = [
  ['platformer', 'Platformer', [['Jump', 'small'], ['Land', 'tap'], ['Coin', 'small'], ['Power-up', 'big'], ['Hurt', 'notice'], ['Level complete', 'big'], ['Game over', 'big'], ['Menu click', 'tap']]],
  ['puzzle', 'Puzzle', [['Tile tap', 'tap'], ['Match', 'small'], ['Combo', 'big'], ['Wrong move', 'notice'], ['Hint', 'notice'], ['Level complete', 'big'], ['Menu click', 'tap']]],
  ['shooter', 'Shooter', [['Shoot', 'small'], ['Reload', 'tap'], ['Hit', 'small'], ['Explosion', 'big'], ['Pickup', 'small'], ['Low health', 'notice'], ['Game over', 'big']]],
  ['menus', 'Menus only', [['Click', 'tap'], ['Hover', 'tap'], ['Open', 'small'], ['Close', 'small'], ['Confirm', 'small'], ['Error', 'notice']]],
]

// Project avatars: a clay colour per project.
const AVATAR = ['#ffc93c', '#77c8e8', '#9ee85f', '#b79cf0', '#f59ac0', '#ef7455', '#ffdb96', '#c6dff2']

// Generator tiles: a glyph and a face colour per kit/gen.js category.
const S = 'fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"'
const F = 'fill="currentColor"'
const GLYPH = {
  coin: `<circle cx="10" cy="10" r="6.8" ${S}/><circle cx="10" cy="10" r="3.2" ${S}/>`,
  jump: `<path d="M3 16.4C5 6.2 15 6.2 17 16.4" ${S}/><path d="M13.6 13.4L17 16.4l-4.4.8" ${S}/><circle cx="10" cy="5" r="1.6" ${F}/>`,
  laser: `<path d="M11.6 2.4L4.8 11.2h4.6l-1.2 6.4 7-8.8h-4.6z" ${F} stroke="currentColor" stroke-width="1.2" stroke-linejoin="round"/>`,
  explosion: `<path d="M10 2.2l1.6 4.2 4.2-1.8-1.9 4.1 4.3 1.5-4.3 1.6 1.9 4.1-4.2-1.8L10 17.8l-1.6-4.1-4.2 1.8 1.9-4.1-4.3-1.6 4.3-1.5-1.9-4.1 4.2 1.8z" ${F} stroke="currentColor" stroke-width="1" stroke-linejoin="round"/>`,
  powerup: `<path d="M5 10.6L10 5.6l5 5M5 15.6l5-5 5 5" ${S} stroke-width="2.4"/>`,
  hit: `<path d="M10 2.6v3.2M10 14.2v3.2M2.6 10h3.2M14.2 10h3.2M4.8 4.8l2.2 2.2M13 13l2.2 2.2M15.2 4.8L13 7M7 13l-2.2 2.2" ${S}/><circle cx="10" cy="10" r="2" ${F}/>`,
  blip: `<circle cx="6" cy="10" r="2.4" ${F}/><path d="M10.2 6.4a5 5 0 0 1 0 7.2M13.4 3.8a8.6 8.6 0 0 1 0 12.4" ${S}/>`,
  click: `<path d="M5 2.8l10.4 6.4-4.6 1.3-2.3 4.6z" ${F} stroke="currentColor" stroke-width="1.4" stroke-linejoin="round"/><path d="M11 11.2l3.6 4.8" ${S}/>`,
  whoosh: `<path d="M2.8 7.2h9.4a2.6 2.6 0 1 0-2.6-2.6M2.8 11h12a2.6 2.6 0 1 1-2.6 2.6M2.8 14.8h5.6" ${S}/>`,
  magic: `<path d="M8.4 2.4l1.7 4.6 4.6 1.7-4.6 1.7-1.7 4.6-1.7-4.6-4.6-1.7 4.6-1.7z" ${F} stroke="currentColor" stroke-width="1.1" stroke-linejoin="round"/><path d="M15.2 11.8l.8 2 2 .8-2 .8-.8 2-.8-2-2-.8 2-.8z" ${F}/>`,
  alarm: `<path d="M5.2 14V9.4a4.8 4.8 0 0 1 9.6 0V14l1.4 1.6H3.8z" ${S}/><path d="M8.4 17.6a1.8 1.8 0 0 0 3.2 0M3 5.4l2-2M17 5.4l-2-2" ${S}/>`,
  bubble: `<circle cx="7.4" cy="12" r="4.2" ${S}/><circle cx="14.2" cy="6.4" r="2.7" ${S}/><circle cx="15.2" cy="14.6" r="1.5" ${S}/>`,
}
const GLYPH_FACE = {
  coin: '#ffc93c', jump: '#9ee85f', laser: '#f59ac0', explosion: '#ef7455', powerup: '#b79cf0', hit: '#ffb48a',
  blip: '#77c8e8', click: '#c6dff2', whoosh: '#d6efc0', magic: '#e3c8ff', alarm: '#ffdb96', bubble: '#9fd3f0',
}
const KIND_ICON = { notes: 'note', audio: 'wave', gen: 'sparkle' }
const KIND_WORD = { notes: ['notes', 'notes layers'], audio: ['audio file', 'audio files'], gen: ['generator', 'generators'] }
const MORE_ICON = '<svg viewBox="0 0 20 20" aria-hidden="true" focusable="false"><circle cx="4.4" cy="10" r="1.9" fill="currentColor"/><circle cx="10" cy="10" r="1.9" fill="currentColor"/><circle cx="15.6" cy="10" r="1.9" fill="currentColor"/></svg>'

// ---------------------------------------------------------------- pure helpers ----
const clamp = (v, a, b) => Math.min(b, Math.max(a, v))
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c])
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const reduced = () => typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches
const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`

/** "door.mp3" -> "door". */
export function stripExt(name) {
  return String(name || '').replace(/\.[a-z0-9]{1,5}$/i, '').trim()
}

/** A sound's length the way the library shows it: "0.42 s", "12.5 s", "1:05". */
export function fmtLen(sec) {
  if (sec == null || !Number.isFinite(sec)) return '—'
  if (sec < 10) return `${sec.toFixed(2)} s`
  if (sec < 60) return `${sec.toFixed(1)} s`
  const m = Math.floor(sec / 60)
  const s = Math.round(sec - m * 60)
  return `${m}:${String(s).padStart(2, '0')}`
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']

/** When a sound last changed: "just now", "5 min ago", "3 h ago", "Yesterday", "Mon", "Dec 9", "Dec 9, 2025". */
export function fmtAgo(iso, now = Date.now()) {
  const t = Date.parse(iso || '')
  if (!Number.isFinite(t)) return ''
  const s = (now - t) / 1000
  if (s < 45) return 'just now'
  if (s < 3600) return `${Math.max(1, Math.round(s / 60))} min ago`
  const d = new Date(t)
  const today = new Date(now)
  const startToday = new Date(today.getFullYear(), today.getMonth(), today.getDate()).getTime()
  if (t >= startToday) return `${Math.round(s / 3600)} h ago`
  if (t >= startToday - 86400000) return 'Yesterday'
  if (t >= startToday - 6 * 86400000) return DAYS[d.getDay()]
  const md = `${MONTHS[d.getMonth()]} ${d.getDate()}`
  return d.getFullYear() === today.getFullYear() ? md : `${md}, ${d.getFullYear()}`
}

/** `base`, or "base 2", "base 3"... so it is not one of `names` (case-insensitive). */
export function uniqueName(base, names) {
  const b = String(base || '').trim() || 'Sound'
  const taken = new Set([...names].map((n) => String(n).trim().toLowerCase()))
  if (!taken.has(b.toLowerCase())) return b
  const m = /^(.*?)(?: (\d+))?$/.exec(b)
  const stem = m[1] || b
  let n = m[2] ? Number(m[2]) + 1 : 2
  while (taken.has(`${stem} ${n}`.toLowerCase())) n++
  return `${stem} ${n}`
}

/** Max |sample| in `n` equal parts of `x` (silence -> zeros). */
export function peaksOf(x, n) {
  const out = new Array(n).fill(0)
  if (!x || !x.length) return out
  const len = x.length
  for (let b = 0; b < n; b++) {
    const a = Math.floor((b * len) / n)
    const z = Math.max(a + 1, Math.floor(((b + 1) * len) / n))
    let m = 0
    for (let i = a; i < z && i < len; i++) {
      const v = x[i] < 0 ? -x[i] : x[i]
      if (v > m) m = v
    }
    out[b] = Math.round(Math.min(1, m) * 1000) / 1000
  }
  return out
}

/** An SVG path of mirrored bars for `peaks`, `w` x `h` units. Quiet parts stay visible (square-root scale). */
export function wavePath(peaks, w, h) {
  if (!peaks || !peaks.length) return ''
  const mid = h / 2
  const bw = w / peaks.length
  const fill = Math.max(0.5, bw * 0.62)
  let d = ''
  for (let i = 0; i < peaks.length; i++) {
    const a = Math.max(0.35, Math.sqrt(clamp(peaks[i] || 0, 0, 1)) * (mid - 0.6))
    const x = i * bw + (bw - fill) / 2
    d += `M${x.toFixed(2)} ${(mid - a).toFixed(2)}h${fill.toFixed(2)}v${(2 * a).toFixed(2)}h${(-fill).toFixed(2)}z`
  }
  return d
}

/** Why a file cannot be uploaded, or '' when it can. */
export function fileProblem(file) {
  const name = String((file && file.name) || '')
  const ext = (/\.([a-z0-9]+)$/i.exec(name) || [])[1]
  const type = String((file && file.type) || '')
  if (!file || (!file.size && !type && !ext)) return 'Folders can\'t be added. Drop the sound files themselves.'
  if (!file.size) return 'That file is empty.'
  if (file.size > MAX_UPLOAD) return `It is ${Math.round(file.size / 1048576)} MB; the most is 50 MB.`
  const okExt = ext && AUDIO_EXT.includes(ext.toLowerCase())
  if (!okExt && !type.startsWith('audio/')) return 'It isn\'t a sound file. Use WAV, MP3, OGG, FLAC, M4A or AIFF.'
  return ''
}

/** Text a search box matches a sound against. */
export function searchText(sound, slotName = '') {
  const bits = [sound.name, slotName, sound.slot, sound.from]
  for (const l of sound.layers || []) {
    bits.push(l && l.name)
    if (l && l.kind === 'audio' && l.audio) bits.push(l.audio.name)
    if (l && l.kind === 'gen' && l.gen) bits.push(l.gen.type)
  }
  return bits.filter(Boolean).join(' ').toLowerCase()
}

/** Every word of `query` appears in `text`. */
export function matches(text, query) {
  const words = String(query || '').toLowerCase().split(/\s+/).filter(Boolean)
  return words.every((w) => text.includes(w))
}

/** Sort a copy of `list`. `slotIndex(id)` -> order of a slot; `lengthOf(sound)` -> seconds or null. */
export function sortSounds(list, by, { slotIndex = () => 1e9, lengthOf = () => null } = {}) {
  const time = (s) => Date.parse(s.updated || s.created || '') || 0
  const name = (a, b) => String(a.name).localeCompare(String(b.name), undefined, { numeric: true, sensitivity: 'base' })
  const out = list.slice()
  if (by === 'name') out.sort(name)
  else if (by === 'slot') out.sort((a, b) => (a.slot ? slotIndex(a.slot) : 1e9 + 1) - (b.slot ? slotIndex(b.slot) : 1e9 + 1) || name(a, b))
  else if (by === 'length') out.sort((a, b) => (lengthOf(b) ?? -1) - (lengthOf(a) ?? -1) || name(a, b))
  else out.sort((a, b) => time(b) - time(a))
  return out
}

/** Names for a batch export with no two the same ("Coin", "Coin 2"). */
export function batchNames(names) {
  const seen = []
  return names.map((n) => {
    const u = uniqueName(n, seen)
    seen.push(u)
    return u
  })
}

/** Layer kinds of a sound, in a fixed order, with counts: [['gen', 2], ['audio', 1]]. */
export function kindsOf(sound) {
  const c = { notes: 0, audio: 0, gen: 0 }
  for (const l of (sound && sound.layers) || []) if (l && c[l.kind] != null) c[l.kind]++
  return ['notes', 'audio', 'gen'].filter((k) => c[k]).map((k) => [k, c[k]])
}

/** Approximate bytes of an export. */
export function exportSize(seconds, format) {
  const s = Math.max(0, seconds || 0)
  if (format === 'mp3') return Math.round(s * 23750 + 600) // the server writes VBR, about 190 kb/s
  if (format === 'ogg') return Math.round(s * 12500 + 4000)
  return Math.round(44 + s * SR * 2)
}

export function fmtBytes(b) {
  if (b < 1024) return `${b} bytes`
  if (b < 1048576) return `${Math.max(1, Math.round(b / 1024))} KB`
  return `${(b / 1048576).toFixed(1)} MB`
}

/** Max |sample|, as dBFS (-Infinity for silence). */
export function peakDb(x) {
  let m = 0
  for (let i = 0; i < ((x && x.length) || 0); i++) { const v = x[i] < 0 ? -x[i] : x[i]; if (v > m) m = v }
  return m > 0 ? 20 * Math.log10(m) : -Infinity
}

/** A peak for people: "+0.8 dB", "0.0 dB", "-3.2 dB". */
export function fmtPeak(db) {
  if (!Number.isFinite(db)) return '-∞ dB'
  const v = Math.round(db * 10) / 10
  return `${v > 0 ? '+' : ''}${(v === 0 ? 0 : v).toFixed(1)} dB`
}

/**
 * The samples to write: `x` as is, or (fit, and its peak is above CLIP_DB) turned down so the
 * peak sits at FIT_DB. -> { samples, peak (dB of x), clips (bool), fitted (bool), out (dB written) }.
 */
export function fitForExport(x, fit = true) {
  const peak = peakDb(x)
  const clips = peak > CLIP_DB
  if (!clips || !fit) return { samples: x, peak, clips, fitted: false, out: peak }
  const g = Math.pow(10, (FIT_DB - peak) / 20)
  const y = new Float32Array(x.length)
  for (let i = 0; i < x.length; i++) y[i] = x[i] * g
  return { samples: y, peak, clips, fitted: true, out: peakDb(y) }
}

/** The detail tab a sound opens on: by the kind of its first layer (no layers: Notes). */
export function tabFor(sound) {
  const l = sound && Array.isArray(sound.layers) ? sound.layers[0] : null
  return (l && TAB_OF_KIND[l.kind]) || 'notes'
}

/** "C:\...\data\projects\outposts\exports\Coin.wav" -> "…\outposts\exports" (the folder, short). */
export function exportDir(path) {
  const p = String(path || '')
  const sep = p.includes('\\') ? '\\' : '/'
  const parts = p.split(/[\\/]/).filter(Boolean)
  parts.pop()
  if (!parts.length) return 'the exports folder'
  return parts.length > 2 ? `…${sep}${parts.slice(-2).join(sep)}` : parts.join(sep)
}

const avatarColor = (id) => {
  let h = 0
  for (const ch of String(id || '')) h = (h * 31 + ch.charCodeAt(0)) >>> 0
  return AVATAR[h % AVATAR.length]
}
const initials = (name) => {
  const w = String(name || '?').trim().split(/\s+/).filter(Boolean)
  return ((w[0] || '?')[0] + (w[1] ? w[1][0] : '')).toUpperCase()
}

// ------------------------------------------------------------------ dom helpers ----
let cssLinked = false
/** Link ./library.css once, unless the page already has it (the shell may link it itself). */
function ensureCss() {
  if (cssLinked || typeof document === 'undefined') return
  cssLinked = true
  if ([...document.querySelectorAll('link[rel="stylesheet"]')].some((l) => /\/library\.css(\?|$)/.test(l.href))) return
  const link = document.createElement('link')
  link.rel = 'stylesheet'
  link.href = new URL('./library.css', import.meta.url).href
  document.head.append(link)
}

function h(tag, props, ...kids) {
  const el = document.createElement(tag)
  for (const [k, v] of Object.entries(props || {})) {
    if (v == null || v === false) continue
    if (k === 'class') el.className = v
    else if (k === 'html') el.innerHTML = v
    else if (k === 'text') el.textContent = v
    else if (k === 'value') el.value = v
    else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2), v)
    else el.setAttribute(k, v === true ? '' : v)
  }
  for (const kid of kids.flat()) {
    if (kid == null || kid === false) continue
    el.append(kid instanceof Node ? kid : document.createTextNode(String(kid)))
  }
  return el
}
const glyph = (type) => `<svg viewBox="0 0 20 20" aria-hidden="true" focusable="false">${GLYPH[type] || GLYPH.blip}</svg>`

function tierInfo(kit, tier) {
  if (!tier) return null
  const T = (kit && kit.language && kit.language.TIERS) || TIER_FALLBACK
  const t = T[tier]
  if (!t) return null
  return { id: tier, name: TIER_UI[tier] || t.name, db: t.db }
}

const say = (ctx, message, opts = {}) => (typeof ctx.toast === 'function' ? ctx.toast(message, opts) : swToast(message, opts))

// ------------------------------------------------------------- shared state ----
// Uploads in flight and the sounds just added, shared by every mounted library.
const bus = typeof EventTarget === 'function' ? new EventTarget() : null
const emit = (type, detail) => { if (bus) bus.dispatchEvent(new CustomEvent(type, { detail })) }
const uploads = []          // { key, name, pid, state: 'waiting'|'uploading'|'saving'|'error', error }
const fresh = new Map()     // sound id -> time it was added (rows flash, then settle)
let uploadSeq = 0

function markFresh(id) {
  fresh.set(id, Date.now())
  emit('fresh', id)
}

// Lengths and thumbnails of sounds, keyed by project/id@updated (a saved sound never changes under one key).
const meta = new Map()      // key -> { duration, peaks, error }
const metaKey = (s) => `${s.project}/${s.id}@${s.updated || s.created || 'new'}`

// ---------------------------------------------------------- off-thread render ----
// A module Worker renders sounds that are not open (kit/sound.js renderSound, kit/wav.js
// for the audio files) and sends back the length and a thumbnail (or the samples, to audition).
let worker = null
let workerBroken = false
let reqSeq = 0
const pending = new Map()

function workerSource(origin) {
  const at = (p) => JSON.stringify(origin + p)
  return `import { renderSound } from ${at('/kit/sound.js')}
import { decodeWav, resample } from ${at('/kit/wav.js')}
const ORIGIN = ${JSON.stringify(origin)}
const enc = encodeURIComponent
const cache = new Map()
let held = 0
const BUDGET = 16000000
${peaksOf.toString()}
async function load(pid, file) {
  const k = pid + '/' + file
  const hit = cache.get(k)
  if (hit) { cache.delete(k); cache.set(k, hit); return hit }
  const res = await fetch(ORIGIN + '/data/projects/' + enc(pid) + '/' + file.split('/').map(enc).join('/'))
  if (!res.ok) throw new Error('Could not load ' + file)
  const d = decodeWav(new Uint8Array(await res.arrayBuffer()))
  const s = d.sampleRate === 44100 ? d.samples : resample(d.samples, d.sampleRate, 44100)
  cache.set(k, s)
  held += s.length
  while (held > BUDGET && cache.size > 1) { const [k0, v0] = cache.entries().next().value; cache.delete(k0); held -= v0.length }
  return s
}
self.onmessage = async (e) => {
  const { id, sound, want, buckets } = e.data
  try {
    const audio = new Map()
    for (const l of sound.layers || []) {
      if (l && l.kind === 'audio' && l.audio && l.audio.file && !audio.has(l.audio.file)) {
        try { audio.set(l.audio.file, await load(sound.project, l.audio.file)) } catch (err) { /* plays as silence */ }
      }
    }
    const r = renderSound(sound, { audio, cache: false })
    let top = 0
    for (let i = 0; i < r.mix.length; i++) { const v = r.mix[i] < 0 ? -r.mix[i] : r.mix[i]; if (v > top) top = v }
    const out = { id, duration: r.duration, peaks: peaksOf(r.mix, buckets), peak: top > 0 ? 20 * Math.log10(top) : -Infinity }
    if (want) { const copy = Float32Array.from(r.mix); out.samples = copy; self.postMessage(out, [copy.buffer]) }
    else self.postMessage(out)
  } catch (err) {
    self.postMessage({ id, error: String((err && err.message) || err) })
  }
}
`
}

function getWorker() {
  if (worker || workerBroken) return worker
  try {
    const url = URL.createObjectURL(new Blob([workerSource(location.origin)], { type: 'text/javascript' }))
    worker = new Worker(url, { type: 'module', name: 'library-render' })
    worker.onmessage = (e) => {
      const p = pending.get(e.data && e.data.id)
      if (p) { pending.delete(e.data.id); p.resolve(e.data) }
    }
    worker.onerror = (e) => {
      if (e && e.preventDefault) e.preventDefault()
      workerBroken = true
      try { worker.terminate() } catch { /* gone */ }
      worker = null
      for (const p of pending.values()) p.reject(new Error('The library renderer stopped.'))
      pending.clear()
    }
  } catch {
    workerBroken = true
    worker = null
  }
  return worker
}

/** Render a sound that may not be open: { duration, peaks, peak (dBFS), samples?, error? }. Never throws. */
async function renderOff(ctx, sound, { want = false, buckets = BUCKETS, exact = false } = {}) {
  const w = getWorker()
  if (w) {
    try {
      return await new Promise((resolve, reject) => {
        const id = ++reqSeq
        pending.set(id, { resolve, reject })
        w.postMessage({ id, sound, want, buckets })
      })
    } catch { /* fall back to this thread */ }
  }
  try {
    if (want || exact) await ctx.store.ensureAudio(sound)
    const r = ctx.kit.sound.renderSound(sound, { audio: (f) => ctx.store.getAudio(sound.project, f) })
    return { duration: r.duration, peaks: peaksOf(r.mix, buckets), peak: peakDb(r.mix), samples: want ? r.mix : undefined }
  } catch (e) {
    return { error: e.message }
  }
}

// One thumbnail at a time, in the background.
const queue = []
const queued = new Set()
let pumping = false
function wantMeta(ctx, sound) {
  const k = metaKey(sound)
  if (meta.has(k) || queued.has(k)) return
  queued.add(k)
  queue.push({ k, sound, ctx })
  pump()
}
async function pump() {
  if (pumping) return
  pumping = true
  while (queue.length) {
    const job = queue.shift()
    const r = await renderOff(job.ctx, job.sound)
    meta.set(job.k, { duration: r.duration, peaks: r.peaks, error: r.error })
    queued.delete(job.k)
    emit('meta', job.k)
    await sleep(workerBroken ? 30 : 0)
  }
  pumping = false
}

// ------------------------------------------------------------------- dialogs ----
let dlgSeq = 0

/**
 * A modal dialog in the Outposts look. opts: { title, sub, cls, body (Node), onCancel() }.
 * -> { el, body, foot, close(), setBusy(bool), setError(text) }.
 */
function openDialog(opts) {
  ensureCss()
  const id = `lib-dlg-${++dlgSeq}`
  const dlg = h('dialog', { class: `lib-dlg${opts.cls ? ` ${opts.cls}` : ''}`, 'aria-labelledby': `${id}-t` })
  const x = h('button', { class: 'lib-dlg-x', type: 'button', 'aria-label': 'Close', html: icon('close') })
  const head = h('header', { class: 'lib-dlg-head' },
    h('div', { class: 'lib-dlg-titles' },
      h('h2', { id: `${id}-t`, text: opts.title }),
      opts.sub ? h('p', { class: 'lib-dlg-sub', text: opts.sub }) : null),
    x)
  const body = h('div', { class: 'lib-dlg-body' })
  if (opts.body) body.append(opts.body)
  const err = h('p', { class: 'lib-dlg-err', role: 'alert', hidden: true })
  const foot = h('footer', { class: 'lib-dlg-foot' })
  const card = h('div', { class: 'lib-dlg-card' }, head, body, err, foot)
  dlg.append(card)
  document.body.append(dlg)
  let busy = false
  let closed = false
  const cancel = () => { if (!busy && !closed && opts.onCancel) opts.onCancel() }
  dlg.addEventListener('cancel', (e) => { e.preventDefault(); cancel() })
  dlg.addEventListener('pointerdown', (e) => { if (e.target === dlg) cancel() })
  // Typing in a dialog must never reach the editor's shortcuts (Space plays, Delete cuts).
  dlg.addEventListener('keydown', (e) => { if (e.key !== 'Escape') e.stopPropagation() })
  x.addEventListener('click', cancel)
  closePopovers()
  dlg.showModal()
  const api = {
    el: dlg, body, foot,
    close() {
      if (closed) return
      closed = true
      if (reduced()) { dlg.close(); dlg.remove(); return }
      dlg.classList.add('is-closing')
      setTimeout(() => { dlg.close(); dlg.remove() }, 150)
    },
    setBusy(b) { busy = Boolean(b); dlg.classList.toggle('is-busy', busy); x.disabled = busy },
    setError(text) { err.textContent = text || ''; err.hidden = !text },
    get closed() { return closed },
  }
  return api
}

/** A key with a spinner while `fn` runs. */
async function withSpin(btn, label, fn) {
  const old = btn.innerHTML
  btn.disabled = true
  btn.classList.add('is-spinning')
  btn.innerHTML = `<span class="lib-spin" aria-hidden="true"></span><span>${esc(label)}</span>`
  try { return await fn() } finally {
    btn.disabled = false
    btn.classList.remove('is-spinning')
    btn.innerHTML = old
  }
}

// ------------------------------------------------------------- unsaved guard ----
let guardOpen = null

/**
 * When the open sound has unsaved changes, ask: Save / Don't save / Cancel.
 * Resolves true when it is fine to move on (saved, discarded, or nothing to save).
 */
export function confirmLeave(ctx) {
  const { store } = ctx
  const st = store.get()
  if (!st.sound || !st.dirty) return Promise.resolve(true)
  if (guardOpen) return guardOpen
  guardOpen = new Promise((resolve) => {
    const name = st.sound.name || 'this sound'
    const d = openDialog({
      title: `Save changes to “${name}”?`,
      body: h('p', { class: 'lib-guard-txt', text: 'You changed this sound since it was last saved. If you don\'t save, those changes are lost.' }),
      cls: 'lib-dlg-guard',
      onCancel: () => done(false),
    })
    const cancel = button({ label: 'Cancel', onClick: () => done(false) })
    const discard = button({ label: 'Don\'t save', kind: 'danger', onClick: () => done(true) })
    const save = button({ label: 'Save', kind: 'gold', icon: 'check', onClick: async () => {
      d.setBusy(true)
      try {
        await withSpin(save, 'Saving', () => store.save())
        d.setBusy(false)
        done(true)
      } catch (e) {
        d.setBusy(false)
        d.setError(`Could not save: ${e.message}`)
      }
    } })
    d.foot.append(cancel, h('span', { class: 'lib-grow' }), discard, save)
    save.autofocus = true
    save.focus()
    function done(ok) {
      d.close()
      guardOpen = null
      resolve(ok)
    }
  })
  return guardOpen
}

// --------------------------------------------------------------- sound actions ----
const listed = (store, id) => store.get().sounds.find((s) => s.id === id) || null
const currentPid = (store) => (store.get().project ? store.get().project.id : null)

function allNames(store) {
  const st = store.get()
  const names = st.sounds.map((s) => s.name)
  if (st.sound) names.push(st.sound.name)
  return names
}

/** Put a saved sound at the top of the list (the server's order: newest first). */
function putListed(store, saved) {
  const st = store.get()
  if (!st.project || saved.project !== st.project.id) return
  store.set({ sounds: [saved, ...st.sounds.filter((s) => s.id !== saved.id)] })
  bumpCount(store)
}

/** Keep the open project's sound count in the project list honest. */
function bumpCount(store) {
  const st = store.get()
  if (!st.project || !Array.isArray(st.projects)) return
  const n = st.sounds.length
  const p = st.projects.find((x) => x.id === st.project.id)
  if (p && p.soundCount !== n) store.set({ projects: st.projects.map((x) => (x.id === st.project.id ? { ...x, soundCount: n } : x)) })
}

/**
 * Open a sound (guarded: Save / Don't save / Cancel first when the open one is dirty), then
 * load its audio files. opts.tab sets the detail tab ('notes' | 'generate' | 'effects'); without it
 * the tab follows the sound's first layer (generator: Generate, audio file: Effects, notes: Notes),
 * so an upload never opens on an empty Generate tab left over from the last sound.
 */
export async function openSound(ctx, sound, opts = {}) {
  const { store } = ctx
  if (!sound) return false
  if (store.get().soundId === sound.id) {
    if (opts.tab) store.set({ detailTab: opts.tab })
    return true
  }
  if (!(await confirmLeave(ctx))) return false
  store.openSound(sound)
  const patch = { fxTarget: 'master', fxRegion: null, detailTab: opts.tab || tabFor(sound) }
  if (opts.layerId) patch.layerId = opts.layerId
  store.set(patch)
  store.ensureAudio(store.get().sound).catch((e) => say(ctx, `Could not load its audio: ${e.message}`, { kind: 'error' }))
  return true
}

/** Save a brand-new sound, list it, flash it, and (opts.open) open it. */
async function addSound(ctx, sound, opts = {}) {
  const saved = await ctx.api.saveSound(sound)
  putListed(ctx.store, saved)
  markFresh(saved.id)
  if (opts.open !== false) await openSound(ctx, saved, opts)
  return saved
}

/** Change a sound that may be open: through store.edit when it is (undoable), else saved straight away. */
async function changeSound(ctx, id, label, change) {
  const { store, api } = ctx
  const st = store.get()
  if (st.soundId === id && st.sound) {
    const wasDirty = st.dirty
    const ok = store.edit(label, change)
    if (!ok) throw new Error(store.get().error || 'That change could not be made.')
    if (!wasDirty && listed(store, id)) await store.save()
    return store.get().sound
  }
  const s = listed(store, id)
  if (!s) throw new Error('That sound is no longer in the library.')
  const draft = structuredClone(s)
  change(draft)
  const saved = await api.saveSound(draft)
  putListed(store, saved)
  return saved
}

export async function renameSound(ctx, id, name) {
  const clean = String(name || '').trim().slice(0, 120)
  const st = ctx.store.get()
  const cur = st.soundId === id && st.sound ? st.sound : listed(ctx.store, id)
  if (!cur || !clean || clean === cur.name) return cur
  return changeSound(ctx, id, 'Rename sound', (d) => { d.name = clean })
}

export async function assignSlot(ctx, id, slotId) {
  const st = ctx.store.get()
  const slot = slotId ? ((st.project && st.project.slots) || []).find((s) => s.id === slotId) : null
  return changeSound(ctx, id, slot ? `Assign to ${slot.name}` : 'Remove from slot', (d) => {
    d.slot = slot ? slot.id : null
    if (slot) d.tier = slot.tier || null
  })
}

export async function duplicateSound(ctx, id) {
  const { store, kit } = ctx
  const st = store.get()
  const src = st.soundId === id && st.sound ? st.sound : listed(store, id)
  if (!src) throw new Error('That sound is no longer in the library.')
  const copy = structuredClone(src)
  copy.id = kit.sound.newId('s')
  copy.name = uniqueName(`${src.name} copy`, allNames(store))
  copy.from = src.id
  delete copy.created
  delete copy.updated
  const saved = await addSound(ctx, copy, { open: false })
  say(ctx, `Made a copy: ${saved.name}`, { kind: 'ok' })
  return saved
}

/** Move a sound to the project's trash, with an Undo toast that saves it back. */
export async function trashSound(ctx, id) {
  const { store, api } = ctx
  const st = store.get()
  const wasOpen = st.soundId === id
  const working = wasOpen ? st.sound : null
  const wasDirty = wasOpen && st.dirty
  const saved = listed(store, id)
  if (!saved) {
    // Open but never saved: close it; Undo opens it again.
    if (!working) return
    store.openSound(null)
    say(ctx, `Closed “${working.name}” without saving`, {
      action: 'Undo',
      onAction: () => { store.openSound(working); store.set({ dirty: true }); store.ensureAudio(working).catch(() => {}) },
    })
    return
  }
  await store.trash(id)
  bumpCount(store)
  say(ctx, `Moved “${saved.name}” to the trash`, {
    action: 'Undo',
    onAction: async () => {
      try {
        const back = await api.saveSound(saved)
        putListed(store, back)
        markFresh(back.id)
        if (wasOpen && !store.get().sound) {
          store.openSound(working && working.id === back.id ? { ...working, created: back.created, updated: back.updated } : back)
          if (wasDirty) store.set({ dirty: true })
          store.ensureAudio(store.get().sound).catch(() => {})
        }
      } catch (e) {
        say(ctx, `Could not bring it back: ${e.message}`, { kind: 'error' })
      }
    },
  })
}

// ----------------------------------------------------------------- new sounds ----
function soundIn(ctx, name, layers, extra = {}) {
  const { store, kit } = ctx
  const pid = currentPid(store)
  if (!pid) throw new Error('Open a project first.')
  const s = kit.sound.newSound({ name: uniqueName(name, allNames(store)), project: pid })
  if (layers) s.layers = layers
  return Object.assign(s, extra)
}

/**
 * 'gen' (the Generate dialog) | 'notes' | 'empty' (a blank sound) | 'upload' (opens the file picker).
 * A blank sound opens on opts.tab, or on the Notes tab.
 */
export async function openNewSound(ctx, kind, opts = {}) {
  try {
    if (kind === 'gen') return openGenerator(ctx)
    if (kind === 'upload') return pickFiles(ctx)
    const s = soundIn(ctx, 'New sound')
    return await addSound(ctx, s, { tab: opts.tab || 'notes' })
  } catch (e) {
    say(ctx, e.message, { kind: 'error' })
    return null
  }
}

function pickFiles(ctx) {
  const input = h('input', { type: 'file', multiple: true, accept: ACCEPT, hidden: true })
  input.addEventListener('change', () => {
    const files = [...(input.files || [])]
    input.remove()
    if (files.length) uploadFiles(ctx, files)
  })
  document.body.append(input)
  input.click()
}

/**
 * The key a new generator sound snaps to: the open project's key, unless 'Snap to key' was turned off
 * in the Generate panel (localStorage sw.gen.snap, which that panel writes). null = no snapping.
 */
function genKey(ctx) {
  const p = ctx.store.get().project
  const key = p && Array.isArray(p.key) && p.key.length ? p.key : null
  if (!key || !ctx.kit.gen || typeof ctx.kit.gen.snapToKey !== 'function') return null
  let on = true
  try { const v = localStorage.getItem('sw.gen.snap'); on = v == null ? true : JSON.parse(v) !== false } catch { on = true }
  return on ? key : null
}

/**
 * The Generate dialog: 12 kinds, a random example plays on each pick, Create makes exactly the
 * example last heard (snapped to the project's key when it has one).
 */
export function openGenerator(ctx) {
  const { kit, audio } = ctx
  const G = (kit.gen && kit.gen.GENERATORS) || {}
  const types = Object.keys(G)
  if (!types.length) { say(ctx, 'The generators are not loaded.', { kind: 'error' }); return Promise.resolve(null) }
  return new Promise((resolve) => {
    let type = null
    let seed = 1
    let params = null         // the example last heard: Create saves these
    let creating = false      // set from the first Create until the dialog has closed
    const key = genKey(ctx)
    const grid = h('div', { class: 'lib-gen-grid', role: 'radiogroup', 'aria-label': 'Kind of sound' })
    const what = h('p', { class: 'lib-gen-what', text: 'Pick a kind of sound to hear an example. Each try is a new one.' })
    const tiles = types.map((t, i) => {
      const b = h('button', {
        class: 'lib-gen-tile', type: 'button', role: 'radio', 'aria-checked': 'false', tabindex: i === 0 ? '0' : '-1',
        style: `--face:${GLYPH_FACE[t] || '#ffdb96'}`, 'data-type': t,
        html: `<span class="lib-gen-glyph">${glyph(t)}</span><b>${esc(G[t].name)}</b>`,
      })
      b.addEventListener('click', () => choose(t, true))
      b.addEventListener('dblclick', () => { if (!creating) create() })
      grid.append(b)
      return b
    })
    grid.addEventListener('keydown', (e) => {
      if (creating) { e.preventDefault(); return }
      const i = types.indexOf(type ?? types[0])
      const cols = 4
      const step = { ArrowRight: 1, ArrowLeft: -1, ArrowDown: cols, ArrowUp: -cols }[e.key]
      if (step != null) {
        e.preventDefault()
        const j = clamp(i + step, 0, types.length - 1)
        choose(types[j], true)
        tiles[j].focus()
      } else if (e.key === 'Enter' && type) { e.preventDefault(); create() }
    })
    const d = openDialog({
      title: 'Generate a sound',
      sub: key
        ? 'A synth builds it, in this game\'s key. You can shape every part after.'
        : 'No samples, no recording: a synth builds it. You can shape every part after.',
      cls: 'lib-dlg-gen',
      body: h('div', {}, grid, what),
      onCancel: () => finish(null),
    })
    const again = button({ label: 'Another one', icon: 'dice', title: 'A new random take on this kind\n(R)', onClick: () => { if (type) choose(type, true) } })
    const make = button({ label: 'Create sound', kind: 'gold', icon: 'plus', onClick: () => create() })
    const cancelBtn = button({ label: 'Cancel', onClick: () => { if (!creating) finish(null) } })
    again.disabled = true
    make.disabled = true
    d.foot.append(cancelBtn, h('span', { class: 'lib-grow' }), again, make)
    d.el.addEventListener('keydown', (e) => {
      if ((e.key === 'r' || e.key === 'R') && type && !e.ctrlKey && !e.metaKey) { e.preventDefault(); choose(type, true) }
    })
    tiles[0].focus()

    function choose(t, play) {
      if (creating) return
      type = t
      seed = 1 + Math.floor(Math.random() * 99998)
      tiles.forEach((b) => b.setAttribute('aria-checked', String(b.dataset.type === t)))
      tiles.forEach((b) => { b.tabIndex = b.dataset.type === t ? 0 : -1 })
      what.innerHTML = `<b>${esc(G[t].name)}.</b> ${esc(G[t].what)}`
      again.disabled = false
      try {
        const p = kit.gen.randomize(t, seed)
        params = key ? kit.gen.snapToKey(p, key) : p
      } catch (e) {
        params = null
        make.disabled = true
        what.textContent = `This one would not work: ${e.message}`
        return
      }
      make.disabled = false
      if (!play) return
      try {
        const samples = kit.gen.generate({ type: t, params, seed })
        const tile = tiles[types.indexOf(t)]
        tile.classList.remove('is-ping')
        void tile.offsetWidth
        tile.classList.add('is-ping')
        audio.play(samples, { label: `${G[t].name} (example)` })
      } catch (e) {
        what.textContent = `This one would not play: ${e.message}`
      }
    }
    async function create() {
      if (!type || !params || creating) return
      creating = true
      d.setBusy(true)
      cancelBtn.disabled = true
      again.disabled = true
      try {
        const layer = kit.sound.newLayer('gen', { gen: { type, params: { ...params }, seed } })
        const s = soundIn(ctx, G[type].name, [layer])
        const saved = await withSpin(make, 'Creating', () => addSound(ctx, s, { open: false }))
        // Made: the dialog stays busy (keys off, tiles ignored) until it has closed.
        make.disabled = true
        finish(saved)
        await openSound(ctx, saved, { tab: 'generate', layerId: layer.id })
      } catch (e) {
        creating = false
        d.setBusy(false)
        cancelBtn.disabled = false
        again.disabled = false
        d.setError(e.message)
      }
    }
    function finish(v) {
      audio.stop()
      d.close()
      resolve(v)
    }
  })
}

// ------------------------------------------------------------------- upload ----
function emitUploads() { emit('uploads', null) }
function dropUpload(job) {
  const i = uploads.indexOf(job)
  if (i >= 0) uploads.splice(i, 1)
  emitUploads()
}

/** A new sound holding one uploaded file as an audio layer (a file over 60 s gets a Trim step to its first minute). */
function audioSound(ctx, info) {
  const { kit } = ctx
  const layer = kit.sound.newLayer('audio', { audio: { file: info.file, name: info.name, duration: info.duration } })
  if (info.duration > LONG_UPLOAD) {
    layer.fx = [{ id: kit.sound.newId('o'), type: 'trim', on: true, from: 0, to: LONG_UPLOAD, params: kit.fx ? kit.fx.defaults('trim') : {} }]
  }
  return soundIn(ctx, stripExt(info.name) || 'Sound', [layer])
}

/**
 * Upload sound files: each becomes a new sound with one audio layer named after the file, saved
 * to the open project and listed. The first one opens (opts.open, default true). Never throws.
 */
export async function uploadFiles(ctx, fileList, opts = {}) {
  const { store, api } = ctx
  const files = [...(fileList || [])]
  const pid = currentPid(store)
  if (!files.length) return []
  if (!pid) { say(ctx, 'Open a project first.', { kind: 'error' }); return [] }
  const jobs = files.map((file) => ({ key: `u${++uploadSeq}`, name: file.name || 'sound', pid, file, state: 'waiting', error: '' }))
  for (const j of jobs) {
    const why = fileProblem(j.file)
    if (why) { j.state = 'error'; j.error = why }
  }
  uploads.push(...jobs)
  emitUploads()
  const made = []
  const long = []
  let opened = opts.open === false
  for (const j of jobs) {
    if (j.state === 'error') continue
    j.state = 'uploading'
    emitUploads()
    try {
      const info = await api.uploadAudio(pid, j.file)
      j.state = 'saving'
      emitUploads()
      if (currentPid(store) !== pid) throw new Error('The project changed before it was added.')
      const sound = audioSound(ctx, info)
      if (info.duration > LONG_UPLOAD) long.push(sound.name)
      const saved = await api.saveSound(sound)
      putListed(store, saved)
      markFresh(saved.id)
      made.push(saved)
      dropUpload(j)
      if (!opened && currentPid(store) === pid) {
        opened = true
        openSound(ctx, saved, { tab: 'effects' })
      }
    } catch (e) {
      j.state = 'error'
      j.error = e.message
      emitUploads()
    }
  }
  const failed = jobs.filter((j) => j.state === 'error')
  for (const j of failed) setTimeout(() => dropUpload(j), 9000)
  if (made.length) say(ctx, made.length === 1 ? `Added “${made[0].name}”` : `Added ${made.length} sounds`, { kind: 'ok' })
  if (long.length) say(ctx, `${long.length === 1 ? `“${long[0]}” is` : `${long.length} files are`} over a minute, so only the first minute is kept. Change the Trim step to keep a different part.`, { duration: 9000 })
  if (failed.length === 1) say(ctx, `${failed[0].name}: ${failed[0].error}`, { kind: 'error', duration: 8000 })
  else if (failed.length > 1) say(ctx, `${failed.length} files could not be added. Hover them in the library to see why.`, { kind: 'error', duration: 8000 })
  return made
}

// ------------------------------------------------------------------- export ----
function lastFormat() {
  try { const f = localStorage.getItem('sw.exportFormat'); return FORMATS.some(([v]) => v === f) ? f : 'wav' } catch { return 'wav' }
}
function rememberFormat(f) { try { localStorage.setItem('sw.exportFormat', f) } catch { /* private mode */ } }

/** The samples to export for a sound: what you hear (its working copy when open), leveled or not. */
async function exportSamples(ctx, sound, level) {
  const { store, kit } = ctx
  const st = store.get()
  const s = st.soundId === sound.id && st.sound ? st.sound : sound
  let mix
  if (level && s === st.sound) {
    const r = store.render()
    if (!r) throw new Error('Nothing is open.')
    if (r.error) throw new Error(r.error)
    mix = r.mix
  } else {
    await store.ensureAudio(s)
    const doc = level || !s.tier ? s : { ...s, tier: null }
    mix = kit.sound.renderSound(doc, { audio: (f) => store.getAudio(s.project, f) }).mix
  }
  if (!mix || !mix.length) throw new Error('This sound has nothing in it yet. Add a layer first.')
  return mix
}

/**
 * Export one sound: file name, WAV / MP3 / OGG, and (when it has a loudness tier) "Level to its
 * slot's loudness". When what would be written peaks above -0.1 dB it says so and, unless he turns
 * it off, turns it down to a -1 dB peak. Renders it, sends the WAV to the server, and shows
 * "Exported <file> to <folder>" (or "Replaced …") with "Show in folder". Resolves the server's
 * { path, name, replaced, ... }, or null when cancelled.
 */
export function openExport(ctx, opts = {}) {
  const { store, audio, api, kit } = ctx
  const st = store.get()
  const sound = opts.sound ? (st.soundId === opts.sound.id && st.sound ? st.sound : opts.sound) : st.sound
  if (!sound) { say(ctx, 'Open a sound to export it.', { kind: 'error' }); return Promise.resolve(null) }
  return new Promise((resolve) => {
    let format = lastFormat()
    const tier = tierInfo(kit, sound.tier)
    let level = Boolean(tier)
    let fit = true
    let samples = null       // the render, leveled or not
    let ready = null         // fitForExport(samples, fit): exactly what is played, drawn and written
    let renderErr = ''
    let seq = 0

    const nameIn = h('input', { class: 'lib-field', type: 'text', value: sound.name, maxlength: '80', spellcheck: 'false', 'aria-label': 'File name' })
    const ext = h('span', { class: 'lib-ext', text: `.${format}` })
    const fmt = segmented({ options: FORMATS, value: format, ariaLabel: 'Format', onChange: (v) => { format = v; rememberFormat(v); paint() } })
    const fmtWhat = h('p', { class: 'lib-hint' })
    let lv = null
    let lvRow = null
    if (tier) {
      lv = toggle({ label: 'Level to its slot\'s loudness', value: level, onChange: (v) => { level = v; refresh() } })
      lvRow = h('div', { class: 'lib-dlg-row lib-level' }, lv.el,
        h('p', { class: 'lib-hint', text: `${tier.name}: as loud as the other ${tier.name.toLowerCase()} sounds (${tier.db} dB). Off exports the raw mix, for a game that sets its own volumes.` }))
    }
    const wave = h('div', { class: 'lib-xp-wave', html: '<svg viewBox="0 0 320 40" preserveAspectRatio="none" aria-hidden="true"><path/></svg><span class="lib-xp-ph"></span>' })
    const playBtn = button({ label: 'Play', icon: 'play', size: 'sm', onClick: () => play() })
    const facts = h('p', { class: 'lib-xp-facts' })
    const clip = clipWarning({ label: 'Turn it down to fit (-1 dB peak)', onChange: (v) => { fit = v; settle() } })
    const body = h('div', { class: 'lib-xp' },
      h('div', { class: 'lib-xp-preview' }, playBtn, wave),
      facts,
      clip.el,
      h('label', { class: 'lib-dlg-label', text: 'File name' }),
      h('div', { class: 'lib-namebox' }, nameIn, ext),
      h('span', { class: 'lib-dlg-label', text: 'Format' }),
      h('div', { class: 'lib-dlg-row' }, fmt.el), fmtWhat,
      lvRow)
    const d = openDialog({ title: 'Export sound', sub: `“${sound.name}” as a file your game can load.`, cls: 'lib-dlg-export', body, onCancel: () => finish(null) })
    const go = button({ label: 'Export', kind: 'gold', icon: 'download', onClick: () => run() })
    d.foot.append(button({ label: 'Cancel', onClick: () => finish(null) }), h('span', { class: 'lib-grow' }), go)
    nameIn.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); run() } })
    nameIn.addEventListener('input', () => { go.disabled = !nameIn.value.trim() || Boolean(renderErr) })
    nameIn.focus()
    nameIn.select()

    function paint() {
      ext.textContent = `.${format}`
      fmtWhat.textContent = FORMAT_WHAT[format]
      if (renderErr) { facts.textContent = ''; clip.show(null); return }
      if (!ready) { facts.textContent = 'Getting it ready…'; clip.show(null); return }
      const dur = ready.samples.length / SR
      facts.innerHTML = `<span><b>${esc(fmtLen(dur))}</b> long</span><span>peak <b>${esc(fmtPeak(ready.out))}</b></span><span>about <b>${esc(fmtBytes(exportSize(dur, format)))}</b></span>`
      clip.show(ready.clips ? {
        title: `This would clip (peak ${fmtPeak(ready.peak)})`,
        fit,
        onHint: `It is written ${(ready.peak - FIT_DB).toFixed(1)} dB quieter, so nothing is cut off.`,
        offHint: CLIP_OFF_HINT,
      } : null)
    }
    /** The render, turned down or not: what the preview draws, Play plays and Export writes. */
    function settle() {
      ready = samples ? fitForExport(samples, fit) : null
      wave.querySelector('path').setAttribute('d', ready ? wavePath(peaksOf(ready.samples, PREVIEW_BUCKETS), 320, 40) : '')
      paint()
    }
    async function refresh() {
      const my = ++seq
      samples = null
      ready = null
      renderErr = ''
      d.setError('')
      wave.classList.add('is-loading')
      paint()
      try {
        const x = await exportSamples(ctx, sound, level)
        if (my !== seq) return
        samples = x
      } catch (e) {
        if (my !== seq) return
        renderErr = e.message
        d.setError(e.message)
      }
      wave.classList.remove('is-loading')
      go.disabled = Boolean(renderErr) || !nameIn.value.trim()
      playBtn.disabled = !samples
      settle()
    }
    function play() {
      if (!ready) return
      if (audio.playing) { audio.stop(); return }
      const ph = wave.querySelector('.lib-xp-ph')
      const dur = ready.samples.length / SR
      audio.play(ready.samples, {
        label: sound.name,
        onTick: (t) => { ph.style.setProperty('--p', String(t / dur)); ph.classList.add('is-on') },
        onEnd: () => ph.classList.remove('is-on'),
      })
    }
    let exporting = false
    async function run() {
      const name = nameIn.value.trim()
      if (!name || !ready || exporting) return
      exporting = true
      const out = ready.samples
      d.setBusy(true)
      d.setError('')
      try {
        const res = await withSpin(go, 'Exporting', async () => {
          const bytes = kit.wav.encodeWav(out, SR)
          return api.exportSound(sound.project, name, bytes, format)
        })
        go.disabled = true // written: the dialog stays busy until it has closed
        finish(res)
        sayExported(ctx, res)
      } catch (e) {
        exporting = false
        d.setBusy(false)
        d.setError(`Could not export: ${e.message}`)
      }
    }
    function finish(v) {
      audio.stop()
      d.close()
      resolve(v)
    }
    paint()
    refresh()
  })
}

/** The "This would clip" row of the export dialogs: what is wrong, the turn-down switch (on), what it does. */
function clipWarning({ label, onChange }) {
  const sw = toggle({ label, value: true, size: 'sm', onChange: (v) => onChange(v) })
  const title = h('p', { class: 'lib-clip-t' })
  const hint = h('p', { class: 'lib-hint lib-clip-hint' })
  const el = h('div', { class: 'lib-clip', role: 'status', hidden: true },
    h('span', { class: 'lib-clip-ic', 'aria-hidden': 'true', html: icon('warn') }),
    h('div', { class: 'lib-clip-body' }, title, sw.el, hint))
  return {
    el,
    toggle: sw,
    /** info: { title, fit, onHint, offHint } or null to hide the row. */
    show(info) {
      el.hidden = !info
      if (!info) return
      title.textContent = info.title
      el.classList.toggle('is-off', !info.fit)
      hint.textContent = info.fit ? info.onHint : info.offHint
    },
  }
}

const CLIP_OFF_HINT = 'Written as is, its loudest parts are cut off flat, and that crackles.'

function toastExport(ctx, message, path) {
  say(ctx, message, {
    kind: 'ok',
    action: 'Show in folder',
    duration: 8000,
    onAction: () => ctx.api.reveal(path).catch((e) => say(ctx, e.message, { kind: 'error' })),
  })
}

/** "Exported Coin.wav to …\outposts\exports", or "Replaced Coin.wav in …" when it overwrote an earlier export. */
function sayExported(ctx, res) {
  const name = res.name || String(res.path || '').split(/[\\/]/).pop() || 'the file'
  const dir = exportDir(res.path)
  toastExport(ctx, res.replaced ? `Replaced ${name} in ${dir}` : `Exported ${name} to ${dir}`, res.path)
}

/** The batch version: "Exported 5 sounds to …\exports (2 replaced)". */
function sayExportedMany(ctx, oks) {
  if (!oks.length) return
  if (oks.length === 1) { sayExported(ctx, oks[0]); return }
  const last = oks[oks.length - 1]
  const dir = exportDir(last.path)
  const rep = oks.filter((r) => r.replaced).length
  const msg = rep === oks.length
    ? `Replaced ${oks.length} sounds in ${dir}`
    : `Exported ${oks.length} sounds to ${dir}${rep ? ` (${rep} replaced)` : ''}`
  toastExport(ctx, msg, last.path)
}

/**
 * Export many sounds at once (the same format and leveling for each), with a progress list.
 * While the dialog is open each sound's peak is measured; any that would clip are marked, and
 * "Turn down any that would clip" (on) writes those at a -1 dB peak.
 * Resolves [{ id, name, path?, replaced?, fitted?, error? }] (empty when cancelled before it started).
 */
export function exportAll(ctx, sounds) {
  const { store, api, kit } = ctx
  const list = (sounds || []).filter(Boolean)
  if (!list.length) { say(ctx, 'There are no sounds to export.', { kind: 'error' }); return Promise.resolve([]) }
  return new Promise((resolve) => {
    let format = lastFormat()
    let level = true
    let fit = true
    let running = false
    let finished = false
    let stop = false
    let scanSeq = 0
    const peaks = list.map(() => null)   // dB peak of what each would write before turning down (null: not measured yet)
    const results = []
    const anyTier = list.some((s) => tierInfo(kit, s.tier))
    const docOf = (s) => { const st = store.get(); return st.soundId === s.id && st.sound ? st.sound : s }
    const anySlot = list.some((s) => docOf(s).slot)
    let naming = 'name'
    // File names: the sound's name, or its slot id ("checkin.ogg"), so exports drop straight into a game's sound folder.
    const nameAll = () => batchNames(list.map((s) => {
      const d = docOf(s)
      return (naming === 'slot' && d.slot ? d.slot : d.name) || 'sound'
    }))
    let names = nameAll()
    const fmt = segmented({ options: FORMATS, value: format, ariaLabel: 'Format', onChange: (v) => { format = v; rememberFormat(v); paintExt() } })
    const lv = anyTier ? toggle({ label: 'Level each to its slot\'s loudness', value: level, onChange: (v) => { level = v; scan() } }) : null
    const clip = clipWarning({ label: 'Turn down any that would clip (-1 dB peak)', onChange: (v) => { fit = v; paintClip() } })
    const nameSeg = anySlot ? segmented({ options: [['name', 'Sound name'], ['slot', 'Slot id']], value: naming, ariaLabel: 'File names', onChange: (v) => { naming = v; names = nameAll(); paintExt() } }) : null
    const bar = h('div', { class: 'lib-xa-bar', html: '<span></span>' })
    const count = h('p', { class: 'lib-xa-count', text: `${plural(list.length, 'sound')} ready` })
    const rows = list.map((s, i) => h('li', { class: 'lib-xa-row', 'data-state': 'wait' },
      h('span', { class: 'lib-xa-ic', 'aria-hidden': 'true' }),
      h('span', { class: 'lib-xa-name', text: docOf(s).name }),
      h('span', { class: 'lib-xa-note', text: `${names[i]}.${format}` })))
    const ul = h('ul', { class: 'lib-xa-list' }, rows)
    const body = h('div', { class: 'lib-xa' },
      h('span', { class: 'lib-dlg-label', text: 'Format' }),
      h('div', { class: 'lib-dlg-row' }, fmt.el, lv ? lv.el : null),
      clip.el,
      nameSeg ? h('span', { class: 'lib-dlg-label', text: 'File names' }) : null,
      nameSeg ? h('div', { class: 'lib-dlg-row' }, nameSeg.el, h('p', { class: 'lib-hint lib-xa-namehint', text: 'Slot ids match the names your game code uses.' })) : null,
      h('div', { class: 'lib-xa-head' }, count, bar),
      ul)
    const d = openDialog({ title: `Export ${plural(list.length, 'sound')}`, sub: 'Each one is saved in the game\'s exports folder.', cls: 'lib-dlg-xa', body, onCancel: () => cancel() })
    const cancelBtn = button({ label: 'Cancel', onClick: () => cancel() })
    const go = button({ label: 'Export all', kind: 'gold', icon: 'download', onClick: () => run() })
    const showBtn = button({ label: 'Show in folder', icon: 'folder', onClick: () => {
      const last = [...results].reverse().find((r) => r.path)
      if (last) api.reveal(last.path).catch((e) => say(ctx, e.message, { kind: 'error' }))
    } })
    showBtn.hidden = true
    d.foot.append(cancelBtn, h('span', { class: 'lib-grow' }), showBtn, go)
    go.focus()

    function paintExt() { rows.forEach((r, i) => { if (r.dataset.state === 'wait') r.querySelector('.lib-xa-note').textContent = `${names[i]}.${format}` }) }
    function setRow(i, state, note) {
      const r = rows[i]
      r.dataset.state = state
      r.querySelector('.lib-xa-ic').innerHTML = state === 'done' ? icon('check') : state === 'fail' ? icon('warn') : state === 'run' ? '<span class="lib-spin"></span>' : ''
      const n = r.querySelector('.lib-xa-note')
      n.textContent = note
      if (state === 'fail') tooltip(n, note)
      if (state === 'run') r.scrollIntoView({ block: 'nearest' })
    }
    /** The peak (dB) one sound would be written at with this leveling, before any turning down. */
    async function peakOf(s, lvl) {
      const st = store.get()
      if (st.soundId === s.id && st.sound) {
        try { return peakDb(await exportSamples(ctx, s, lvl)) } catch { return null }
      }
      const r = await renderOff(ctx, lvl || !s.tier ? s : { ...s, tier: null }, { exact: true, buckets: 1 })
      return r && !r.error && typeof r.peak === 'number' ? r.peak : null
    }
    /** Measure every sound (off the main thread), marking the ones that would clip as they come in. */
    async function scan() {
      const my = ++scanSeq
      peaks.fill(null)
      paintClip()
      for (let i = 0; i < list.length; i++) {
        if (my !== scanSeq || running || d.closed) return
        const pk = await peakOf(list[i], level)
        if (my !== scanSeq || running || d.closed) return
        peaks[i] = pk
        paintClip()
      }
    }
    function paintClip() {
      const hot = []
      peaks.forEach((p, i) => {
        const r = rows[i]
        const on = p != null && p > CLIP_DB
        r.classList.toggle('is-clip', on)
        if (r.dataset.state === 'wait') r.querySelector('.lib-xa-ic').innerHTML = on ? icon('warn') : ''
        tooltip(r.querySelector('.lib-xa-name'), on ? `Peak ${fmtPeak(p)}: this one would clip` : '')
        if (on) hot.push(p)
      })
      if (!hot.length) { clip.show(null); return }
      const loudest = Math.max(...hot)
      clip.show({
        title: list.length === 1
          ? `This would clip (peak ${fmtPeak(loudest)})`
          : `${hot.length} of ${plural(list.length, 'sound')} would clip (loudest ${fmtPeak(loudest)})`,
        fit,
        onHint: list.length === 1
          ? `It is written just quiet enough (${FIT_DB} dB peak) that nothing is cut off.`
          : hot.length === list.length
            ? `Each is written just quiet enough (${FIT_DB} dB peak) that nothing is cut off.`
            : `${hot.length === 1 ? 'That one is' : 'Those are'} written just quiet enough (${FIT_DB} dB peak) that nothing is cut off. The rest stay as they are.`,
        offHint: hot.length === 1 ? CLIP_OFF_HINT : 'Written as is, their loudest parts are cut off flat, and that crackles.',
      })
    }
    async function run() {
      if (running || finished) return
      running = true
      scanSeq++ // the export measures each sound itself
      d.el.classList.add('is-running')
      fmt.setDisabled(true)
      if (lv) lv.setDisabled(true)
      clip.toggle.setDisabled(true)
      if (nameSeg) nameSeg.setDisabled(true)
      go.hidden = true
      cancelBtn.querySelector('span').textContent = 'Stop'
      for (let i = 0; i < list.length; i++) {
        if (stop) break
        setRow(i, 'run', 'Exporting…')
        count.textContent = `Exporting ${i + 1} of ${list.length}`
        await sleep(16) // let the row paint before the render takes the thread
        try {
          const x = fitForExport(await exportSamples(ctx, list[i], level), fit)
          peaks[i] = x.peak
          const res = await api.exportSound(list[i].project, names[i], kit.wav.encodeWav(x.samples, SR), format)
          results.push({ id: list[i].id, name: res.name, path: res.path, replaced: Boolean(res.replaced), fitted: x.fitted })
          const file = res.name || `.${format}`
          setRow(i, 'done', x.fitted ? `${file} · turned down` : file)
          if (x.fitted) tooltip(rows[i].querySelector('.lib-xa-note'), `Its peak was ${fmtPeak(x.peak)}, so it was written ${(x.peak - FIT_DB).toFixed(1)} dB quieter.`)
        } catch (e) {
          results.push({ id: list[i].id, name: names[i], error: e.message })
          setRow(i, 'fail', e.message)
        }
        bar.firstChild.style.width = `${((i + 1) / list.length) * 100}%`
      }
      running = false
      finished = true
      d.el.classList.remove('is-running')
      d.el.classList.add('is-done')
      const ok = results.filter((r) => r.path).length
      const bad = results.length - ok
      count.textContent = stop
        ? `Stopped: ${ok} of ${list.length} exported`
        : bad ? `${ok} exported, ${bad} could not be` : `All ${plural(ok, 'sound')} exported`
      cancelBtn.querySelector('span').textContent = 'Done'
      cancelBtn.disabled = false
      showBtn.hidden = !ok
      if (ok) showBtn.focus()
    }
    function cancel() {
      if (running) { stop = true; cancelBtn.disabled = true; return }
      scanSeq++
      d.close()
      sayExportedMany(ctx, results.filter((r) => r.path))
      resolve(results)
    }
    scan()
  })
}

// ------------------------------------------------------------- project dialog ----
/**
 * New game project (no `project`) or edit one's name and slots. Each slot has a name and a
 * loudness tier. Creating switches to the new project (after the unsaved-changes guard).
 */
export function openProjectDialog(ctx, { project } = {}) {
  const { store, api, kit } = ctx
  const editing = Boolean(project)
  return new Promise((resolve) => {
    const nameIn = h('input', { class: 'lib-field', type: 'text', maxlength: '80', spellcheck: 'false', placeholder: 'My platformer', value: project ? project.name : '', 'aria-label': 'Game name' })
    const list = h('ol', { class: 'lib-slots' })
    const empty = h('p', { class: 'lib-slots-empty', text: 'No slots yet. Pick a quick start above, or add them one by one.' })
    const tierOptions = ['big', 'small', 'notice', 'tap', 'none'].map((t) => {
      const ti = tierInfo(kit, t === 'none' ? null : t)
      return [t, TIER_UI[t], ti ? `${TIER_WHAT[t]} ${ti.db} dB.` : TIER_WHAT[t]]
    })
    const rows = []
    function addRow(slot = {}, focus = false, after = null) {
      const nameI = h('input', { class: 'lib-field lib-slotrow-name', type: 'text', maxlength: '60', spellcheck: 'false', placeholder: 'Slot name, like Jump', value: slot.name || '', 'aria-label': 'Slot name' })
      const tier = dropdown({ options: tierOptions, value: slot.tier || (slot.id ? 'none' : 'small'), size: 'sm', title: 'How loud sounds in this slot are' })
      const rm = button({ label: 'Remove slot', icon: 'close', iconOnly: true, size: 'sm', kind: 'ghost', onClick: () => removeRow(row) })
      const li = h('li', { class: 'lib-slotrow' }, h('span', { class: 'lib-slotrow-n', 'aria-hidden': 'true' }), nameI, tier.el, rm)
      const row = { li, nameI, tier, id: slot.id || null, keep: slot }
      nameI.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') { e.preventDefault(); addRow({}, true, row) }
        else if (e.key === 'Backspace' && !nameI.value && rows.length > 1) { e.preventDefault(); const i = rows.indexOf(row); removeRow(row); rows[Math.max(0, i - 1)].nameI.focus() }
      })
      const i = after ? rows.indexOf(after) + 1 : rows.length
      rows.splice(i, 0, row)
      if (after) after.li.after(li)
      else list.append(li)
      if (!reduced()) li.classList.add('is-new')
      if (focus) { nameI.focus(); li.scrollIntoView({ block: 'nearest' }) }
      paint()
      return row
    }
    function removeRow(row) {
      const i = rows.indexOf(row)
      if (i < 0) return
      rows.splice(i, 1)
      row.li.remove()
      paint()
    }
    function paint() {
      empty.hidden = rows.length > 0
      create.disabled = !nameIn.value.trim()
    }
    const starters = h('div', { class: 'lib-starters' },
      h('span', { class: 'lib-dlg-label', text: 'Quick start' }),
      STARTERS.map(([id, label, slots]) => {
        const b = button({ label, size: 'sm', onClick: () => {
          for (const r of [...rows]) removeRow(r)
          slots.forEach(([n, t]) => addRow({ name: n, tier: t }))
          if (!nameIn.value.trim()) nameIn.focus()
        } })
        b.dataset.starter = id
        return b
      }))
    const addBtn = button({ label: 'Add slot', icon: 'plus', size: 'sm', onClick: () => addRow({}, true) })
    const body = h('div', { class: 'lib-pj' },
      h('label', { class: 'lib-dlg-label', text: 'Game name' }), nameIn,
      h('div', { class: 'lib-pj-slots-head' },
        h('div', {}, h('span', { class: 'lib-dlg-label', text: 'Slots' }),
          h('p', { class: 'lib-hint', text: 'The places in your game that need a sound, like Jump or Coin. Each has a loudness, so sounds sit together.' }))),
      editing ? null : starters,
      list, empty,
      h('div', { class: 'lib-dlg-row' }, addBtn))
    const d = openDialog({
      title: editing ? `Edit ${project.name}` : 'New game project',
      sub: editing ? 'Rename it, or change its slots. Sounds keep their slot when you rename one.' : 'Any game can have its own sounds, slots and exports.',
      cls: 'lib-dlg-project', body, onCancel: () => finish(null),
    })
    const create = button({ label: editing ? 'Save' : 'Create project', kind: 'gold', icon: editing ? 'check' : 'plus', onClick: () => submit() })
    d.foot.append(button({ label: 'Cancel', onClick: () => finish(null) }), h('span', { class: 'lib-grow' }), create)
    nameIn.addEventListener('input', paint)
    nameIn.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); if (rows.length) rows[0].nameI.focus(); else addRow({}, true) } })
    for (const s of (project && project.slots) || []) addRow(s)
    paint()
    nameIn.focus()

    async function submit() {
      const name = nameIn.value.trim()
      if (!name) { nameIn.focus(); return }
      const slots = rows
        .map((r) => ({ ...(r.keep || {}), id: r.id || undefined, name: r.nameI.value.trim(), tier: r.tier.value === 'none' ? null : r.tier.value }))
        .filter((s) => s.name)
        .map((s) => { if (!s.id) delete s.id; return s })
      d.setBusy(true)
      d.setError('')
      try {
        const saved = await withSpin(create, editing ? 'Saving' : 'Creating', async () => {
          if (editing) return api.saveProject({ ...project, name, slots })
          return api.createProject(name, slots)
        })
        d.setBusy(false)
        finish(saved)
        await store.loadProjects().catch(() => {})
        if (editing) {
          if (store.get().project && store.get().project.id === saved.id) store.set({ project: saved })
          say(ctx, `Saved ${saved.name}`, { kind: 'ok' })
        } else if (await confirmLeave(ctx)) {
          await store.openProject(saved.id)
          rememberProject(saved.id)
          // Show the slots just typed: the rail goes to its Slots tab.
          store.set({ railTab: 'slots' })
          const n = (saved.slots || []).length
          say(ctx, n
            ? `Created ${saved.name} with ${plural(n, 'slot')}. Pick one to make its sound.`
            : `Created ${saved.name}. Drop sounds in, or make one from scratch.`, { kind: 'ok' })
        } else {
          say(ctx, `Created ${saved.name}. Switch to it from the project menu.`, { kind: 'ok' })
        }
      } catch (e) {
        d.setBusy(false)
        d.setError(e.message)
      }
    }
    function finish(v) { d.close(); resolve(v) }
  })
}

function rememberProject(id) { try { localStorage.setItem('sw.lastProject', id) } catch { /* private mode */ } }

/** The project the person last switched to (the shell may open it at start), or null. */
export function lastProject() { try { return localStorage.getItem('sw.lastProject') } catch { return null } }

// ------------------------------------------------------------ project switcher ----
function avatarHtml(p) {
  if (p && p.kind === 'outposts') return '<span class="psw-av psw-av-outposts" aria-hidden="true"></span>'
  return `<span class="psw-av" style="--av:${avatarColor(p && p.id)}" aria-hidden="true">${esc(initials(p && p.name))}</span>`
}

/**
 * The top-bar project control: the open project's name; its menu lists every project with its
 * sound count, '+ New game project', and 'Edit slots' for a game project.
 */
export function mountProjectSwitcher(el, ctx) {
  ensureCss()
  const { store } = ctx
  const root = h('div', { class: 'psw' })
  const btn = h('button', { class: 'psw-btn', type: 'button', 'aria-haspopup': 'menu', 'aria-expanded': 'false' })
  root.append(btn)
  el.append(root)
  let pop = null

  function paint() {
    const st = store.get()
    const p = st.project
    const n = st.sounds.length
    btn.innerHTML = p
      ? `${avatarHtml(p)}<span class="psw-txt"><b>${esc(p.name)}</b><small>${esc(plural(n, 'sound'))}</small></span><span class="psw-chev">${icon('chevron')}</span>`
      : `<span class="psw-av psw-av-none" aria-hidden="true">${icon('folder')}</span><span class="psw-txt"><b>Choose a game</b></span><span class="psw-chev">${icon('chevron')}</span>`
    btn.setAttribute('aria-label', p ? `Game: ${p.name}. Switch game` : 'Choose a game')
    if (pop && !pop.closed) fillMenu()
  }

  let menuEl = null
  function fillMenu() {
    const st = store.get()
    const cur = st.project ? st.project.id : null
    const items = (st.projects || []).map((p) => {
      const n = p.id === cur ? st.sounds.length : p.soundCount ?? 0
      const b = h('button', {
        class: 'psw-item', type: 'button', role: 'menuitemradio', 'aria-checked': String(p.id === cur), 'data-id': p.id,
        html: `${avatarHtml(p)}<span class="psw-item-txt"><b>${esc(p.name)}</b><small>${esc(plural(n, 'sound'))}${p.kind === 'outposts' ? ' · built in' : ''}</small></span><span class="psw-check">${icon('check')}</span>`,
      })
      b.addEventListener('click', () => switchTo(p.id))
      return b
    })
    const newBtn = h('button', { class: 'psw-item psw-new', type: 'button', role: 'menuitem', html: `<span class="psw-av psw-av-plus" aria-hidden="true">${icon('plus')}</span><span class="psw-item-txt"><b>New game project</b><small>Its own sounds, slots and exports</small></span>` })
    newBtn.addEventListener('click', () => { close(); openProjectDialog(ctx) })
    const out = [h('div', { class: 'psw-title', text: 'Your games' }), h('div', { class: 'psw-list', role: 'group' }, items), h('div', { class: 'psw-sep', role: 'separator' }), newBtn]
    if (st.project && st.project.kind !== 'outposts') {
      const edit = h('button', { class: 'psw-item psw-edit', type: 'button', role: 'menuitem', html: `<span class="psw-av psw-av-plus" aria-hidden="true">${icon('sliders')}</span><span class="psw-item-txt"><b>Edit ${esc(st.project.name)}</b><small>Its name and slots</small></span>` })
      edit.addEventListener('click', () => { close(); openProjectDialog(ctx, { project: store.get().project }) })
      out.push(edit)
    }
    const had = menuEl.contains(document.activeElement) ? document.activeElement.dataset.id || null : undefined
    menuEl.replaceChildren(...out)
    if (had !== undefined) (menuEl.querySelector(`[data-id="${had}"]`) || menuEl.querySelector('.psw-item')).focus()
    if (pop) pop.reposition()
  }

  function open() {
    if (pop && !pop.closed) { close(); return }
    menuEl = h('div', { class: 'psw-menu', role: 'menu', 'aria-label': 'Games' })
    menuEl.addEventListener('keydown', (e) => {
      const items = [...menuEl.querySelectorAll('.psw-item')]
      const i = items.indexOf(document.activeElement)
      if (e.key === 'ArrowDown') { e.preventDefault(); (items[i + 1] || items[0]).focus() }
      else if (e.key === 'ArrowUp') { e.preventDefault(); (items[i - 1] || items[items.length - 1]).focus() }
      else if (e.key === 'Home') { e.preventDefault(); items[0].focus() }
      else if (e.key === 'End') { e.preventDefault(); items[items.length - 1].focus() }
      else if (e.key === 'Tab') close()
      else return
      e.stopPropagation()
    })
    fillMenu()
    pop = popover(btn, menuEl, { placement: 'bottom-start', cls: 'psw-pop', minWidth: 280, onClose: () => { btn.setAttribute('aria-expanded', 'false') } })
    btn.setAttribute('aria-expanded', 'true')
    const cur = menuEl.querySelector('[aria-checked="true"]') || menuEl.querySelector('.psw-item')
    if (cur) cur.focus()
    store.loadProjects().then(() => { if (pop && !pop.closed) fillMenu() }).catch(() => {})
  }
  function close() { if (pop && !pop.closed) pop.close('pick') }

  async function switchTo(id) {
    close()
    btn.focus()
    if (store.get().project && store.get().project.id === id) return
    if (!(await confirmLeave(ctx))) return
    root.classList.add('is-switching')
    try {
      await store.openProject(id)
      rememberProject(id)
    } catch (e) {
      say(ctx, `Could not open that game: ${e.message}`, { kind: 'error' })
    }
    root.classList.remove('is-switching')
  }

  btn.addEventListener('click', open)
  btn.addEventListener('keydown', (e) => { if (e.key === 'ArrowDown') { e.preventDefault(); open() } })
  const off = store.on('change', (keys) => { if (keys.has('project') || keys.has('projects') || keys.has('sounds')) paint() })
  paint()
  if (!(store.get().projects || []).length) store.loadProjects().then(paint).catch(() => {})
  return {
    open,
    destroy() { off(); close(); root.remove() },
  }
}

// --------------------------------------------------------------------- library ----
/**
 * The Library tab: every sound of the open project, search, sort, New ▾, a drop zone (drops
 * anywhere on ctx.dropTarget too), click to open, a thumbnail to audition, a row menu.
 */
export function mountLibrary(el, ctx) {
  ensureCss()
  const { store, audio, kit } = ctx
  let query = ''
  let sort = (() => { try { return localStorage.getItem('sw.librarySort') || 'recent' } catch { return 'recent' } })()
  if (!SORTS.some(([v]) => v === sort)) sort = 'recent'
  let renaming = null
  let playing = null           // { id, dur }
  let openMeta = null          // { duration, peaks, error } of the open sound (from store.render)
  let openTimer = 0
  let destroyed = false

  // ---- skeleton
  const root = h('div', { class: 'lib' })
  const search = h('input', { class: 'lib-search-in', type: 'search', placeholder: 'Search', spellcheck: 'false', 'aria-label': 'Search sounds' })
  const searchBox = h('label', { class: 'lib-search', html: icon('search') }, search)
  const newBtn = button({ label: 'New', icon: 'plus', kind: 'gold', cls: 'lib-new' })
  newBtn.setAttribute('aria-haspopup', 'menu')
  newBtn.insertAdjacentHTML('beforeend', `<span class="lib-new-chev">${icon('chevron')}</span>`)
  const count = h('span', { class: 'lib-count', 'aria-live': 'polite' })
  const sortBtn = h('button', { class: 'lib-sort', type: 'button', 'aria-haspopup': 'menu' })
  const xaBtn = button({ label: 'Export these sounds', icon: 'download', iconOnly: true, size: 'sm', kind: 'ghost', cls: 'lib-xa-btn', title: 'Export these sounds\nEvery sound shown, as WAV, MP3 or OGG.' })
  const listEl = h('ul', { class: 'lib-list', 'aria-label': 'Sounds' })
  const emptyEl = h('div', { class: 'lib-empty', hidden: true })
  const drop = h('button', { class: 'lib-drop', type: 'button', html: `<span class="lib-drop-ic">${icon('upload')}</span><span class="lib-drop-txt"><b>Drop sounds here</b><small>or click to choose files</small></span>` })
  const scroller = h('div', { class: 'lib-scroll' }, listEl, emptyEl)
  root.append(
    h('div', { class: 'lib-head' }, searchBox, newBtn),
    h('div', { class: 'lib-bar' }, count, h('span', { class: 'lib-grow' }), sortBtn, xaBtn),
    scroller,
    h('div', { class: 'lib-foot' }, drop))
  el.append(root)

  // ---- drop target: the rail around the library, or what the shell names
  const target = ctx.dropTarget || el.closest('[data-rail], .rail, .side, aside, nav') || el
  const overlay = h('div', { class: 'lib-dropover', 'aria-hidden': 'true', html: `<div class="lib-dropover-card"><span class="lib-dropover-ic">${icon('upload')}</span><b>Drop to add</b><small>Each file becomes a new sound</small></div>` })
  target.classList.add('lib-droptarget')
  if (getComputedStyle(target).position === 'static') target.classList.add('lib-droptarget-rel')
  target.append(overlay)
  let dragDepth = 0
  let lastOver = 0
  let dragWatch = 0
  const hasFiles = (e) => [...((e.dataTransfer && e.dataTransfer.types) || [])].includes('Files')
  // A drag that leaves the window (or a dragleave without file types, as some web views send)
  // must never leave the overlay up: while it shows, dragover keeps arriving; when it stops, hide.
  function watchDrag() {
    clearInterval(dragWatch)
    dragWatch = setInterval(() => { if (Date.now() - lastOver > 900) resetDrag() }, 250)
  }
  function onDragEnter(e) {
    if (!hasFiles(e)) return
    e.preventDefault()
    dragDepth++
    const n = e.dataTransfer.items ? [...e.dataTransfer.items].filter((i) => i.kind === 'file').length : 0
    overlay.querySelector('b').textContent = n > 1 ? `Drop to add ${n} sounds` : 'Drop to add'
    target.classList.add('is-dragover')
    lastOver = Date.now()
    watchDrag()
  }
  function onDragOver(e) {
    if (!hasFiles(e)) return
    e.preventDefault()
    e.dataTransfer.dropEffect = 'copy'
    lastOver = Date.now()
    if (!target.classList.contains('is-dragover')) { dragDepth = Math.max(1, dragDepth); target.classList.add('is-dragover'); watchDrag() }
  }
  function onDragLeave() {
    if (!dragDepth) return
    dragDepth = Math.max(0, dragDepth - 1)
    if (!dragDepth) resetDrag()
  }
  function onDrop(e) {
    if (!hasFiles(e)) return
    e.preventDefault()
    e.stopPropagation()
    resetDrag()
    const files = [...(e.dataTransfer.files || [])]
    if (files.length) uploadFiles(ctx, files)
  }
  function resetDrag() { dragDepth = 0; clearInterval(dragWatch); target.classList.remove('is-dragover') }
  target.addEventListener('dragenter', onDragEnter)
  target.addEventListener('dragover', onDragOver)
  target.addEventListener('dragleave', onDragLeave)
  target.addEventListener('drop', onDrop)
  window.addEventListener('dragend', resetDrag)
  window.addEventListener('drop', resetDrag)

  // ---- controls
  // The four ways to start a sound, as the shell's New sound menu does them: Empty opens on its effects, Compose on the note grid.
  const newWay = (v) => openNewSound(ctx, v, v === 'empty' ? { tab: 'effects' } : {})
  search.addEventListener('input', () => { query = search.value; render() })
  search.addEventListener('keydown', (e) => {
    e.stopPropagation()
    if (e.key === 'Escape' && search.value) { e.preventDefault(); search.value = ''; query = ''; render() }
    else if (e.key === 'ArrowDown') { e.preventDefault(); const f = listEl.querySelector('.lib-open'); if (f) f.focus() }
  })
  newBtn.addEventListener('click', () => {
    if (!store.get().project) { say(ctx, 'Open a game first.', { kind: 'error' }); return }
    menu(newBtn, NEW_WAYS.map((w) => ({ ...w })), { minWidth: 340, onPick: (v) => newWay(v) })
  })
  sortBtn.addEventListener('click', () => {
    menu(sortBtn, SORTS.map(([v, l]) => ({ value: v, label: l, checked: v === sort })), {
      title: 'Sort by', placement: 'bottom-end', minWidth: 200,
      onPick: (v) => { sort = v; try { localStorage.setItem('sw.librarySort', v) } catch { /* private */ } render() },
    })
  })
  xaBtn.addEventListener('click', () => {
    const shown = visibleSounds().map((s) => s.doc)
    exportAll(ctx, shown)
  })
  drop.addEventListener('click', () => pickFiles(ctx))

  // ---- rows
  const rows = new Map()  // id -> { li, sig }

  function slotsById() {
    const m = new Map()
    const slots = (store.get().project && store.get().project.slots) || []
    slots.forEach((s, i) => m.set(s.id, { ...s, i }))
    return m
  }

  function lengthOf(s, st) {
    if (st.soundId === s.id) return openMeta ? openMeta.duration : null
    const m = meta.get(metaKey(s))
    return m && !m.error ? m.duration : null
  }

  /** What to list: { id, doc (what to show: the working copy when open), saved, open, unsaved }. */
  function visibleSounds() {
    const st = store.get()
    const slots = slotsById()
    const all = st.sounds.map((s) => ({ id: s.id, saved: s, doc: st.soundId === s.id && st.sound ? st.sound : s, open: st.soundId === s.id, unsaved: false }))
    if (st.sound && st.project && st.sound.project === st.project.id && !st.sounds.some((s) => s.id === st.sound.id)) {
      all.unshift({ id: st.sound.id, saved: null, doc: st.sound, open: true, unsaved: true })
    }
    const shown = query.trim() ? all.filter((x) => matches(searchText(x.doc, (slots.get(x.doc.slot) || {}).name), query)) : all
    const order = sortSounds(shown.map((x) => x.doc), sort, {
      slotIndex: (id) => (slots.has(id) ? slots.get(id).i : 1e9),
      lengthOf: (s) => lengthOf(s, st),
    })
    const byId = new Map(shown.map((x) => [x.id, x]))
    const out = order.map((s) => byId.get(s.id))
    const unsaved = out.findIndex((x) => x.unsaved)
    if (unsaved > 0 && sort === 'recent') out.unshift(out.splice(unsaved, 1)[0])
    return out
  }

  function makeRow(id) {
    const li = h('li', { class: 'lib-row', 'data-id': id })
    li.innerHTML = `<button class="lib-thumb" type="button"><svg class="lib-thumb-wave" viewBox="0 0 44 24" preserveAspectRatio="none" aria-hidden="true"><path/></svg><span class="lib-thumb-ph" aria-hidden="true"></span><span class="lib-thumb-ic" aria-hidden="true">${icon('play')}</span></button>`
      + '<button class="lib-open" type="button"><span class="lib-name"><span class="lib-name-t"></span><i class="lib-dirty" aria-hidden="true"></i></span><span class="lib-meta"></span></button>'
      + `<button class="lib-more" type="button" aria-haspopup="menu">${MORE_ICON}</button>`
    return { li, sig: '' }
  }

  function fillRow(row, x, slots, now) {
    const st = store.get()
    const s = x.doc
    const slot = s.slot ? slots.get(s.slot) : null
    const m = x.open ? openMeta : meta.get(metaKey(s))
    const kinds = kindsOf(s)
    const when = x.unsaved ? 'Not saved yet' : x.open && st.dirty ? 'Unsaved' : fmtAgo(s.updated || s.created, now)
    const len = m ? (m.error ? 'Can\'t play' : fmtLen(m.duration)) : ''
    const peaks = m && m.peaks ? m.peaks.join(',') : ''
    const sig = [s.name, s.slot, slot && slot.name, kinds.join(';'), x.open, x.open && st.dirty, x.unsaved, when, len, peaks, m && m.error].join('|')
    const li = row.li
    li.classList.toggle('is-open', x.open)
    li.classList.toggle('is-dirty', Boolean(x.open && st.dirty))
    li.classList.toggle('is-unsaved', x.unsaved)
    li.classList.toggle('is-pending', !m)
    li.classList.toggle('is-broken', Boolean(m && m.error))
    if (sig === row.sig) return
    row.sig = sig
    li.querySelector('.lib-name-t').textContent = s.name
    const thumb = li.querySelector('.lib-thumb')
    thumb.setAttribute('aria-label', `Play ${s.name}`)
    li.querySelector('.lib-thumb-wave path').setAttribute('d', m && m.peaks ? wavePath(m.peaks, 44, 24) : '')
    const open = li.querySelector('.lib-open')
    const kindTxt = kinds.map(([k, n]) => (n > 1 ? `${n} ${KIND_WORD[k][1]}` : KIND_WORD[k][0])).join(', ')
    open.setAttribute('aria-label', `${s.name}${slot ? `, slot ${slot.name}` : ''}${len ? `, ${len}` : ''}, ${kindTxt || 'empty'}${x.open ? ', open' : ''}${when ? `, ${when === 'Unsaved' ? 'unsaved changes' : when}` : ''}`)
    if (x.open) open.setAttribute('aria-current', 'true')
    else open.removeAttribute('aria-current')
    const kindsHtml = kinds.map(([k, n]) => `<span class="lib-kind lib-kind-${k}">${icon(KIND_ICON[k])}${n > 1 ? `<small>${n}</small>` : ''}</span>`).join('')
    li.querySelector('.lib-meta').innerHTML = [
      slot ? `<span class="lib-slot">${esc(slot.name)}</span>` : s.slot ? `<span class="lib-slot lib-slot-gone">${esc(s.slot)}</span>` : '',
      kindsHtml ? `<span class="lib-kinds">${kindsHtml}</span>` : '<span class="lib-kinds lib-kinds-empty">empty</span>',
      len ? `<span class="lib-len">${esc(len)}</span>` : '<span class="lib-len lib-len-wait" aria-hidden="true"></span>',
      when && !s.slot ? `<span class="lib-when">${esc(when)}</span>` : '', // beside a slot chip there is no room for it
    ].join('')
    if (m && m.error) tooltip(thumb, `This sound can't play right now\n${m.error}`)
    else tooltip(thumb, '')
    li.querySelector('.lib-more').setAttribute('aria-label', `More for ${s.name}`)
  }

  const upRows = new Map()  // upload key -> { li, state }
  function uploadRow(job) {
    const had = upRows.get(job.key)
    if (had && had.state === job.state) return had.li
    const li = h('li', { class: `lib-row lib-up is-${job.state}`, 'data-up': job.key })
    const label = job.state === 'error' ? job.error : job.state === 'saving' ? 'Adding to the library…' : job.state === 'waiting' ? 'Waiting…' : 'Uploading and converting…'
    li.innerHTML = `<span class="lib-thumb lib-up-ic" aria-hidden="true">${job.state === 'error' ? icon('warn') : '<span class="lib-spin"></span>'}</span>`
      + `<span class="lib-open"><span class="lib-name"><span class="lib-name-t">${esc(job.name)}</span></span><span class="lib-meta"><span class="lib-up-note">${esc(label)}</span></span></span>`
    if (job.state === 'error') {
      const x = button({ label: 'Dismiss', icon: 'close', iconOnly: true, size: 'sm', kind: 'ghost', cls: 'lib-more', onClick: () => dropUpload(job) })
      li.append(x)
      tooltip(li.querySelector('.lib-open'), `${job.name} wasn't added\n${job.error}`)
    } else li.append(h('span', { class: 'lib-up-bar', 'aria-hidden': 'true' }))
    if (had) had.li.replaceWith(li)
    upRows.set(job.key, { li, state: job.state })
    return li
  }

  function render() {
    if (destroyed) return
    const st = store.get()
    const now = Date.now()
    const slots = slotsById()
    const pid = st.project ? st.project.id : null
    const shown = st.project ? visibleSounds() : []
    const total = st.sounds.length + (shown.some((x) => x.unsaved) ? 1 : 0)
    const ups = uploads.filter((u) => u.pid === pid)

    // header
    count.textContent = !st.project ? '' : query.trim() ? `${shown.length} of ${total}` : plural(total, 'sound')
    sortBtn.innerHTML = `<span>${esc((SORTS.find(([v]) => v === sort) || SORTS[0])[1])}</span>${icon('chevron')}`
    sortBtn.setAttribute('aria-label', `Sort by ${(SORTS.find(([v]) => v === sort) || SORTS[0])[1]}`)
    xaBtn.disabled = !shown.length
    newBtn.disabled = !st.project
    search.disabled = !st.project

    // rows, keyed (moving a node keeps its focus and hover)
    const want = []
    for (const j of ups) want.push(uploadRow(j))
    const keep = new Set()
    for (const x of shown) {
      let row = rows.get(x.id)
      if (!row) { row = makeRow(x.id); rows.set(x.id, row) }
      fillRow(row, x, slots, now)
      const age = fresh.get(x.id)
      if (age && now - age < 1400) row.li.classList.add('is-fresh')
      else row.li.classList.remove('is-fresh')
      if (!x.open) wantMeta(ctx, x.doc)
      keep.add(x.id)
      want.push(row.li)
    }
    for (const [id, row] of rows) if (!keep.has(id)) { row.li.remove(); rows.delete(id) }
    for (const [k] of upRows) if (!ups.some((u) => u.key === k)) upRows.delete(k)
    const wanted = new Set(want)
    for (const n of [...listEl.children]) if (!wanted.has(n)) n.remove()
    want.forEach((n, i) => { if (listEl.children[i] !== n) listEl.insertBefore(n, listEl.children[i] || null) })
    if (renaming && !rows.has(renaming)) renaming = null

    // empty states
    const nothing = !shown.length && !ups.length
    emptyEl.hidden = !nothing
    root.classList.toggle('is-empty', nothing && !query.trim())
    if (nothing) {
      if (!st.project) emptyEl.innerHTML = '<p class="lib-empty-t">No game is open</p><p>Pick one from the menu at the top.</p>'
      else if (query.trim()) {
        emptyEl.innerHTML = `<p class="lib-empty-t">Nothing matches “${esc(query.trim())}”</p>`
        emptyEl.append(button({ label: 'Clear search', size: 'sm', onClick: () => { search.value = ''; query = ''; render(); search.focus() } }))
      } else {
        emptyEl.innerHTML = `<div class="lib-empty-art" aria-hidden="true">${icon('wave')}</div><p class="lib-empty-t">No sounds in ${esc(st.project.name)} yet</p><p>Drop audio files here, or make one from scratch.</p>`
        emptyEl.append(h('div', { class: 'lib-empty-acts' },
          button({ label: 'Generate', icon: 'wand', kind: 'gold', size: 'sm', onClick: () => newWay('gen') }),
          button({ label: 'Compose with notes', icon: 'note', size: 'sm', onClick: () => newWay('notes') })))
      }
    }
    paintPlaying()
  }

  // ---- the open sound's length and thumbnail come from the store's render (what you hear now)
  function refreshOpenMeta() {
    clearTimeout(openTimer)
    openTimer = setTimeout(() => {
      if (destroyed) return
      const st = store.get()
      if (!st.sound) { openMeta = null; return }
      const r = store.render()
      openMeta = r ? { duration: r.duration, peaks: peaksOf(r.mix, BUCKETS), error: r.error && !r.mix.length ? r.error : null } : null
      render()
    }, openMeta ? 220 : 0)
  }

  // ---- audition from the thumbnail
  function paintPlaying() {
    for (const [id, row] of rows) {
      const on = Boolean(playing && playing.id === id)
      row.li.classList.toggle('is-playing', on)
      row.li.querySelector('.lib-thumb-ic').innerHTML = icon(on ? 'stop' : 'play')
      const name = row.li.querySelector('.lib-name-t').textContent
      row.li.querySelector('.lib-thumb').setAttribute('aria-label', `${on ? 'Stop' : 'Play'} ${name}`)
    }
  }
  async function audition(id) {
    if (playing && playing.id === id) { audio.stop(); playing = null; paintPlaying(); return }
    const x = visibleSounds().find((v) => v.id === id)
    if (!x) return
    const row = rows.get(id)
    let samples
    if (x.open) {
      const r = store.render()
      samples = r && r.mix
      if (r && r.error && !(samples && samples.length)) { say(ctx, r.error, { kind: 'error' }); return }
    } else {
      row.li.classList.add('is-loading')
      const r = await renderOff(ctx, x.doc, { want: true })
      row.li.classList.remove('is-loading')
      if (r.error) { say(ctx, `“${x.doc.name}” can't play: ${r.error}`, { kind: 'error' }); return }
      samples = r.samples
      if (!meta.has(metaKey(x.doc))) { meta.set(metaKey(x.doc), { duration: r.duration, peaks: r.peaks }); render() }
    }
    if (!samples || !samples.length) { say(ctx, `“${x.doc.name}” is silent so far.`); return }
    const dur = samples.length / SR
    playing = { id, dur }
    paintPlaying()
    const ph = row.li.querySelector('.lib-thumb-ph')
    audio.play(samples, {
      label: x.doc.name,
      onTick: (t) => { if (playing && playing.id === id) ph.style.setProperty('--p', String(clamp(t / dur, 0, 1))) },
      onEnd: () => { if (playing && playing.id === id) { playing = null; paintPlaying() } },
    })
  }
  const offAudio = typeof audio.onState === 'function'
    ? audio.onState((s) => { if (!s.playing && playing) { playing = null; paintPlaying() } })
    : () => {}

  // ---- open, rename, row menu
  async function open(id) {
    const x = visibleSounds().find((v) => v.id === id)
    if (!x || x.open) return
    await openSound(ctx, x.saved || x.doc)
  }

  function startRename(id) {
    const row = rows.get(id)
    const x = visibleSounds().find((v) => v.id === id)
    if (!row || !x) return
    renaming = id
    const input = h('input', { class: 'lib-rename', type: 'text', value: x.doc.name, maxlength: '120', spellcheck: 'false', 'aria-label': 'New name' })
    row.li.classList.add('is-renaming')
    row.li.querySelector('.lib-open').after(input)
    input.focus()
    input.select()
    let done = false
    const finish = async (commit) => {
      if (done) return
      done = true
      renaming = null
      const name = input.value
      input.remove()
      row.li.classList.remove('is-renaming')
      if (commit) {
        try { await renameSound(ctx, id, name) } catch (e) { say(ctx, `Could not rename it: ${e.message}`, { kind: 'error' }) }
      }
      const b = rows.get(id) && rows.get(id).li.querySelector('.lib-open')
      if (b && root.contains(b)) b.focus({ preventScroll: true })
    }
    input.addEventListener('keydown', (e) => {
      e.stopPropagation()
      if (e.key === 'Enter') { e.preventDefault(); finish(true) }
      else if (e.key === 'Escape') { e.preventDefault(); finish(false) }
    })
    input.addEventListener('blur', () => finish(true))
  }

  function rowMenu(id, anchor) {
    const st = store.get()
    const x = visibleSounds().find((v) => v.id === id)
    if (!x) return
    const slots = (st.project && st.project.slots) || []
    const items = [
      { value: 'rename', label: 'Rename', icon: 'ab', hint: 'F2' },
      { value: 'duplicate', label: 'Duplicate', icon: 'layers' },
      { value: 'slot', label: 'Assign to slot', icon: 'region', hint: x.doc.slot ? ((slots.find((s) => s.id === x.doc.slot) || {}).name || '') : '' },
      { value: 'export', label: 'Export…', icon: 'download' },
      { separator: true },
      x.unsaved
        ? { value: 'trash', label: 'Close without saving', icon: 'close' }
        : { value: 'trash', label: 'Move to trash', icon: 'trash' },
    ]
    if (x.unsaved) items.splice(0, 0, { value: 'save', label: 'Save', icon: 'check', hint: 'Ctrl+S' })
    menu(anchor, items, { minWidth: 220, placement: 'bottom-end', onPick: (v) => act(v, id, anchor) })
  }

  async function act(v, id, anchor) {
    try {
      if (v === 'rename') startRename(id)
      else if (v === 'duplicate') await duplicateSound(ctx, id)
      else if (v === 'slot') slotMenu(id, anchor)
      else if (v === 'save') { await store.save(); say(ctx, 'Saved', { kind: 'ok' }) }
      else if (v === 'export') {
        const x = visibleSounds().find((s) => s.id === id)
        if (x) await openExport(ctx, { sound: x.doc })
      } else if (v === 'trash') {
        const row = rows.get(id)
        if (row && !reduced()) { row.li.classList.add('is-leaving'); await sleep(170) }
        try { await trashSound(ctx, id) } catch (e) {
          if (row) row.li.classList.remove('is-leaving')
          throw e
        }
      }
    } catch (e) {
      say(ctx, e.message, { kind: 'error' })
    }
  }

  function slotMenu(id, anchor) {
    const st = store.get()
    const x = visibleSounds().find((v) => v.id === id)
    const slots = (st.project && st.project.slots) || []
    if (!x) return
    if (!slots.length) {
      say(ctx, st.project && st.project.kind !== 'outposts'
        ? 'This game has no slots yet. Add some with Edit in the game menu at the top.'
        : 'This project has no slots.', { duration: 6000 })
      return
    }
    const items = [{ value: '', label: 'No slot', what: 'Not used in the game yet', checked: !x.doc.slot }, { separator: true }]
    for (const s of slots) {
      const ti = tierInfo(kit, s.tier)
      items.push({ value: s.id, label: s.name, what: s.what || undefined, hint: ti ? ti.name : '', checked: x.doc.slot === s.id })
    }
    menu(anchor, items, {
      title: 'Assign to slot', search: slots.length > 8, placeholder: 'Find a slot', minWidth: 300, placement: 'bottom-end',
      onPick: async (v) => {
        try {
          await assignSlot(ctx, id, v || null)
          const s = slots.find((z) => z.id === v)
          say(ctx, s ? `“${x.doc.name}” is now the ${s.name} sound` : `“${x.doc.name}” has no slot now`, { kind: 'ok' })
        } catch (e) { say(ctx, e.message, { kind: 'error' }) }
      },
    })
  }

  listEl.addEventListener('click', (e) => {
    const li = e.target.closest('.lib-row')
    if (!li || !li.dataset.id) return
    const id = li.dataset.id
    if (e.target.closest('.lib-thumb')) audition(id)
    else if (e.target.closest('.lib-more')) rowMenu(id, li.querySelector('.lib-more'))
    else if (e.target.closest('.lib-open')) open(id)
  })
  listEl.addEventListener('dblclick', (e) => {
    const li = e.target.closest('.lib-row')
    if (li && li.dataset.id && e.target.closest('.lib-name')) startRename(li.dataset.id)
  })
  listEl.addEventListener('contextmenu', (e) => {
    const li = e.target.closest('.lib-row')
    if (!li || !li.dataset.id || e.target.closest('.lib-rename')) return
    e.preventDefault()
    rowMenu(li.dataset.id, li.querySelector('.lib-more'))
  })
  listEl.addEventListener('keydown', (e) => {
    const li = e.target.closest('.lib-row')
    if (!li || !li.dataset.id || e.target.closest('.lib-rename')) return
    const opens = [...listEl.querySelectorAll('.lib-row[data-id] .lib-open')]
    const i = opens.indexOf(li.querySelector('.lib-open'))
    let handled = true
    if (e.key === 'ArrowDown') opens[Math.min(opens.length - 1, i + 1)]?.focus()
    else if (e.key === 'ArrowUp') { if (i <= 0) search.focus(); else opens[i - 1].focus() }
    else if (e.key === 'Home') opens[0]?.focus()
    else if (e.key === 'End') opens[opens.length - 1]?.focus()
    else if (e.key === 'F2') startRename(li.dataset.id)
    else if (e.key === 'ContextMenu' || (e.key === 'F10' && e.shiftKey)) rowMenu(li.dataset.id, li.querySelector('.lib-more'))
    else if (e.key === 'p' && !e.ctrlKey && !e.metaKey && !e.altKey) audition(li.dataset.id)
    else handled = false
    if (handled) { e.preventDefault(); e.stopPropagation() }
  })

  // ---- wiring
  const offStore = store.on('change', (keys) => {
    if (keys.has('sound') || keys.has('audio') || keys.has('soundId')) refreshOpenMeta()
    if (keys.has('soundId') || keys.has('project')) { openMeta = null; refreshOpenMeta() }
    if (keys.has('project')) { if (playing) { audio.stop(); playing = null } }
    if (['sounds', 'sound', 'soundId', 'dirty', 'project', 'projects'].some((k) => keys.has(k))) render()
  })
  const onMeta = () => render()
  const onUploads = () => render()
  const onFresh = (e) => {
    render()
    const row = rows.get(e.detail)
    if (row) row.li.scrollIntoView({ block: 'nearest', behavior: reduced() ? 'auto' : 'smooth' })
    setTimeout(() => { if (!destroyed) render() }, 1500)
  }
  if (bus) {
    bus.addEventListener('meta', onMeta)
    bus.addEventListener('uploads', onUploads)
    bus.addEventListener('fresh', onFresh)
  }
  const clock = setInterval(render, 60000)
  refreshOpenMeta()
  render()

  return {
    upload: (files) => uploadFiles(ctx, files),
    focusSearch: () => search.focus(),
    destroy() {
      destroyed = true
      clearInterval(clock)
      clearInterval(dragWatch)
      clearTimeout(openTimer)
      offStore()
      offAudio()
      if (bus) {
        bus.removeEventListener('meta', onMeta)
        bus.removeEventListener('uploads', onUploads)
        bus.removeEventListener('fresh', onFresh)
      }
      target.removeEventListener('dragenter', onDragEnter)
      target.removeEventListener('dragover', onDragOver)
      target.removeEventListener('dragleave', onDragLeave)
      target.removeEventListener('drop', onDrop)
      window.removeEventListener('dragend', resetDrag)
      window.removeEventListener('drop', resetDrag)
      target.classList.remove('lib-droptarget', 'lib-droptarget-rel', 'is-dragover')
      overlay.remove()
      root.remove()
    },
  }
}

/** The contract's one mount signature: the library. */
export const mount = mountLibrary

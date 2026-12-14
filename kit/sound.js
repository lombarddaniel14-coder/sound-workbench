// The Sound document: layers mixed together, then a master effect chain
// (CONTRACT-2.md, "Three ways to make a sound, one document" and "kit/sound.js").
//
//   newId(prefix)                         -> 's_k3j9x2' (random, short base36)
//   newSound({ name, project, slot, tier })-> a Sound with one empty notes layer
//   fromRecipe(recipe, { project, tier }) -> a Sound with one notes layer (from: recipe.id)
//   newLayer(kind, init)                  -> a Layer ('notes' | 'audio' | 'gen')
//   validateSound(sound)                  -> [plain sentence per problem], [] when fine
//   renderLayer(layer, { audio, sampleRate, semitones, fileSemitones })
//                                         -> Float32Array: the source (notes, audio or gen), its fx chain, its gain
//   renderSound(sound, { audio, sampleRate, semitones, fileSemitones })
//                                         -> { mix, layers: { [id]: Float32Array }, duration }
//
// The check-in's streak lift: `semitones` raises every pitched note of a notes
// layer (same length); `fileSemitones` (default: semitones) plays every audio and
// gen layer's source faster by 2^(fileSemitones / 12), so its pitch rises and it
// gets shorter, the way today's check-in file climbs with the streak.
//   soundToRecipe(sound)                  -> a v1 recipe, or null when the sound is more than one plain notes layer
//   checkRecipe(sound)                    -> the recipe-shaped view kit/checks.js check() reads for this sound
//   SOUND_LIMITS, clearRenderCache()
//
// Every edit is non-destructive: an uploaded file or a recipe is never changed, only
// the steps over it. Audio inside the app is mono, 44.1 kHz, Float32.
//
// Pure ES module: no DOM, no Node built-ins. renderSound keeps a small cache of
// what it rendered (a layer's source and each step of its chain), so dragging one
// slider re-renders only what that slider changes; the cache never changes a
// result, and `cache: false` skips it. Arrays it returns are read-only: copy
// before changing them.

import { render, lengthOf, INSTRUMENTS, SAMPLE_RATE } from './render.js'
import { isNote } from './notes.js'
import { normalize } from './checks.js'
import { TIERS } from './language.js'
import { MOMENTS } from './moments.js'
import { OPS, applyOp, clampParams } from './fx/index.js'
import { GENERATORS, SYNTH, generate, randomize } from './gen.js'
import { resample } from './wav.js'

export const SOUND_LIMITS = Object.freeze({
  layers: 16,          // layers in one sound
  steps: 128,          // effect steps in one chain (a layer's, or the master); every part edit is one
  notes: 256,          // notes in one notes layer
  startMax: 60,        // s, latest a layer may start in the mix
  gainMin: -60,        // dB
  gainMax: 24,         // dB
  seconds: 60,         // s, longest a layer or the whole sound may be once rendered
  sourceSeconds: 600,  // s, longest an uploaded file may be before its steps trim it
  nameMax: 120,        // characters in a sound's or layer's name
})

const KINDS = ['notes', 'audio', 'gen']
// A gen's type: one of the twelve categories, or SYNTH (the full synth, the Advanced panel).
const isGenType = (t) => typeof t === 'string' && (t === SYNTH || Object.prototype.hasOwnProperty.call(GENERATORS, t))
const genName = (t) => (t === SYNTH ? 'Synth' : (GENERATORS[t] && GENERATORS[t].name) || 'Generated')
const genTypes = () => [...Object.keys(GENERATORS), SYNTH].join(', ')
// The same rules as server.py, so anything validateSound passes the server saves.
const ID_RE = /^[a-z0-9_-]{1,64}$/            // sound and project ids (they name files and folders)
const PART_RE = /^[A-Za-z0-9_-]{1,64}$/       // layer, step and slot ids
const AUDIO_FILE_RE = /^audio\/[A-Za-z0-9_-]{1,64}\.wav$/
const AUDIO_RATE = 44100 // the rate every uploaded file is stored and cached at

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v)
const num = (v) => typeof v === 'number' && Number.isFinite(v)
const secs = (x) => `${Math.round(x * 100) / 100} s`
const clone = (v) => (v == null ? v : JSON.parse(JSON.stringify(v)))
const dbToGain = (db) => 10 ** (db / 20)

// ---------------------------------------------------------------------------
// Ids

const ALPHABET = '0123456789abcdefghijklmnopqrstuvwxyz'

function randomBytes(n) {
  const out = new Uint8Array(n)
  const c = globalThis.crypto
  if (c && typeof c.getRandomValues === 'function') c.getRandomValues(out)
  else for (let i = 0; i < n; i++) out[i] = Math.floor(Math.random() * 256)
  return out
}

/** A new short random id: newId('s') -> 's_k3j9x2'. Lower-case base36, safe as a file name. */
export function newId(prefix = 'x', length = 6) {
  let s = ''
  while (s.length < length) {
    for (const b of randomBytes(length * 2)) {
      if (b < 252 && s.length < length) s += ALPHABET[b % 36] // 252 = 7 * 36, so every letter is equally likely
    }
  }
  return `${prefix}_${s}`
}

function randomSeed() {
  const b = randomBytes(4)
  return 1 + (((b[0] << 16) | (b[1] << 8) | b[2]) % 99999)
}

// ---------------------------------------------------------------------------
// Making documents

const instrumentName = (v) => (INSTRUMENTS[v] && INSTRUMENTS[v].name) || v

/** "Steel pan", "Steel pan & Coin", "Steel pan & Coin +2": what a notes layer plays. */
function notesName(notes) {
  const names = []
  for (const n of notes || []) {
    const name = n && instrumentName(n.v)
    if (name && !names.includes(name)) names.push(name)
  }
  if (!names.length) return 'Notes'
  const head = names.slice(0, 2).join(' & ')
  return names.length > 2 ? `${head} +${names.length - 2}` : head
}

const stripExt = (s) => String(s || '').replace(/\.[a-z0-9]{1,5}$/i, '').trim()

/**
 * A new layer. `init` may set any layer field (id, name, start, gainDb, mute,
 * solo, fx, and the kind's own: notes, audio or gen); the rest get defaults.
 * A 'gen' layer with no params gets a fresh random sound of its category.
 */
export function newLayer(kind, init = {}) {
  if (!KINDS.includes(kind)) throw new Error(`A layer is notes, audio or gen, not "${kind}".`)
  const extra = clone(init) || {}
  const layer = {
    id: typeof extra.id === 'string' && extra.id ? extra.id : newId('l'),
    name: '',
    kind,
    start: 0,
    gainDb: 0,
    mute: false,
    solo: false,
  }
  if (kind === 'notes') {
    layer.notes = Array.isArray(extra.notes) ? extra.notes : []
    layer.name = notesName(layer.notes)
  } else if (kind === 'audio') {
    const a = isObj(extra.audio) ? extra.audio : null
    layer.audio = a ? { file: a.file || '', name: a.name || '', duration: num(a.duration) ? a.duration : 0 } : null
    layer.name = (a && stripExt(a.name)) || 'Audio'
  } else {
    const g = isObj(extra.gen) ? extra.gen : {}
    if (g.type != null && !isGenType(g.type)) {
      throw new Error(`There is no generator called ${show(g.type)}. There are: ${genTypes()}.`)
    }
    const type = g.type != null ? g.type : Object.keys(GENERATORS)[0]
    const seed = num(g.seed) ? g.seed : randomSeed()
    layer.gen = { type, params: isObj(g.params) ? g.params : randomize(type, seed), seed }
    layer.name = genName(type)
  }
  for (const k of ['name', 'start', 'gainDb', 'mute', 'solo']) if (k in extra) layer[k] = extra[k]
  layer.fx = Array.isArray(extra.fx) ? extra.fx : []
  return layer
}

/** A new, empty sound: one notes layer with no notes, no effects. */
export function newSound({ name, project = 'outposts', slot = null, tier = null } = {}) {
  return {
    v: 2,
    id: newId('s'),
    name: typeof name === 'string' && name.trim() ? name.trim() : 'New sound',
    project,
    slot: slot ?? null,
    tier: tier ?? null,
    layers: [newLayer('notes')],
    fx: [],
    from: null,
  }
}

/**
 * A sound made from a v1 recipe: one notes layer holding the recipe's notes,
 * from: recipe.id. The slot is the recipe's moment (in the Outposts project) and
 * the tier, unless given (null = no leveling), is that moment's tier.
 */
export function fromRecipe(recipe, { project = 'outposts', tier } = {}) {
  if (!isObj(recipe) || !Array.isArray(recipe.notes)) throw new Error('A recipe needs a notes array: { notes: [{ v, n, at, len, lv }] }.')
  const moment = MOMENTS.find((m) => m.id === recipe.moment)
  const label = typeof recipe.label === 'string' && recipe.label.trim() ? recipe.label.trim() : recipe.id
  return {
    v: 2,
    id: newId('s'),
    name: label || 'Sound',
    project,
    slot: moment && project === 'outposts' ? moment.id : null,
    tier: tier !== undefined ? tier : moment ? moment.tier : null,
    layers: [newLayer('notes', { notes: clone(recipe.notes) })],
    fx: [],
    from: typeof recipe.id === 'string' ? recipe.id : null,
  }
}

// ---------------------------------------------------------------------------
// Steps that only change level or tone: a notes layer under them still plays
// its notes at their pitch and length (checkRecipe uses this).

const KEEPS_NOTES = new Set([
  'gain', 'normalize', 'fadeIn', 'fadeOut', 'silence',
  'lowpass', 'highpass', 'bandpass', 'eq3', 'compress', 'distort', 'bitcrush', 'tremolo',
])

const active = (ops) => (Array.isArray(ops) ? ops.filter((op) => op && op.on !== false) : [])

/**
 * The v1 recipe this sound is, when it is exactly one notes layer at 0 s, at 0 dB,
 * not muted, with no effect switched on (its own or the master's); else null.
 */
export function soundToRecipe(sound) {
  if (!isObj(sound) || !Array.isArray(sound.layers) || sound.layers.length !== 1) return null
  const l = sound.layers[0]
  if (!isObj(l) || l.kind !== 'notes' || !Array.isArray(l.notes)) return null
  if ((l.start || 0) !== 0 || (l.gainDb || 0) !== 0 || l.mute) return null
  if (active(l.fx).length || active(sound.fx).length) return null
  return { id: sound.id, moment: sound.slot ?? null, label: sound.name, notes: clone(l.notes) }
}

/**
 * The recipe-shaped view kit/checks.js check(recipe, samples) needs for a sound:
 * { id, moment: slot, label, notes }. The notes are those of the layers you hear
 * (offset by each layer's start) when every one of them is a notes layer and no
 * step changes pitch or length; otherwise notes is [] and the checks measure the
 * render itself (length from the samples; key and shape have nothing to judge).
 */
export function checkRecipe(sound) {
  const base = { id: sound && sound.id, moment: sound ? sound.slot ?? null : null, label: sound && sound.name, notes: [] }
  if (!isObj(sound) || !Array.isArray(sound.layers)) return base
  const heard = audibleLayers(sound.layers)
  const plain = (ops) => active(ops).every((op) => KEEPS_NOTES.has(op.type))
  if (!heard.length || !plain(sound.fx)) return base
  if (!heard.every((l) => l.kind === 'notes' && Array.isArray(l.notes) && plain(l.fx))) return base
  const notes = []
  for (const l of heard) {
    const start = num(l.start) ? l.start : 0
    for (const n of l.notes) notes.push({ ...clone(n), at: (Number(n.at) || 0) + start })
  }
  notes.sort((a, b) => a.at - b.at)
  return { ...base, notes }
}

/** The layers you hear: the soloed ones when any is soloed (solo beats mute), else the unmuted ones. */
function audibleLayers(layers) {
  const list = layers.filter(isObj)
  const soloed = list.filter((l) => l.solo === true)
  return soloed.length ? soloed : list.filter((l) => l.mute !== true)
}

// ---------------------------------------------------------------------------
// Validation: one plain sentence per problem.

const layerLabel = (l, i) => {
  const name = isObj(l) && typeof l.name === 'string' ? l.name.trim() : ''
  return `Layer ${i + 1}${name ? ` (“${name}”)` : ''}`
}

const show = (v) => {
  if (v === undefined || v === null) return 'nothing'
  if (typeof v === 'string') return `“${v}”`
  try { return JSON.stringify(v) ?? String(v) } catch { return String(v) }
}

/** 'a', 'a or b', 'a, b or c' */
const orList = (items) => (items.length < 2 ? items.join('') : `${items.slice(0, -1).join(', ')} or ${items[items.length - 1]}`)

function noteProblems(where, note, j) {
  const at = `${where}, note ${j + 1}`
  if (!isObj(note)) return [`${at} is not a note.`]
  const out = []
  if (note.at == null) out.push(`${at} has no start time.`)
  else if (!num(note.at) || note.at < 0) out.push(`${at} starts at ${show(note.at)}; a note starts at 0 s or later.`)
  if (note.len == null) out.push(`${at} has no length.`)
  else if (!num(note.len) || note.len <= 0) out.push(`${at} lasts ${show(note.len)}; a note must last longer than 0 s.`)
  else if (num(note.at) && note.at + note.len > SOUND_LIMITS.seconds) {
    out.push(`${at} rings until ${secs(note.at + note.len)}; a layer can be at most ${SOUND_LIMITS.seconds} s.`)
  }
  const info = typeof note.v === 'string' && Object.prototype.hasOwnProperty.call(INSTRUMENTS, note.v) ? INSTRUMENTS[note.v] : null
  if (note.v == null) out.push(`${at} has no instrument.`)
  else if (!info) {
    out.push(`${at} uses an instrument the app does not have (${show(note.v)}). It has: ${Object.keys(INSTRUMENTS).join(', ')}.`)
  } else if (info.pitched) {
    if (note.n == null) out.push(`${at} has no note. Give it one like Eb5.`)
    else if (!isNote(note.n)) out.push(`${at}: ${show(note.n)} is not a note name. Use one like Eb5 (a letter, an optional b for flat, an octave).`)
    if (note.to != null && !isNote(note.to)) out.push(`${at} glides to ${show(note.to)}, which is not a note name like Bb5.`)
  } else {
    if (note.n == null) out.push(`${at}: the ${info.name.toLowerCase()} needs a way to play: ${orList(info.modes.map((m) => `“${m}”`))}.`)
    else if (!info.modes.includes(note.n)) out.push(`${at}: the ${info.name.toLowerCase()} plays ${orList(info.modes.map((m) => `“${m}”`))}, not ${show(note.n)}.`)
    if (note.to != null) out.push(`${at}: the ${info.name.toLowerCase()} has no pitch, so it cannot glide.`)
  }
  if (note.lv !== undefined && (!num(note.lv) || note.lv < 0 || note.lv > 1)) {
    out.push(`${at} has a level of ${show(note.lv)}; a level goes from 0 to 1.`)
  }
  return out
}

function chainProblems(where, ops, holder) {
  if (ops === undefined) return []
  if (!Array.isArray(ops)) return [`${where} are not a list of steps.`]
  const out = []
  if (ops.length > SOUND_LIMITS.steps) {
    out.push(`${holder} holds ${SOUND_LIMITS.steps} edits, the most it can. Open Effects to remove some.`)
  }
  const ids = new Set()
  ops.forEach((op, k) => {
    const at = `${where}, step ${k + 1}`
    if (!isObj(op)) { out.push(`${at} is not an effect step.`); return }
    if (typeof op.type !== 'string' || !Object.prototype.hasOwnProperty.call(OPS, op.type)) {
      out.push(`${at}: ${show(op.type)} is not an effect the app knows.`)
    }
    if (op.id == null) out.push(`${at} has no id.`)
    else if (typeof op.id !== 'string' || !PART_RE.test(op.id)) out.push(`${at} has a broken id (${show(op.id)}): use letters, digits, - and _.`)
    else if (ids.has(op.id)) out.push(`${at} has the same id as another step (${show(op.id)}).`)
    else ids.add(op.id)
    if (op.on !== undefined && typeof op.on !== 'boolean') out.push(`${at} must be switched on or off (true or false).`)
    if (op.params !== undefined && !isObj(op.params)) out.push(`${at} has broken settings.`)
    const from = op.from
    const to = op.to
    if (from != null && (!num(from) || from < 0)) out.push(`${at} starts its part at ${show(from)}; a part starts at 0 s or later.`)
    if (to != null && (!num(to) || to < 0)) out.push(`${at} ends its part at ${show(to)}; a part ends at 0 s or later.`)
    if (num(from) && num(to) && to <= from) out.push(`${at} covers ${secs(from)} to ${secs(to)}, which is empty: the end must come after the start.`)
  })
  return out
}

function layerProblems(l, i) {
  const L = layerLabel(l, i)
  if (!isObj(l)) return [`${L} is not a layer.`]
  const out = []
  if (typeof l.id !== 'string' || !PART_RE.test(l.id)) out.push(`${L} has a broken id (${show(l.id)}): use letters, digits, - and _.`)
  if (l.name !== undefined && typeof l.name !== 'string') out.push(`${L} has a name that is not text.`)
  else if (typeof l.name === 'string' && l.name.length > SOUND_LIMITS.nameMax) out.push(`${L} has a name longer than ${SOUND_LIMITS.nameMax} characters.`)
  if (!KINDS.includes(l.kind)) out.push(`${L} is of an unknown kind (${show(l.kind)}); a layer is notes, audio or gen.`)
  if (!num(l.start) || l.start < 0 || l.start > SOUND_LIMITS.startMax) {
    out.push(`${L} starts at ${num(l.start) ? secs(l.start) : show(l.start)}; a layer can start from 0 to ${SOUND_LIMITS.startMax} s.`)
  }
  if (!num(l.gainDb) || l.gainDb < SOUND_LIMITS.gainMin || l.gainDb > SOUND_LIMITS.gainMax) {
    out.push(`${L} has a volume of ${num(l.gainDb) ? `${Math.round(l.gainDb * 10) / 10} dB` : show(l.gainDb)}; keep it from ${SOUND_LIMITS.gainMin} to +${SOUND_LIMITS.gainMax} dB.`)
  }
  for (const k of ['mute', 'solo']) {
    if (l[k] !== undefined && typeof l[k] !== 'boolean') out.push(`${L}: ${k} must be on or off (true or false).`)
  }
  if (l.kind === 'notes') {
    if (!Array.isArray(l.notes)) out.push(`${L} is a notes layer without a list of notes.`)
    else {
      if (l.notes.length > SOUND_LIMITS.notes) out.push(`${L} has ${l.notes.length} notes; a layer holds at most ${SOUND_LIMITS.notes}.`)
      l.notes.slice(0, SOUND_LIMITS.notes + 1).forEach((n, j) => out.push(...noteProblems(L, n, j)))
    }
  } else if (l.kind === 'audio') {
    const a = l.audio
    if (!isObj(a) || typeof a.file !== 'string' || !a.file) out.push(`${L} has no audio file yet.`)
    else if (!AUDIO_FILE_RE.test(a.file)) out.push(`${L} points at ${show(a.file)}; an uploaded file is named like “audio/9f2c0e1ab4.wav”.`)
    else if (!num(a.duration) || a.duration < 0) out.push(`${L} does not say how long its audio file is.`)
    else if (a.duration > SOUND_LIMITS.sourceSeconds) {
      out.push(`${L}'s audio file is ${Math.round(a.duration)} s long; a file can be at most ${SOUND_LIMITS.sourceSeconds / 60} minutes.`)
    }
  } else if (l.kind === 'gen') {
    const g = l.gen
    if (!isObj(g)) out.push(`${L} is a generated layer without generator settings.`)
    else {
      if (!isGenType(g.type)) {
        out.push(`${L} uses a generator the app does not have (${show(g.type)}). It has: ${genTypes()}.`)
      }
      if (g.params !== undefined && !isObj(g.params)) out.push(`${L} has broken generator settings.`)
      if (g.seed !== undefined && !num(g.seed)) out.push(`${L} has a seed that is not a number.`)
    }
  }
  out.push(...chainProblems(`${L}'s effects`, l.fx, L))
  return out
}

// How a chain changes the length of what it runs on, in seconds, as far as the
// contract's step definitions say (CONTRACT-2.md, "kit/fx"). Steps that only add
// a ring-out ('tail') are not counted; renderSound enforces the hard limit anyway.
function chainLength(len, ops) {
  for (const op of active(ops)) {
    const def = OPS[op.type]
    if (!def || !(len > 0)) continue
    let p
    try { p = clampParams(op.type, op.params) } catch { continue }
    const whole = op.from == null && op.to == null
    const a = whole ? 0 : Math.min(len, Math.max(0, Number(op.from) || 0))
    const b = whole ? len : Math.min(len, Math.max(a, op.to == null ? len : Number(op.to)))
    const seg = b - a
    if (seg <= 0) continue
    let next = seg
    switch (op.type) {
      case 'speed': next = seg / p.rate; break
      case 'stretch': next = seg * p.factor; break
      case 'pitch': next = p.keepLength ? seg : seg * 2 ** (-p.semitones / 12); break
      case 'repeat': next = seg * p.times + (p.gap || 0) * Math.max(0, p.times - 1); break
      case 'insertSilence': next = seg + p.length; break
      case 'cut': next = whole ? seg : 0; break
      default: break
    }
    if (!Number.isFinite(next) || next < 0) next = seg
    len = def.region === 'keep' && !whole ? next : len - seg + next
  }
  return len
}

function sourceSeconds(l) {
  if (l.kind === 'notes') return lengthOf({ notes: l.notes })
  if (l.kind === 'audio') return l.audio.duration
  return genSamples(l.gen, AUDIO_RATE, true).length / AUDIO_RATE
}

/**
 * Every problem with a sound, one plain sentence each ([] when it is fine): the
 * shape, the limits in SOUND_LIMITS, known kinds, instruments, generators and
 * effects, notes as kit/render.js reads them, and how long it would last.
 */
export function validateSound(sound) {
  if (!isObj(sound)) return ['This is not a sound: a sound is a set of layers and effects.']
  const out = []
  if (sound.v == null) out.push('This sound does not say which format it is saved in; the app reads format 2.')
  else if (sound.v !== 2) out.push(`This sound is saved in format ${show(sound.v)}; the app reads format 2.`)
  if (typeof sound.id !== 'string' || !ID_RE.test(sound.id)) out.push(`The sound's id ${show(sound.id)} must be 1 to 64 lower-case letters, digits, - or _.`)
  if (typeof sound.name !== 'string' || !sound.name.trim()) out.push('The sound needs a name.')
  else if (sound.name.length > SOUND_LIMITS.nameMax) out.push(`The sound's name is longer than ${SOUND_LIMITS.nameMax} characters.`)
  if (typeof sound.project !== 'string' || !ID_RE.test(sound.project)) out.push('The sound does not say which project it belongs to.')
  if (sound.slot != null && (typeof sound.slot !== 'string' || !PART_RE.test(sound.slot))) out.push('The sound\'s slot must be a slot id, or empty.')
  if (sound.tier != null && !Object.prototype.hasOwnProperty.call(TIERS, sound.tier)) {
    out.push(`${show(sound.tier)} is not a loudness level. Use ${Object.keys(TIERS).join(', ')}, or none.`)
  }
  if (sound.from != null && typeof sound.from !== 'string') out.push('The sound\'s "copied from" must be a name, or empty.')
  for (const k of ['created', 'updated']) {
    if (sound[k] != null && typeof sound[k] !== 'string') out.push(`The sound's ${k} time is broken.`)
  }

  const layers = sound.layers
  let layerOk = []
  if (!Array.isArray(layers)) out.push('The sound has no list of layers.')
  else {
    if (layers.length > SOUND_LIMITS.layers) out.push(`The sound has ${layers.length} layers; the most is ${SOUND_LIMITS.layers}.`)
    const ids = new Set()
    layerOk = layers.map((l, i) => {
      const problems = layerProblems(l, i)
      if (isObj(l) && typeof l.id === 'string' && l.id) {
        if (ids.has(l.id)) problems.push(`${layerLabel(l, i)} has the same id as another layer (${show(l.id)}).`)
        ids.add(l.id)
      }
      out.push(...problems)
      return problems.length === 0
    })
  }
  const masterProblems = Array.isArray(sound.fx)
    ? chainProblems('The master effects', sound.fx, 'This sound')
    : ['The sound has no list of master effects.']
  out.push(...masterProblems)

  // How long it would last, once everything that can be known is fine.
  if (Array.isArray(layers) && layerOk.every(Boolean)) {
    let end = 0
    let tooLong = false
    layers.forEach((l, i) => {
      let len
      try { len = chainLength(sourceSeconds(l), l.fx) } catch (e) {
        out.push(`${layerLabel(l, i)} cannot be made: ${e.message}`)
        tooLong = true
        return
      }
      if (len > SOUND_LIMITS.seconds + 1e-9) {
        out.push(`${layerLabel(l, i)} would last about ${secs(len)} with its effects; a layer can be at most ${SOUND_LIMITS.seconds} s.`)
        tooLong = true
      }
      end = Math.max(end, l.start + len)
    })
    if (!tooLong && !masterProblems.length) {
      const total = chainLength(end, sound.fx)
      if (total > SOUND_LIMITS.seconds + 1e-9) {
        out.push(`The sound would last about ${secs(total)}; a sound can be at most ${SOUND_LIMITS.seconds} s. Move a layer earlier or remove a step that makes it longer.`)
      }
    }
  }
  return out
}

// ---------------------------------------------------------------------------
// Render cache: least recently used, capped by total samples. Keys describe
// everything a result depends on, so a hit is always the same samples.

const MEMO = new Map()
const MEMO_BUDGET = 8_000_000 // samples (32 MB)
let memoSamples = 0

function memo(key, make) {
  const hit = MEMO.get(key)
  if (hit) {
    MEMO.delete(key)
    MEMO.set(key, hit)
    return hit
  }
  const value = make()
  MEMO.set(key, value)
  memoSamples += value.length
  while (memoSamples > MEMO_BUDGET && MEMO.size > 1) {
    const [k, old] = MEMO.entries().next().value
    MEMO.delete(k)
    memoSamples -= old.length
  }
  return value
}

/** Empty renderSound's cache (it is also bounded on its own, at about 32 MB). */
export function clearRenderCache() {
  MEMO.clear()
  memoSamples = 0
}

// Each preloaded audio array gets a number, so a new upload under the same file
// name is never mistaken for the old one.
const AUDIO_IDS = new WeakMap()
let audioCount = 0
function audioId(arr) {
  let id = AUDIO_IDS.get(arr)
  if (!id) AUDIO_IDS.set(arr, (id = ++audioCount))
  return id
}

function genSamples(gen, sampleRate, cached) {
  const make = () => {
    const out = generate(gen, sampleRate)
    if (!(out instanceof Float32Array)) throw new Error('the generator did not return audio.')
    return out
  }
  return cached ? memo(`g|${sampleRate}|${JSON.stringify([gen.type, gen.params ?? null, gen.seed ?? null])}`, make) : make()
}

// ---------------------------------------------------------------------------
// Rendering

function lookupAudio(audio, file) {
  if (!file || !audio) return null
  let a = null
  if (typeof audio === 'function') a = audio(file)
  else if (typeof audio.get === 'function') a = audio.get(file)
  else if (isObj(audio)) a = audio[file]
  if (!a) return null
  return a instanceof Float32Array ? a : Float32Array.from(a)
}

// Plays x (at sampleRate) `ratio` times faster: higher and shorter (ratio > 1),
// band-limited by kit/wav.js resample. Both rates stay within [sr / 4, sr].
function lift(x, ratio, sr) {
  return ratio >= 1 ? resample(x, sr, sr / ratio) : resample(x, sr * ratio, sr)
}

// The layer's source before any step, and a cache key for it ('' when uncached).
function source(layer, { audio, sampleRate, semitones, fileSemitones }, cached) {
  const fs = layer.kind === 'notes' ? 0 : fileSemitones
  const ratio = 2 ** (fs / 12)
  const fsKey = fs ? `|fs${fs}` : ''
  if (layer.kind === 'notes') {
    const notes = Array.isArray(layer.notes) ? layer.notes : []
    const make = () => render({ id: layer.name || layer.id, notes }, { sampleRate, semitones })
    if (!cached) return { samples: make(), key: '' }
    const key = `n|${sampleRate}|${semitones}|${JSON.stringify(notes)}`
    return { samples: memo(key, make), key }
  }
  if (layer.kind === 'audio') {
    const a = layer.audio || {}
    const found = lookupAudio(audio, a.file)
    if (!found) {
      // Not loaded (yet): silence as long as the file will play, so the timeline holds still.
      const n = Math.round((Math.min(Math.max(0, Number(a.duration) || 0), SOUND_LIMITS.sourceSeconds) * sampleRate) / ratio)
      return { samples: new Float32Array(n), key: cached ? `z|${n}` : '' }
    }
    if (sampleRate === AUDIO_RATE && !fs) return { samples: found, key: cached ? `a|${audioId(found)}` : '' }
    // One resampling pass does both: the file's rate to the render's, and the lift.
    const make = () => resample(found, AUDIO_RATE * ratio, sampleRate)
    if (!cached) return { samples: make(), key: '' }
    const key = `a|${audioId(found)}|${sampleRate}${fsKey}`
    return { samples: memo(key, make), key }
  }
  if (layer.kind === 'gen') {
    const samples = genSamples(layer.gen, sampleRate, cached)
    const key = cached ? `g|${sampleRate}|${JSON.stringify([layer.gen.type, layer.gen.params ?? null, layer.gen.seed ?? null])}` : ''
    if (!fs) return { samples, key }
    const make = () => lift(samples, ratio, sampleRate)
    if (!cached) return { samples: make(), key: '' }
    return { samples: memo(key + fsKey, make), key: key + fsKey }
  }
  throw new Error(`a layer is notes, audio or gen, not ${show(layer.kind)}.`)
}

// Runs a chain step by step (the same as kit/fx applyChain: steps switched off
// are skipped), checking the length after each step so a chain of stretches
// cannot run away with the memory. With a key, each step's result is cached.
function runChain(samples, sampleRate, ops, key) {
  let cur = samples
  ;(Array.isArray(ops) ? ops : []).forEach((op, k) => {
    if (!op || op.on === false) return
    const step = () => {
      const out = applyOp(cur, sampleRate, op)
      if (out.length > SOUND_LIMITS.sourceSeconds * sampleRate) {
        throw new Error(`step ${k + 1} made it ${secs(out.length / sampleRate)} long, far past the ${SOUND_LIMITS.seconds} s a sound may last.`)
      }
      return out
    }
    if (key) {
      key += `|${JSON.stringify([op.type, op.from ?? null, op.to ?? null, op.params ?? null])}`
      cur = memo(key, step)
    } else {
      cur = step()
    }
  })
  return { samples: cur, key }
}

function layerOut(layer, ctx, cached) {
  const src = source(layer, ctx, cached)
  const chain = runChain(src.samples, ctx.sampleRate, layer.fx, src.key)
  const db = num(layer.gainDb) ? layer.gainDb : 0
  let { samples, key } = chain
  if (db !== 0) {
    const make = () => {
      const g = dbToGain(db)
      const out = new Float32Array(samples.length)
      for (let i = 0; i < out.length; i++) out[i] = samples[i] * g
      return out
    }
    if (key) {
      key += `|db${db}`
      samples = memo(key, make)
    } else samples = make()
  }
  if (samples.length > SOUND_LIMITS.seconds * ctx.sampleRate + 1) {
    throw new Error(`with its effects it lasts ${secs(samples.length / ctx.sampleRate)}; a layer can be at most ${SOUND_LIMITS.seconds} s.`)
  }
  return { samples, key }
}

// How far fileSemitones may lift or drop a file: two octaves, a playback rate of 1/4 to 4.
const FILE_SEMITONES_MAX = 24

function context({ audio, sampleRate = SAMPLE_RATE, semitones = 0, fileSemitones } = {}) {
  if (!num(sampleRate) || sampleRate < 8000 || sampleRate > 384000) {
    throw new Error(`The sample rate must be from 8000 to 384000 Hz (got ${show(sampleRate)}).`)
  }
  if (!num(semitones)) throw new Error(`semitones must be a number (got ${show(semitones)}).`)
  const fs = fileSemitones === undefined || fileSemitones === null ? semitones : fileSemitones
  if (!num(fs)) throw new Error(`fileSemitones must be a number (got ${show(fileSemitones)}).`)
  const clamped = Math.max(-FILE_SEMITONES_MAX, Math.min(FILE_SEMITONES_MAX, fs))
  return { audio, sampleRate, semitones, fileSemitones: clamped === 0 ? 0 : clamped }
}

/**
 * One layer on its own, from its start (not placed in the mix): the notes
 * through kit/render.js, the audio file from `audio(file)` (a Float32Array at
 * 44.1 kHz the caller preloaded; missing = silence as long as the file), or the
 * generator through kit/gen.js; then its effect chain; then its gain.
 * Options: audio (function file -> samples, or a Map), sampleRate, semitones
 * (shifts every pitched note of a notes layer, the check-in's streak lift) and
 * fileSemitones (default: semitones; plays an audio or gen layer's source
 * 2^(fileSemitones / 12) times faster, higher and shorter, held to +/-24).
 * A new array every call.
 */
export function renderLayer(layer, opts = {}) {
  if (!isObj(layer)) throw new Error('renderLayer needs a layer.')
  const ctx = context(opts)
  const { samples } = layerOut(layer, ctx, false)
  // An audio layer with nothing to do hands back the caller's own array: copy it.
  return layer.kind === 'audio' && samples === lookupAudio(ctx.audio, layer.audio && layer.audio.file)
    ? Float32Array.from(samples)
    : samples
}

/**
 * The whole sound. Each layer is rendered (renderLayer), placed at its start,
 * and the layers you hear are summed: when any layer is soloed only the soloed
 * ones (solo beats mute), else every unmuted one. Then the master chain, then,
 * when the sound has a tier, kit/checks.js normalize to that tier's loudness.
 * -> { mix, layers: { [layer id]: samples, unplaced }, duration (s) }.
 * The mix lasts until the last layer you hear ends (with nothing heard, until the
 * last layer ends, in silence). Throws an Error with a plain sentence that names
 * the layer or the master step when something cannot be rendered.
 * Options as renderLayer, plus cache (default true).
 */
export function renderSound(sound, opts = {}) {
  const problems = validateSound(sound)
  if (problems.length) throw new Error(problems[0])
  const ctx = context(opts)
  const cached = opts.cache !== false
  const sr = ctx.sampleRate

  const layers = {}
  const placed = []
  const heard = new Set(audibleLayers(sound.layers))
  sound.layers.forEach((layer, i) => {
    let out
    try { out = layerOut(layer, ctx, cached) } catch (e) {
      throw new Error(`${layerLabel(layer, i)}: ${e.message}`)
    }
    layers[layer.id] = out.samples
    placed.push({ layer, offset: Math.round(layer.start * sr), ...out })
  })

  const playing = placed.filter((p) => heard.has(p.layer))
  const extentOf = (list) => list.reduce((m, p) => Math.max(m, p.offset + p.samples.length), 0)
  const length = playing.length ? extentOf(playing) : extentOf(placed)
  let mixKey = cached && playing.every((p) => p.key) ? `m|${length}` : ''
  const mixed = () => {
    const mix = new Float32Array(length)
    for (const { offset, samples } of playing) {
      for (let i = 0, n = samples.length; i < n; i++) mix[offset + i] += samples[i]
    }
    return mix
  }
  let mix
  if (mixKey) {
    for (const p of playing) mixKey += `|${p.offset}:${p.key}`
    mix = memo(mixKey, mixed)
  } else {
    mix = mixed()
  }

  let out = mix
  if (length) {
    try { out = runChain(mix, sr, sound.fx, mixKey).samples } catch (e) {
      throw new Error(`The master effects: ${e.message}`)
    }
  }
  if (out.length > SOUND_LIMITS.seconds * sr + 1) {
    throw new Error(`The sound lasts ${secs(out.length / sr)}; a sound can be at most ${SOUND_LIMITS.seconds} s.`)
  }
  out = sound.tier ? normalize(out, sound.tier, sr) : Float32Array.from(out)
  return { mix: out, layers, duration: out.length / sr }
}

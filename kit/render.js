// Turns a recipe into samples.
//
//   render(recipe, { sampleRate, semitones, detune, seed }) -> Float32Array, mono
//
// A recipe is { id, moment, label, notes: [{ v, n, at, len, lv, to }] } (see
// CONTRACT.md). The result is not normalized: loudness comes from the moment's
// tier, applied by checks.js `normalize`. The same recipe and options always
// give the same samples; noise is seeded per note from `seed`.
//
// Pure ES module: no dependencies, no DOM, no Node built-ins.

import { hz, isNote } from './notes.js'
import { VOICES, TAIL, mulberry32 } from './voices.js'

export const SAMPLE_RATE = 44100

/** The nine instruments. Pitched ones take a note name (and may glide with `to`); the others take a mode. */
export const INSTRUMENTS = Object.freeze({
  pan: Object.freeze({ pitched: true, glide: true, name: 'Steel pan' }),
  bell: Object.freeze({ pitched: true, glide: true, name: 'Bell' }),
  glint: Object.freeze({ pitched: true, glide: true, name: 'Glint' }),
  coin: Object.freeze({ pitched: true, glide: true, name: 'Coin' }),
  thump: Object.freeze({ pitched: true, glide: true, name: 'Stamp thump' }),
  wood: Object.freeze({ pitched: true, glide: true, name: 'Wood block' }),
  pluck: Object.freeze({ pitched: true, glide: true, name: 'Plucked string' }),
  paper: Object.freeze({ pitched: false, modes: Object.freeze(['up', 'down', 'tap']), name: 'Paper' }),
  wave: Object.freeze({ pitched: false, modes: Object.freeze(['swell', 'lap']), name: 'Wave' }),
})

// The longest sound the engine will make, so a typo (len: 400) cannot ask for gigabytes.
const MAX_SECONDS = 60

function where(recipe, i, note) {
  const id = recipe && typeof recipe.id === 'string' ? ` of "${recipe.id}"` : ''
  const v = note && typeof note === 'object' ? note.v : undefined
  const n = note && typeof note === 'object' ? note.n : undefined
  const at = note && typeof note === 'object' && Number.isFinite(note.at) ? ` at ${note.at} s` : ''
  return `Note ${i + 1}${id} (${JSON.stringify(v)} ${JSON.stringify(n)}${at})`
}

function notesOf(recipe) {
  if (!recipe || typeof recipe !== 'object' || !Array.isArray(recipe.notes)) {
    throw new Error('A recipe needs a notes array: { notes: [{ v, n, at, len, lv }] }.')
  }
  return recipe.notes
}

function checkTiming(recipe, note, i) {
  if (!note || typeof note !== 'object') throw new Error(`${where(recipe, i, note)}: not a note object.`)
  if (typeof note.at !== 'number' || !Number.isFinite(note.at) || note.at < 0) {
    throw new Error(`${where(recipe, i, note)}: "at" must be a number of seconds, 0 or more (got ${JSON.stringify(note.at)}).`)
  }
  if (typeof note.len !== 'number' || !Number.isFinite(note.len) || note.len <= 0) {
    throw new Error(`${where(recipe, i, note)}: "len" must be a number of seconds above 0 (got ${JSON.stringify(note.len)}).`)
  }
}

function checkNote(recipe, note, i) {
  checkTiming(recipe, note, i)
  const info = INSTRUMENTS[note.v]
  if (!info || !Object.prototype.hasOwnProperty.call(INSTRUMENTS, note.v)) {
    throw new Error(`${where(recipe, i, note)}: unknown instrument ${JSON.stringify(note.v)}. Known: ${Object.keys(INSTRUMENTS).join(', ')}.`)
  }
  if (info.pitched) {
    if (!isNote(note.n)) {
      throw new Error(`${where(recipe, i, note)}: bad note ${JSON.stringify(note.n)}. ${note.v} is pitched and needs a note name like Eb5 (letter, optional b, octave; flats only).`)
    }
    if (note.to !== undefined && note.to !== null && !isNote(note.to)) {
      throw new Error(`${where(recipe, i, note)}: bad glide target "to" ${JSON.stringify(note.to)}. It needs a note name like Bb5.`)
    }
  } else {
    if (!info.modes.includes(note.n)) {
      throw new Error(`${where(recipe, i, note)}: bad mode ${JSON.stringify(note.n)}. ${note.v} takes one of: ${info.modes.join(', ')}.`)
    }
    if (note.to !== undefined && note.to !== null) {
      throw new Error(`${where(recipe, i, note)}: ${note.v} is not pitched, so it cannot glide ("to" ${JSON.stringify(note.to)}).`)
    }
  }
  const lv = note.lv === undefined ? 1 : note.lv
  if (typeof lv !== 'number' || !Number.isFinite(lv) || lv < 0 || lv > 1) {
    throw new Error(`${where(recipe, i, note)}: "lv" must be a number from 0 to 1 (got ${JSON.stringify(note.lv)}).`)
  }
}

/** Seconds the recipe lasts: the latest at + len, plus the 10 ms end fade. 0.01 for no notes. */
export function lengthOf(recipe) {
  const notes = notesOf(recipe)
  let end = 0
  notes.forEach((note, i) => {
    checkTiming(recipe, note, i)
    end = Math.max(end, note.at + note.len)
  })
  return end + TAIL
}

// Each note gets its own noise seed from the render seed and what the note is
// (instrument, note, length, and how many identical notes came before it), so
// editing one note never changes the texture of another.
function seedOf(seed, note, repeat) {
  let h = (seed ^ 0x811c9dc5) >>> 0
  const key = `${note.v}|${note.n}|${note.len}|${repeat}`
  for (let i = 0; i < key.length; i++) {
    h ^= key.charCodeAt(i)
    h = Math.imul(h, 0x01000193)
  }
  return h >>> 0
}

/**
 * Renders a recipe: mono samples, length ceil(lengthOf(recipe) * sampleRate),
 * not normalized. `semitones` shifts every pitched note, `detune` is a ratio
 * offset of the whole sound (0.03 = 3% sharp; the paper and wave move their
 * filters by it), `seed` picks the noise. Throws a clear Error on a bad note.
 */
export function render(recipe, { sampleRate = SAMPLE_RATE, semitones = 0, detune = 0, seed = 1 } = {}) {
  if (!Number.isFinite(sampleRate) || sampleRate < 8000 || sampleRate > 384000) {
    throw new Error(`sampleRate must be a number from 8000 to 384000 (got ${JSON.stringify(sampleRate)}).`)
  }
  if (!Number.isFinite(semitones)) throw new Error(`semitones must be a number (got ${JSON.stringify(semitones)}).`)
  if (!Number.isFinite(detune) || detune <= -1) throw new Error(`detune must be a number above -1 (got ${JSON.stringify(detune)}).`)
  if (!Number.isFinite(seed)) throw new Error(`seed must be a number (got ${JSON.stringify(seed)}).`)

  const notes = notesOf(recipe)
  notes.forEach((note, i) => checkNote(recipe, note, i))
  const seconds = lengthOf(recipe)
  if (seconds > MAX_SECONDS) throw new Error(`The recipe lasts ${seconds.toFixed(2)} s; the engine renders at most ${MAX_SECONDS} s.`)

  const out = new Float32Array(Math.ceil(seconds * sampleRate))
  const shift = 2 ** (semitones / 12) * (1 + detune)
  const seen = new Map()
  const base = Math.trunc(seed) | 0
  for (let i = 0; i < notes.length; i++) {
    const note = notes[i]
    const info = INSTRUMENTS[note.v]
    const key = `${note.v}|${note.n}|${note.len}`
    const repeat = seen.get(key) || 0
    seen.set(key, repeat + 1)
    VOICES[note.v](out, {
      at: note.at,
      len: note.len,
      lv: note.lv === undefined ? 1 : note.lv,
      f: info.pitched ? hz(note.n) * shift : 0,
      f1: info.pitched && note.to ? hz(note.to) * shift : 0,
      mode: info.pitched ? null : note.n,
      detune,
      sr: sampleRate,
      rand: mulberry32(seedOf(base, note, repeat)),
    })
  }
  return out
}

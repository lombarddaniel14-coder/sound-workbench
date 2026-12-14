// Note names and pitches for the sound kit.
//
// Equal temperament from A4 = 440 Hz. A note name is a letter A-G, an optional
// flat `b`, and a one-digit octave: 'Eb5', 'Bb4', 'G5', 'C6'. Sharps are not
// accepted: the kit spells every note with flats (it lives in E flat), so one
// pitch has one name and the key check compares names directly.
//
// Pure ES module: no dependencies, no DOM, no Node built-ins.

export const A4 = 440

const NAME = /^([A-G])(b?)([0-9])$/
const FROM_C = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 }
const FLATS = ['C', 'Db', 'D', 'Eb', 'E', 'F', 'Gb', 'G', 'Ab', 'A', 'Bb', 'B']

// The lowest and highest MIDI numbers a one-digit octave can name (C0, B9).
const LOWEST = 12
const HIGHEST = 131

/** True for a note name like 'Bb4'; false for anything else ('up', 'C#5', 5). */
export function isNote(s) {
  return typeof s === 'string' && NAME.test(s)
}

/** The MIDI number of a note name: 'A4' -> 69, 'Eb4' -> 63. Throws on a bad name. */
export function midiOf(note) {
  const m = typeof note === 'string' ? NAME.exec(note) : null
  if (!m) {
    const hint = typeof note === 'string' && /^[A-G]#[0-9]$/.test(note)
      ? ' Sharps are not used: write the flat above (C#5 is Db5).'
      : ''
    throw new Error(
      `Not a note name: ${JSON.stringify(note)}. Expected a letter A-G, an optional b and a one-digit octave, like Eb5.${hint}`,
    )
  }
  return 12 * (Number(m[3]) + 1) + FROM_C[m[1]] - (m[2] ? 1 : 0)
}

/** The frequency in Hz of a note name: 'Eb5' -> 622.25. Throws on a bad name. */
export function hz(note) {
  return A4 * 2 ** ((midiOf(note) - 69) / 12)
}

/** The name of a MIDI number, spelled with flats: 63 -> 'Eb4', 61 -> 'Db4'. */
export function noteName(midi) {
  if (!Number.isInteger(midi) || midi < LOWEST || midi > HIGHEST) {
    throw new Error(`No note name for MIDI ${JSON.stringify(midi)}: expected a whole number from ${LOWEST} (C0) to ${HIGHEST} (B9).`)
  }
  return FLATS[midi % 12] + (Math.floor(midi / 12) - 1)
}

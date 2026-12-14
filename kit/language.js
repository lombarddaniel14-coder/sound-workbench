// The sound language of Outposts: the rules every sound obeys.
//
// One key, five families, four loudness tiers, the band a phone speaker plays,
// a peak ceiling and the check-in's climb with the streak. Pure data plus one
// pure function; no imports, no DOM, no Node built-ins, so it runs unchanged
// in a browser, in Node and (later) inside the game as src/sound/kit/.
//
// Everything exported is frozen: a rule is read, never changed at run time.

const deepFreeze = (o) => {
  for (const v of Object.values(o)) if (v && typeof v === 'object') deepFreeze(v)
  return Object.freeze(o)
}

/** One key for every sound, so one ringing over another never clashes. */
export const KEY = deepFreeze({
  name: 'E♭ major pentatonic',
  pitchClasses: ['Eb', 'F', 'G', 'Bb', 'C'],
})

/** Five families, one instrument set each. */
export const FAMILIES = deepFreeze({
  touch: { name: 'Touch', instrument: 'Wood' },
  paper: { name: 'Paper', instrument: 'Paper and a soft bell' },
  clan: { name: 'Clan', instrument: 'Plucked strings, bell' },
  sea: { name: 'Sea', instrument: 'Waves, harbour bell' },
  progress: { name: 'Progress', instrument: 'Steel pan and coins' },
})

/**
 * Four loudness tiers. `db` is where the loudest 300 ms sits (RMS dBFS, the
 * game's own leveling method); `maxLen` is the longest a sound of that tier
 * may ring, in seconds (a moment can set a shorter one).
 */
export const TIERS = deepFreeze({
  big: { db: -20, name: 'Big moment', maxLen: 2.0 },
  small: { db: -24, name: 'Smaller moment', maxLen: 1.2 },
  notice: { db: -28, name: 'Notice or refusal', maxLen: 0.8 },
  tap: { db: -32, name: 'Tap or sheet', maxLen: 0.3 },
})

/** The band a phone speaker plays, in Hz, and the share of energy that must sit in it. */
export const BAND = deepFreeze({ low: 300, high: 6000, minShare: 0.7 })

/** No sample may peak above this, in dBFS. */
export const PEAK_CEILING_DB = -1

/** Semitones the check-in is lifted per streak day; recipes allow a full octave. */
export const CHECKIN_STEPS = deepFreeze([0, 2, 4, 5, 7, 9, 11, 12])

/**
 * Pure: the semitones a check-in is lifted on streak day `streak` (1, 2, 3...).
 * Below 1, or not a number: 0. Past the last step it holds the octave.
 */
export function stepFor(streak) {
  const n = Math.floor(Number(streak))
  if (!(n >= 1)) return 0
  return CHECKIN_STEPS[Math.min(n, CHECKIN_STEPS.length) - 1]
}

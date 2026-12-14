// The candidate sounds: three recipes for each of the 23 moments.
//
// The letters are three directions across the whole game, so a set can be
// picked whole (all-B, say) and still sound like one game:
//   a  Island  the proposal's direction, refined: wood for touch, paper and a
//              soft bell, plucked strings for the clan, waves with a harbour
//              bell, steel pan and coins for progress. checkin-a and
//              approved-a are the two sounds composed for the game today
//              (scripts/sounds/compose-checkin.mjs and compose-approved.mjs),
//              note for note and at their timings. Two differences: the
//              stamp's thump starts on F4, an octave over the file's 170 Hz,
//              where a phone speaker plays it (the website's cue already
//              does); and the files hold their landing with a soft knee
//              (tanh) and cut it at 1.05 s and 1.3 s, which a recipe cannot,
//              so here the landing rings out to -60 dB inside the 2 s cap, a
//              little faster, with the bell, coins and glitter lifted about
//              2 dB to stand where the knee put them.
//   b  Bright  crisper, quicker and higher: more glint and coin sparkle,
//              shorter tails, a little arcade energy; in key, never harsh.
//   c  Soft    rounder and gentler: more bell and wood, lower in the phone
//              band, unhurried; for someone checking in at night.
//
// Inside a family the sounds share a motif, and a bigger moment is a bigger
// version of a smaller one: progress builds on the E flat chord run
// (Eb-G-Bb-Eb) and its coin ping (Bb6 then Eb7), the clan on a short rising
// pluck figure, the sea on a harbour bell over the water.
//
// `len` is the time a note takes to fall 60 dB (CONTRACT.md), so a struck
// note's len is about 7 times its decay constant: the check-in's run notes
// ring 1.1 s, its landing 1.7 s, a glint 0.38 s.
//
// Every recipe passes every check in checks.js on its normalized render
// (kit/test/candidates.test.mjs); the check-in's three at every lift from 0
// to 12 semitones too. Pure data, no imports.

/** One note: instrument, note or mode, start s, len s (to -60 dB), level, glide target. */
const N = (v, n, at, len, lv = 1, to) => (to ? { v, n, at, len, lv, to } : { v, n, at, len, lv })

const R = (id, label, notes) => ({ id, moment: id.slice(0, id.lastIndexOf('-')), label, notes })

export const CANDIDATES = [
  // ---------------------------------------------------------------- Touch: wood
  // Tap: one knock on wood, the sound heard most, so the shortest and quietest.
  R('tap-a', 'One wood tick', [
    N('wood', 'Bb5', 0, 0.1, 1),
  ]),
  R('tap-b', 'Bright tick', [
    N('wood', 'Eb6', 0, 0.06, 1),
    N('glint', 'Bb7', 0, 0.05, 0.45),
  ]),
  R('tap-c', 'Soft knock', [
    N('wood', 'G5', 0, 0.11, 1),
    N('bell', 'Eb6', 0.004, 0.1, 0.22),
  ]),

  // Switch: the tap's knock doubled, two ticks stepping up.
  R('toggle-a', 'Two wood ticks', [
    N('wood', 'G5', 0, 0.06, 0.8),
    N('wood', 'Bb5', 0.035, 0.085, 1),
  ]),
  R('toggle-b', 'Quick click up', [
    N('wood', 'Bb5', 0, 0.04, 0.75),
    N('wood', 'Eb6', 0.022, 0.07, 1),
    N('glint', 'Eb7', 0.022, 0.06, 0.4),
  ]),
  R('toggle-c', 'Soft two-step', [
    N('wood', 'Eb5', 0, 0.07, 0.8),
    N('wood', 'G5', 0.05, 0.07, 1),
    N('bell', 'G5', 0.05, 0.07, 0.3),
  ]),

  // Key button: rounder and lower than a tap, the button that does the thing.
  R('press-a', 'Clay key knock', [
    N('wood', 'Eb5', 0, 0.12, 1),
    N('glint', 'Eb7', 0, 0.06, 0.35),
  ]),
  R('press-b', 'Bright key pop', [
    N('wood', 'G5', 0, 0.06, 0.8),
    N('wood', 'C6', 0.025, 0.08, 1),
    N('glint', 'G7', 0.025, 0.05, 0.45),
    N('glint', 'Eb8', 0.06, 0.05, 0.3),
  ]),
  R('press-c', 'Soft clay press', [
    N('wood', 'Bb4', 0, 0.12, 1),
    N('bell', 'Eb5', 0.008, 0.11, 0.35),
  ]),

  // Pick a house: a tick that lifts a fourth, the island answering the finger.
  R('select-a', 'Wood tick up', [
    N('wood', 'Bb5', 0, 0.07, 1),
    N('wood', 'Eb6', 0.045, 0.075, 0.9),
  ]),
  R('select-b', 'Bright pick', [
    N('wood', 'Eb6', 0, 0.05, 0.9),
    N('wood', 'G6', 0.03, 0.06, 1),
    N('glint', 'Bb7', 0.03, 0.06, 0.45),
  ]),
  R('select-c', 'Soft pick, bell', [
    N('wood', 'G5', 0, 0.08, 0.9),
    N('bell', 'Bb5', 0.04, 0.08, 0.5),
  ]),

  // ------------------------------------------------- Paper: paper and a soft bell
  // Sheet opens: a page swished up.
  R('sheetOpen-a', 'Page swish up', [
    N('paper', 'up', 0, 0.2, 1),
  ]),
  R('sheetOpen-b', 'Quick swish, click', [
    N('paper', 'up', 0, 0.12, 1),
    N('wood', 'Eb6', 0.1, 0.05, 0.35),
  ]),
  R('sheetOpen-c', 'Slow swish, bell', [
    N('paper', 'up', 0, 0.26, 0.9),
    N('bell', 'Bb5', 0.12, 0.17, 0.25),
  ]),

  // Sheet closes: the same page the other way.
  R('sheetClose-a', 'Page swish down', [
    N('paper', 'down', 0, 0.18, 1),
  ]),
  R('sheetClose-b', 'Quick swish, click', [
    N('paper', 'down', 0, 0.1, 1),
    N('wood', 'Bb5', 0.08, 0.05, 0.35),
  ]),
  R('sheetClose-c', 'Slow swish, low bell', [
    N('paper', 'down', 0, 0.24, 0.9),
    N('bell', 'G5', 0.1, 0.19, 0.22),
  ]),

  // Notice: a note pinned up, then a bell.
  R('notice-a', 'Paper tap, bell', [
    N('paper', 'tap', 0, 0.06, 0.8),
    N('bell', 'Bb5', 0.04, 0.7, 0.8),
  ]),
  R('notice-b', 'Tap, bright ding', [
    N('paper', 'tap', 0, 0.05, 0.7),
    N('bell', 'Eb6', 0.03, 0.45, 0.8),
    N('glint', 'Bb7', 0.03, 0.2, 0.45),
  ]),
  R('notice-c', 'Swish, two soft bells', [
    N('paper', 'up', 0, 0.14, 0.35),
    N('bell', 'Eb5', 0.08, 0.6, 0.75),
    N('bell', 'G5', 0.17, 0.6, 0.65),
  ]),

  // Didn't go through: a gentle fall, never a buzz.
  R('error-a', 'Two falling knocks', [
    N('paper', 'tap', 0, 0.05, 0.4),
    N('wood', 'G5', 0, 0.3, 1),
    N('wood', 'Eb5', 0.14, 0.5, 0.9),
  ]),
  R('error-b', 'Quick three-step down', [
    N('paper', 'down', 0, 0.12, 0.5),
    N('wood', 'C6', 0, 0.1, 0.8),
    N('wood', 'Bb5', 0.045, 0.1, 0.85),
    N('wood', 'G5', 0.09, 0.3, 1),
  ]),
  R('error-c', 'Soft bell fall', [
    N('paper', 'down', 0, 0.22, 0.35),
    N('bell', 'G5', 0.02, 0.5, 0.7),
    N('bell', 'Eb5', 0.17, 0.6, 0.8),
  ]),

  // ------------------------------------------------- Clan: plucked strings, bell
  // Line sent: the clan figure in one gesture, a pluck going up.
  R('send-a', 'Pluck slide up', [
    N('pluck', 'Eb5', 0, 0.28, 1, 'Bb5'),
  ]),
  R('send-b', 'Two quick plucks', [
    N('pluck', 'Bb5', 0, 0.12, 0.8),
    N('pluck', 'Eb6', 0.05, 0.22, 1),
    N('glint', 'Bb7', 0.05, 0.15, 0.3),
  ]),
  R('send-c', 'Soft pluck, bell', [
    N('pluck', 'Bb4', 0, 0.26, 0.8, 'Eb5'),
    N('bell', 'Eb5', 0.06, 0.22, 0.4),
  ]),

  // Line arrives: a pluck and a bell ringing in.
  R('receive-a', 'Pluck and bell', [
    N('pluck', 'Bb5', 0, 0.35, 0.9),
    N('bell', 'Eb6', 0.1, 0.65, 0.8),
  ]),
  R('receive-b', 'Bright pluck ding', [
    N('glint', 'Bb7', 0, 0.15, 0.35),
    N('pluck', 'G6', 0, 0.18, 0.7),
    N('pluck', 'Eb6', 0.06, 0.4, 1),
  ]),
  R('receive-c', 'Soft ding-dong', [
    N('bell', 'Bb5', 0, 0.6, 0.8),
    N('bell', 'G5', 0.14, 0.65, 0.8),
    N('pluck', 'Eb5', 0.14, 0.3, 0.4),
  ]),

  // New friend: the clan figure, three plucks up the chord.
  R('friend-a', 'Three plucks up', [
    N('pluck', 'Eb5', 0, 0.5, 0.9),
    N('pluck', 'G5', 0.075, 0.5, 0.9),
    N('pluck', 'Bb5', 0.15, 0.9, 1),
    N('bell', 'Eb6', 0.15, 0.9, 0.35),
  ]),
  R('friend-b', 'Quick pluck trio', [
    N('pluck', 'Bb5', 0, 0.2, 0.85),
    N('pluck', 'Eb6', 0.05, 0.2, 0.9),
    N('pluck', 'G6', 0.1, 0.45, 1),
    N('glint', 'Bb7', 0.1, 0.25, 0.5),
    N('glint', 'Eb8', 0.17, 0.2, 0.35),
  ]),
  R('friend-c', 'Soft plucks, bell', [
    N('pluck', 'Bb4', 0, 0.5, 0.8),
    N('pluck', 'Eb5', 0.11, 0.55, 0.85),
    N('pluck', 'G5', 0.22, 0.5, 0.5),
    N('bell', 'G5', 0.22, 0.95, 0.6),
  ]),

  // Neighbour's goal: the friend figure carried on to the octave, with a bell.
  R('cheer-a', 'Pluck run, bell', [
    N('pluck', 'Eb5', 0, 0.6, 0.85),
    N('pluck', 'G5', 0.07, 0.6, 0.85),
    N('pluck', 'Bb5', 0.14, 0.6, 0.9),
    N('pluck', 'Eb6', 0.21, 1.5, 1),
    N('pluck', 'Bb5', 0.21, 1.2, 0.5),
    N('bell', 'Eb6', 0.21, 1.6, 0.45),
    N('glint', 'Bb6', 0.3, 0.38, 0.6),
    N('glint', 'Eb7', 0.4, 0.38, 0.5),
  ]),
  R('cheer-b', 'Fast pluck fanfare', [
    N('pluck', 'Eb5', 0, 0.3, 0.75),
    N('pluck', 'G5', 0.045, 0.3, 0.8),
    N('pluck', 'Bb5', 0.09, 0.3, 0.85),
    N('pluck', 'Eb6', 0.135, 0.3, 0.9),
    N('pluck', 'G6', 0.18, 1.0, 1),
    N('pluck', 'Eb6', 0.18, 0.8, 0.5),
    N('glint', 'Eb7', 0.22, 0.3, 0.55),
    N('glint', 'Bb7', 0.28, 0.3, 0.5),
    N('glint', 'G7', 0.34, 0.3, 0.45),
    N('glint', 'Eb8', 0.4, 0.3, 0.4),
  ]),
  R('cheer-c', 'Rolled plucks, bells', [
    N('pluck', 'Bb4', 0, 0.8, 0.75),
    N('pluck', 'Eb5', 0.1, 0.8, 0.8),
    N('pluck', 'G5', 0.2, 0.9, 0.85),
    N('pluck', 'Bb5', 0.3, 1.4, 0.9),
    N('bell', 'Eb6', 0.3, 1.6, 0.6),
    N('bell', 'Bb5', 0.42, 1.4, 0.45),
  ]),

  // ------------------------------------------------- Sea: waves, harbour bell
  // Set sail: the sea rising, the harbour bell behind.
  R('sail-a', 'Swell, harbour bell', [
    N('wave', 'swell', 0, 1.15, 1),
    N('bell', 'Eb5', 0.4, 0.78, 0.45),
  ]),
  R('sail-b', 'Quick swell, two bells', [
    N('wave', 'swell', 0, 0.75, 1),
    N('bell', 'Bb5', 0.2, 0.6, 0.55),
    N('bell', 'Eb6', 0.3, 0.55, 0.4),
    N('glint', 'Bb7', 0.34, 0.3, 0.25),
  ]),
  R('sail-c', 'Slow swell, buoy bell', [
    N('wave', 'swell', 0, 1.18, 1),
    N('bell', 'Bb4', 0.35, 0.8, 0.35),
    N('bell', 'Eb5', 0.6, 0.58, 0.35),
  ]),

  // Arrive: a lap at the quay, the harbour bell answering.
  R('arrive-a', 'Wave lap, two bells', [
    N('wave', 'lap', 0, 0.8, 0.8),
    N('bell', 'Eb5', 0.3, 0.8, 0.8),
    N('bell', 'Bb5', 0.42, 0.75, 0.6),
  ]),
  R('arrive-b', 'Quick lap, bright bells', [
    N('wave', 'lap', 0, 0.5, 0.8),
    N('bell', 'Bb5', 0.15, 0.5, 0.8),
    N('bell', 'Eb6', 0.23, 0.55, 0.7),
    N('glint', 'Bb6', 0.23, 0.3, 0.4),
  ]),
  R('arrive-c', 'Long lap, low bells', [
    N('wave', 'lap', 0, 1.0, 0.8),
    N('bell', 'G5', 0.35, 0.8, 0.55),
    N('bell', 'Eb5', 0.5, 0.7, 0.55),
  ]),

  // Move in: a knock at the door, then the harbour bell's chord.
  R('settle-a', 'Knock knock, bells', [
    N('wood', 'Bb4', 0, 0.1, 1),
    N('wood', 'Bb4', 0.13, 0.1, 1),
    N('wave', 'lap', 0.25, 0.9, 0.3),
    N('bell', 'Eb5', 0.32, 0.85, 0.7),
    N('bell', 'G5', 0.32, 0.85, 0.5),
  ]),
  R('settle-b', 'Quick knocks, chime', [
    N('wood', 'Eb5', 0, 0.08, 1),
    N('wood', 'Eb5', 0.09, 0.08, 1),
    N('bell', 'Bb5', 0.2, 0.6, 0.6),
    N('bell', 'Eb6', 0.2, 0.65, 0.7),
    N('glint', 'Bb6', 0.25, 0.3, 0.4),
  ]),
  R('settle-c', 'Soft knocks, warm bells', [
    N('wood', 'Bb4', 0, 0.14, 0.8),
    N('wood', 'Bb4', 0.18, 0.14, 0.8),
    N('bell', 'Bb4', 0.4, 0.78, 0.6),
    N('bell', 'Eb5', 0.4, 0.78, 0.8),
    N('bell', 'G5', 0.48, 0.7, 0.5),
  ]),

  // ------------------------------------------------- Progress: steel pan and coins
  // Check-in: a run up the E flat chord to the octave, a bell on top, glitter
  // and the coin ping. -a is the game's composed check-in, note for note.
  R('checkin-a', 'Steel-drum run', [
    N('pan', 'Bb4', 0, 1.1, 0.5),
    N('pan', 'Eb5', 0.066, 1.1, 0.6),
    N('pan', 'G5', 0.132, 1.1, 0.7),
    N('pan', 'Bb5', 0.198, 1.1, 0.8),
    N('pan', 'Eb6', 0.276, 2.35, 1),
    N('pan', 'Eb5', 0.276, 2.35, 0.5),
    N('bell', 'Eb6', 0.276, 2.35, 0.4),
    N('glint', 'G7', 0.338, 0.38, 0.28),
    N('coin', 'Bb6', 0.376, 0.24, 0.55),
    N('glint', 'Eb8', 0.421, 0.38, 0.25),
    N('coin', 'Eb7', 0.446, 1.38, 0.55),
    N('glint', 'Bb7', 0.47, 0.38, 0.22),
    N('glint', 'Eb7', 0.555, 0.38, 0.19),
    N('glint', 'G7', 0.614, 0.38, 0.16),
    N('glint', 'Bb7', 0.703, 0.38, 0.14),
  ]),
  R('checkin-b', 'Quick run, sparkle', [
    N('pan', 'Eb5', 0, 0.75, 0.55),
    N('pan', 'G5', 0.048, 0.75, 0.65),
    N('pan', 'Bb5', 0.096, 0.75, 0.75),
    N('pan', 'C6', 0.144, 0.75, 0.8),
    N('pan', 'Eb6', 0.2, 1.25, 1),
    N('pan', 'Bb5', 0.2, 1.0, 0.4),
    N('glint', 'G7', 0.2, 0.38, 0.4),
    N('coin', 'Eb7', 0.26, 0.24, 0.5),
    N('glint', 'Bb7', 0.29, 0.38, 0.32),
    N('coin', 'G7', 0.31, 0.9, 0.5),
    N('glint', 'Eb7', 0.35, 0.38, 0.3),
    N('glint', 'Eb8', 0.4, 0.38, 0.28),
    N('glint', 'G7', 0.46, 0.38, 0.25),
    N('glint', 'Bb7', 0.52, 0.38, 0.22),
    N('glint', 'Eb8', 0.58, 0.38, 0.18),
    N('glint', 'G7', 0.65, 0.38, 0.15),
  ]),
  R('checkin-c', 'Marimba run, bell', [
    N('wood', 'Eb5', 0, 0.9, 0.6),
    N('wood', 'G5', 0.08, 0.9, 0.7),
    N('wood', 'Bb5', 0.16, 0.9, 0.8),
    N('bell', 'Eb6', 0.25, 1.7, 0.9),
    N('wood', 'Eb6', 0.25, 1.3, 0.8),
    N('wood', 'Eb5', 0.25, 1.3, 0.4),
    N('glint', 'G7', 0.32, 0.38, 0.15),
    N('glint', 'Eb7', 0.45, 0.38, 0.12),
    N('glint', 'Bb7', 0.58, 0.38, 0.1),
  ]),

  // Proof approved: a stamp lands and the chord rings on it. -a is the game's
  // composed sound, with the thump pitched where a phone plays it (F4).
  R('approved-a', 'Stamp and chord', [
    N('thump', 'F4', 0, 0.41, 1),
    N('pan', 'Eb5', 0.045, 1.52, 0.5),
    N('pan', 'G5', 0.045, 1.52, 0.5),
    N('pan', 'Bb5', 0.045, 1.52, 0.5),
    N('pan', 'Eb6', 0.045, 1.9, 0.8),
    N('pan', 'Eb4', 0.045, 1.9, 0.32),
    N('bell', 'Eb6', 0.045, 1.95, 0.36),
    N('glint', 'Bb7', 0.152, 0.38, 0.25),
    N('coin', 'Bb6', 0.165, 0.24, 0.45),
    N('glint', 'Eb8', 0.235, 0.38, 0.22),
    N('coin', 'Eb7', 0.235, 1.38, 0.45),
    N('glint', 'G7', 0.31, 0.38, 0.19),
    N('glint', 'Eb7', 0.38, 0.38, 0.16),
    N('glint', 'Bb7', 0.47, 0.38, 0.13),
  ]),
  R('approved-b', 'Quick stamp, bright chord', [
    N('thump', 'Bb4', 0, 0.25, 0.9),
    N('pan', 'G5', 0.03, 1.0, 0.5),
    N('pan', 'Bb5', 0.03, 1.0, 0.5),
    N('pan', 'Eb6', 0.03, 1.1, 0.6),
    N('pan', 'G6', 0.03, 1.2, 0.75),
    N('coin', 'Eb7', 0.1, 0.24, 0.45),
    N('glint', 'Bb7', 0.12, 0.38, 0.35),
    N('coin', 'G7', 0.16, 0.9, 0.45),
    N('glint', 'Eb8', 0.2, 0.38, 0.3),
    N('glint', 'G7', 0.28, 0.38, 0.28),
    N('glint', 'Bb7', 0.36, 0.38, 0.25),
    N('glint', 'Eb8', 0.44, 0.38, 0.2),
    N('glint', 'G7', 0.52, 0.38, 0.16),
  ]),
  R('approved-c', 'Soft stamp, rolled bells', [
    N('thump', 'F4', 0, 0.3, 0.55),
    N('pan', 'Eb5', 0.05, 1.5, 0.35),
    N('bell', 'Eb5', 0.05, 1.7, 0.6),
    N('bell', 'G5', 0.09, 1.7, 0.6),
    N('bell', 'Bb5', 0.13, 1.75, 0.65),
    N('bell', 'Eb6', 0.17, 1.8, 0.75),
    N('glint', 'G7', 0.3, 0.38, 0.12),
    N('glint', 'Eb7', 0.48, 0.38, 0.1),
  ]),

  // Coins in: the check-in's coin ping on its own (Bb6 then Eb7) and glitter.
  R('reward-a', 'Coin ping, glint', [
    N('coin', 'Bb6', 0, 0.24, 1),
    N('coin', 'Eb7', 0.07, 1.1, 1),
    N('glint', 'G7', 0.14, 0.38, 0.7),
    N('glint', 'Eb8', 0.22, 0.38, 0.45),
  ]),
  R('reward-b', 'Coin flurry', [
    N('coin', 'Bb6', 0, 0.2, 0.9),
    N('coin', 'Eb7', 0.04, 0.2, 0.9),
    N('coin', 'G7', 0.08, 0.2, 0.9),
    N('coin', 'Bb7', 0.12, 0.7, 1),
    N('glint', 'Eb8', 0.14, 0.3, 0.5),
    N('glint', 'G7', 0.2, 0.3, 0.4),
    N('glint', 'Bb7', 0.27, 0.3, 0.3),
  ]),
  R('reward-c', 'Soft pan, coin', [
    N('pan', 'Bb5', 0, 0.7, 0.6),
    N('pan', 'Eb6', 0.08, 1.0, 0.8),
    N('bell', 'Eb6', 0.08, 1.0, 0.35),
    N('coin', 'Bb6', 0.14, 0.24, 0.4),
    N('coin', 'Eb7', 0.2, 0.9, 0.4),
  ]),

  // Purchase: a handful of coins leaving the pouch.
  R('purchase-a', 'Handful of coins', [
    N('thump', 'Bb4', 0, 0.2, 0.45),
    N('coin', 'Eb7', 0, 0.24, 0.8),
    N('coin', 'G6', 0.03, 0.24, 0.8),
    N('coin', 'Bb6', 0.07, 0.24, 0.8),
    N('coin', 'C7', 0.1, 0.24, 0.8),
    N('coin', 'Eb7', 0.13, 0.9, 0.9),
  ]),
  R('purchase-b', 'Ka-ching', [
    N('wood', 'Bb5', 0, 0.06, 0.8),
    N('wood', 'Eb6', 0.04, 0.06, 0.9),
    N('coin', 'G7', 0.08, 0.24, 0.9),
    N('coin', 'Bb7', 0.12, 0.8, 1),
    N('glint', 'Eb8', 0.16, 0.3, 0.5),
  ]),
  R('purchase-c', 'Soft coin purse', [
    N('wood', 'Bb4', 0, 0.15, 0.7),
    N('pan', 'G5', 0.06, 0.6, 0.5),
    N('coin', 'Bb6', 0.1, 0.24, 0.4),
    N('coin', 'Eb7', 0.16, 0.8, 0.45),
  ]),

  // House levels up: hammer knocks, then the chord.
  R('build-a', 'Three knocks, chord', [
    N('wood', 'Bb4', 0, 0.2, 1),
    N('wood', 'Bb4', 0.12, 0.2, 1),
    N('wood', 'Bb4', 0.24, 0.2, 1),
    N('pan', 'Eb5', 0.36, 1.5, 0.5),
    N('pan', 'G5', 0.36, 1.5, 0.5),
    N('pan', 'Bb5', 0.36, 1.5, 0.5),
    N('bell', 'Eb6', 0.36, 1.6, 0.45),
    N('coin', 'Eb7', 0.5, 1.3, 0.3),
  ]),
  R('build-b', 'Rising hammer, bright chord', [
    N('wood', 'Eb5', 0, 0.12, 1),
    N('wood', 'G5', 0.08, 0.12, 1),
    N('wood', 'Bb5', 0.16, 0.12, 1),
    N('pan', 'Bb5', 0.26, 1.1, 0.4),
    N('pan', 'Eb6', 0.26, 1.2, 0.55),
    N('pan', 'G6', 0.26, 1.2, 0.45),
    N('coin', 'Eb7', 0.32, 0.24, 0.45),
    N('glint', 'Bb7', 0.34, 0.38, 0.35),
    N('coin', 'G7', 0.38, 0.9, 0.45),
    N('glint', 'Eb8', 0.42, 0.38, 0.3),
    N('glint', 'G7', 0.5, 0.38, 0.25),
    N('glint', 'Bb7', 0.58, 0.38, 0.2),
  ]),
  R('build-c', 'Soft knocks, bell chord', [
    N('wood', 'Bb4', 0, 0.2, 0.8),
    N('wood', 'Bb4', 0.2, 0.2, 0.8),
    N('pan', 'Eb5', 0.42, 1.4, 0.35),
    N('bell', 'Eb5', 0.42, 1.45, 0.6),
    N('bell', 'G5', 0.46, 1.45, 0.6),
    N('bell', 'Bb5', 0.5, 1.45, 0.65),
    N('glint', 'Eb7', 0.62, 0.38, 0.12),
  ]),

  // Goal complete: the check-in's run landing on the whole chord.
  R('goalComplete-a', 'Pan run to chord', [
    N('pan', 'Eb5', 0, 1.1, 0.6),
    N('pan', 'G5', 0.08, 1.1, 0.7),
    N('pan', 'Bb5', 0.16, 1.1, 0.8),
    N('pan', 'Eb6', 0.24, 1.7, 1),
    N('pan', 'Bb5', 0.24, 1.5, 0.5),
    N('pan', 'G5', 0.24, 1.5, 0.45),
    N('bell', 'Eb6', 0.24, 1.75, 0.45),
    N('glint', 'Bb6', 0.34, 0.38, 0.5),
    N('coin', 'Bb6', 0.36, 0.24, 0.45),
    N('glint', 'G7', 0.4, 0.38, 0.22),
    N('coin', 'Eb7', 0.42, 1.4, 0.45),
    N('glint', 'Bb7', 0.5, 0.38, 0.18),
    N('glint', 'Eb8', 0.6, 0.38, 0.15),
  ]),
  R('goalComplete-b', 'Run, leap, coin shower', [
    N('pan', 'Eb5', 0, 0.7, 0.55),
    N('pan', 'G5', 0.05, 0.7, 0.65),
    N('pan', 'Bb5', 0.1, 0.7, 0.75),
    N('pan', 'Eb6', 0.15, 0.7, 0.8),
    N('pan', 'G6', 0.22, 1.2, 1),
    N('pan', 'Eb6', 0.22, 1.0, 0.5),
    N('pan', 'Bb5', 0.22, 1.0, 0.4),
    N('coin', 'Bb6', 0.3, 0.24, 0.5),
    N('glint', 'Eb8', 0.32, 0.38, 0.3),
    N('coin', 'Eb7', 0.35, 0.24, 0.5),
    N('coin', 'G7', 0.4, 0.24, 0.5),
    N('glint', 'Bb7', 0.42, 0.38, 0.28),
    N('coin', 'Bb7', 0.45, 1.0, 0.5),
    N('glint', 'G7', 0.52, 0.38, 0.25),
    N('glint', 'Eb8', 0.62, 0.38, 0.2),
    N('glint', 'Bb7', 0.72, 0.38, 0.16),
  ]),
  R('goalComplete-c', 'Wood run, bell chord', [
    N('wood', 'Eb5', 0, 0.9, 0.6),
    N('wood', 'G5', 0.1, 0.9, 0.7),
    N('wood', 'Bb5', 0.2, 0.9, 0.8),
    N('pan', 'Eb5', 0.3, 1.4, 0.4),
    N('bell', 'G5', 0.3, 1.5, 0.5),
    N('bell', 'Bb5', 0.3, 1.5, 0.6),
    N('bell', 'Eb6', 0.3, 1.65, 0.9),
    N('glint', 'G7', 0.4, 0.38, 0.14),
    N('coin', 'Eb7', 0.55, 1.1, 0.25),
    N('glint', 'Bb7', 0.7, 0.38, 0.1),
  ]),

  // Celebrate: the biggest. The full run, then the chord struck again on top,
  // and coins and glitter raining down.
  R('celebrate-a', 'Run, chord, coins', [
    N('pan', 'Bb4', 0, 1.0, 0.5),
    N('pan', 'Eb5', 0.07, 1.0, 0.6),
    N('pan', 'G5', 0.14, 1.0, 0.7),
    N('pan', 'Bb5', 0.21, 1.0, 0.8),
    N('pan', 'Eb6', 0.28, 1.0, 0.9),
    N('pan', 'Eb5', 0.4, 1.55, 0.6),
    N('pan', 'G5', 0.4, 1.55, 0.6),
    N('pan', 'Bb5', 0.4, 1.55, 0.6),
    N('pan', 'Eb6', 0.4, 1.6, 0.85),
    N('bell', 'Eb6', 0.4, 1.6, 0.45),
    N('glint', 'Bb6', 0.5, 0.38, 0.45),
    N('coin', 'Bb6', 0.55, 0.24, 0.45),
    N('glint', 'Eb7', 0.58, 0.38, 0.35),
    N('coin', 'Eb7', 0.62, 1.3, 0.45),
    N('glint', 'G7', 0.68, 0.38, 0.3),
    N('coin', 'G7', 0.75, 1.2, 0.4),
    N('glint', 'Bb7', 0.8, 0.38, 0.25),
    N('glint', 'Eb8', 0.92, 0.38, 0.2),
  ]),
  R('celebrate-b', 'Arcade fanfare', [
    N('pan', 'Eb5', 0, 0.6, 0.55),
    N('pan', 'G5', 0.04, 0.6, 0.6),
    N('pan', 'Bb5', 0.08, 0.6, 0.65),
    N('pan', 'C6', 0.12, 0.6, 0.7),
    N('pan', 'Eb6', 0.16, 0.6, 0.75),
    N('pan', 'G6', 0.2, 0.6, 0.8),
    N('pan', 'Eb6', 0.3, 0.35, 0.7),
    N('pan', 'Bb5', 0.3, 0.35, 0.5),
    N('pan', 'G6', 0.42, 1.2, 1),
    N('pan', 'Eb6', 0.42, 1.1, 0.6),
    N('pan', 'Bb5', 0.42, 1.1, 0.45),
    N('coin', 'Bb6', 0.46, 0.24, 0.5),
    N('glint', 'Eb8', 0.47, 0.38, 0.3),
    N('coin', 'Eb7', 0.5, 0.24, 0.5),
    N('coin', 'G7', 0.54, 0.24, 0.5),
    N('glint', 'Bb7', 0.56, 0.38, 0.3),
    N('coin', 'Bb7', 0.58, 0.9, 0.5),
    N('glint', 'G7', 0.64, 0.38, 0.28),
    N('glint', 'Eb8', 0.72, 0.38, 0.25),
    N('glint', 'Bb7', 0.8, 0.38, 0.22),
    N('glint', 'G7', 0.88, 0.38, 0.18),
  ]),
  R('celebrate-c', 'Wood run, rolled bells', [
    N('wood', 'Bb4', 0, 0.9, 0.55),
    N('wood', 'Eb5', 0.09, 0.9, 0.6),
    N('wood', 'G5', 0.18, 0.9, 0.7),
    N('wood', 'Bb5', 0.27, 0.9, 0.8),
    N('pan', 'Eb5', 0.4, 1.5, 0.4),
    N('bell', 'G5', 0.4, 1.5, 0.55),
    N('bell', 'Bb5', 0.45, 1.5, 0.6),
    N('bell', 'Eb6', 0.5, 1.48, 0.9),
    N('wood', 'Eb6', 0.5, 1.2, 0.5),
    N('glint', 'G7', 0.6, 0.38, 0.15),
    N('coin', 'Eb7', 0.7, 1.2, 0.3),
    N('glint', 'Bb7', 0.8, 0.38, 0.12),
    N('glint', 'Eb8', 0.98, 0.38, 0.1),
  ]),

  // Missed: the chord run turned around and slowed down; soft, never a buzz.
  R('missed-a', 'Falling pan steps', [
    N('pan', 'Bb5', 0, 0.5, 0.8),
    N('pan', 'G5', 0.15, 0.5, 0.65),
    N('pan', 'Eb5', 0.3, 0.85, 0.55),
  ]),
  R('missed-b', 'Quick soft drop', [
    N('pan', 'Bb5', 0, 0.35, 0.75),
    N('pan', 'Eb5', 0.09, 0.6, 0.6),
  ]),
  R('missed-c', 'Soft bell sigh', [
    N('bell', 'G5', 0, 0.7, 0.75),
    N('bell', 'Eb5', 0.22, 0.95, 0.6),
    N('wood', 'Eb5', 0.22, 0.3, 0.3),
  ]),
]

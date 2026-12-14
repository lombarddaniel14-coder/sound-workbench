// The 23 moments of Outposts that make a sound, and four short stretches of
// real play to hear them in.
//
// Ids are exactly the game's `SOUND_CUES` keys (src/data/feedback.js on
// origin/main, read 2026-12-13). From that table each moment takes:
//   today    the file the iPhone app plays for it now (`file`)
//   todayDb  the gain in dB the game applies to that file (`db`), so the
//            workbench can play it at the level the player hears
//   rank     a bigger moment silences a smaller one that lands with it
//   gap      the shortest time, in ms, between two plays of the same cue
// Family, tier and mood are the sound kit's (Sound Kit 2026-12-13); names and
// `what` lines come from that page and the game's own comments.
//
// mood: 'up'      good news, must not fall
//       'down'    a miss or a refusal, must not rise
//       'neutral' either
// maxLen (seconds) is set only where a moment is stricter than its tier
// (TIERS[tier].maxLen in language.js); the four touch moments allow 0.12 s.
//
// Pure data, no imports, no DOM, no Node built-ins. Frozen.

const deepFreeze = (o) => {
  for (const v of Object.values(o)) if (v && typeof v === 'object') deepFreeze(v)
  return Object.freeze(o)
}

export const MOMENTS = deepFreeze([
  // Touch: wood
  { id: 'tap', name: 'Tap', what: 'Any button, tab or tile.',
    family: 'touch', tier: 'tap', rank: 0, gap: 45, mood: 'neutral',
    today: 'select-a-soft-note.mp3', todayDb: -8.6, maxLen: 0.12 },
  { id: 'toggle', name: 'Switch', what: 'A checkbox, radio button or switch.',
    family: 'touch', tier: 'tap', rank: 0, gap: 60, mood: 'up',
    today: 'select-a-soft-note.mp3', todayDb: -8.6, maxLen: 0.12 },
  { id: 'press', name: 'Key button', what: 'The one clay key on a screen, the button that does the thing.',
    family: 'touch', tier: 'tap', rank: 0, gap: 60, mood: 'up',
    today: 'select-a-soft-note.mp3', todayDb: -8.6, maxLen: 0.12 },
  { id: 'select', name: 'Pick a house', what: 'Tapping a house on the island or a name in the roster.',
    family: 'touch', tier: 'tap', rank: 1, gap: 120, mood: 'up',
    today: 'build-a-hammer-and-chime.mp3', todayDb: -11.3, maxLen: 0.12 },

  // Paper: paper and a soft bell
  { id: 'sheetOpen', name: 'Sheet opens', what: 'A sheet or window slides up.',
    family: 'paper', tier: 'tap', rank: 1, gap: 150, mood: 'neutral',
    today: 'sheetOpen-d-page-turn.mp3', todayDb: -0.3 },
  { id: 'sheetClose', name: 'Sheet closes', what: 'A sheet or window closes.',
    family: 'paper', tier: 'tap', rank: 1, gap: 150, mood: 'neutral',
    today: 'sheetOpen-d-page-turn.mp3', todayDb: -0.3 },
  { id: 'notice', name: 'Notice', what: 'A toast, a notice, a gift card, an update ready.',
    family: 'paper', tier: 'notice', rank: 2, gap: 600, mood: 'neutral',
    today: 'notice-d-paper-pinned.mp3', todayDb: -0.7 },
  { id: 'error', name: 'Didn’t go through', what: 'Something you pressed was refused: the red flash.',
    family: 'paper', tier: 'notice', rank: 2, gap: 400, mood: 'down',
    today: 'error-a-soft-low-buzz.mp3', todayDb: -12.3 },

  // Clan: plucked strings, bell
  { id: 'send', name: 'Line sent', what: 'A line you wrote landed in the outpost feed.',
    family: 'clan', tier: 'tap', rank: 0, gap: 400, mood: 'up',
    today: 'select-a-soft-note.mp3', todayDb: -8.6 },
  { id: 'receive', name: 'Line arrives', what: 'A clanmate’s line arrived in the feed.',
    family: 'clan', tier: 'notice', rank: 2, gap: 4000, mood: 'neutral',
    today: 'receive-a-ding-dong.mp3', todayDb: -1.2 },
  { id: 'friend', name: 'New friend', what: 'A friend request accepted.',
    family: 'clan', tier: 'small', rank: 3, gap: 600, mood: 'up',
    today: 'friend-a-pizzicato-hi.mp3', todayDb: -7.5 },
  { id: 'cheer', name: 'Neighbour’s goal', what: 'A neighbour finished a goal.',
    family: 'clan', tier: 'big', rank: 6, gap: 2500, mood: 'up',
    today: 'goalComplete-b-pizzicato-fanfare.mp3', todayDb: -5.2 },

  // Sea: waves, harbour bell
  { id: 'sail', name: 'Set sail', what: 'The boat leaves for another island.',
    family: 'sea', tier: 'small', rank: 3, gap: 1500, mood: 'neutral',
    today: 'sail-a-wave-wash.mp3', todayDb: -4.2 },
  { id: 'arrive', name: 'Arrive', what: 'The boat reaches the market town, home again, or a new outpost’s island.',
    family: 'sea', tier: 'small', rank: 3, gap: 1500, mood: 'neutral',
    today: 'sail-b-small-wave.mp3', todayDb: 1.1 },
  { id: 'settle', name: 'Move in', what: 'Moving into an outpost.',
    family: 'sea', tier: 'small', rank: 3, gap: 1000, mood: 'up',
    today: 'market-c-shop-door.mp3', todayDb: 2.6 },

  // Progress: steel pan and coins
  { id: 'checkin', name: 'Check-in', what: 'You check in. The sound climbs a step with each day of the streak.',
    family: 'progress', tier: 'big', rank: 5, gap: 1000, mood: 'up',
    today: 'checkin-e-steel-drum-run.mp3', todayDb: -12.4,
    // Longer than the big tier's 2.0 s: the shipped check-in's landing rings ~2.35 s to -60 dB, and that ring is the point.
    maxLen: 2.7 },
  { id: 'approved', name: 'Proof approved', what: 'Your proof was approved: a neighbour believes your check-in.',
    family: 'progress', tier: 'big', rank: 6, gap: 1500, mood: 'up',
    today: 'approved-a-stamp-and-chime.mp3', todayDb: -12.5 },
  { id: 'reward', name: 'Coins in', what: 'Coins, iron or gems come in.',
    family: 'progress', tier: 'small', rank: 4, gap: 600, mood: 'up',
    today: 'reward-a-coin-pouch.mp3', todayDb: 3.9 },
  { id: 'purchase', name: 'Purchase', what: 'You buy something with coins or gems.',
    family: 'progress', tier: 'small', rank: 3, gap: 300, mood: 'up',
    today: 'purchase-b-coins-handful.mp3', todayDb: 3.2 },
  { id: 'build', name: 'House levels up', what: 'Your house goes up a tier.',
    family: 'progress', tier: 'big', rank: 5, gap: 800, mood: 'up',
    today: 'build-a-hammer-and-chime.mp3', todayDb: -1.3 },
  { id: 'goalComplete', name: 'Goal complete', what: 'You finished one of your own goals.',
    family: 'progress', tier: 'big', rank: 6, gap: 1500, mood: 'up',
    today: 'goalComplete-a-steel-drum-fanfare.mp3', todayDb: -2.4 },
  { id: 'celebrate', name: 'Celebrate', what: 'The end of onboarding, the hall raised, a building finished, a rivalry won.',
    family: 'progress', tier: 'big', rank: 6, gap: 1500, mood: 'up',
    today: 'goalComplete-b-pizzicato-fanfare.mp3', todayDb: -5.2 },
  { id: 'missed', name: 'Missed', what: 'A missed check-in, decay, a deadline gone, a rivalry lost.',
    family: 'progress', tier: 'small', rank: 3, gap: 1000, mood: 'down',
    today: 'missed-a-pizzicato-down.mp3', todayDb: -7.8 },
])

/**
 * Short stretches of real play. Each step is [moment id, start in seconds].
 * Every step starts after the one before has had its room (that moment's
 * maxLen, at most one second), and a moment heard twice waits out its own
 * gap, as the game would.
 */
export const SEQUENCES = deepFreeze([
  { id: 'morning', name: 'Morning check-in',
    // No tap first: in the game the sheet's sound replaces the tap that opened it (OVERLAP_MS).
    steps: [['sheetOpen', 0], ['checkin', 0.9], ['reward', 1.9]] },
  { id: 'chat', name: 'Clan chat',
    steps: [['send', 0], ['receive', 1.2], ['receive', 5.4]] },
  { id: 'voyage', name: 'Voyage',
    steps: [['press', 0], ['sail', 0.3], ['arrive', 1.8], ['settle', 3.2]] },
  { id: 'bad-day', name: 'A rough day',
    steps: [['tap', 0], ['error', 0.35], ['missed', 1.4]] },
])

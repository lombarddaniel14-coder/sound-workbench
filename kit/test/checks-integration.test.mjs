// Integration: the checks against real renders from the engine (render.js).
// The core tests (checks.test.mjs) never import the engine; this file does.
// Run: node --test "<Sound Workbench>\kit\test\checks-integration.test.mjs"

import { describe, test } from 'node:test'
import assert from 'node:assert/strict'

import { render } from '../render.js'
import { measure, normalize, check } from '../checks.js'
import { TIERS, PEAK_CEILING_DB } from '../language.js'
import { MOMENTS } from '../moments.js'

const notes = (rows) => rows.map(([v, n, at, len, lv, to]) => ({ v, n, at, len, lv, ...(to ? { to } : {}) }))
const tierOf = (moment) => MOMENTS.find((m) => m.id === moment).tier

// First-draft recipes from the sound-kit page (2026-12-13), as the contract's JSON.
const APPROVED = {
  id: 'approved-p', moment: 'approved', label: 'Proof approved',
  notes: notes([['thump', 'F4', 0, 0.12, 1], ['pan', 'Eb5', 0.06, 0.3, 0.8], ['pan', 'G5', 0.06, 0.3, 0.8],
    ['pan', 'Bb5', 0.06, 0.3, 0.8], ['pan', 'Eb6', 0.06, 0.4, 0.8], ['glint', 'Eb7', 0.16, 0.12, 1], ['coin', 'G7', 0.24, 0.18, 0.8]]),
}
const CHECKIN = {
  id: 'checkin-p', moment: 'checkin', label: 'Steel-drum run',
  notes: notes([['pan', 'Bb4', 0, 0.09, 1], ['pan', 'Eb5', 0.066, 0.09, 1], ['pan', 'G5', 0.132, 0.09, 1],
    ['pan', 'Bb5', 0.198, 0.1, 1], ['pan', 'Eb6', 0.276, 0.4, 1], ['bell', 'Eb6', 0.276, 0.4, 0.4],
    ['pan', 'Eb5', 0.276, 0.26, 0.7], ['glint', 'Bb6', 0.376, 0.07, 1], ['coin', 'Eb7', 0.446, 0.24, 1]]),
}
const CELEBRATE = {
  id: 'celebrate-p', moment: 'celebrate', label: 'Celebrate',
  notes: notes([['pan', 'Bb4', 0, 0.08, 1], ['pan', 'Eb5', 0.07, 0.08, 1], ['pan', 'G5', 0.14, 0.08, 1],
    ['pan', 'Bb5', 0.21, 0.08, 1], ['pan', 'Eb6', 0.28, 0.1, 1], ['pan', 'Eb5', 0.4, 0.8, 0.7], ['pan', 'G5', 0.4, 0.8, 0.7],
    ['pan', 'Bb5', 0.4, 0.8, 0.7], ['pan', 'Eb6', 0.4, 0.9, 0.8], ['bell', 'Eb6', 0.4, 0.9, 0.5],
    ['glint', 'Bb6', 0.55, 0.12, 0.9], ['glint', 'Eb7', 0.65, 0.12, 0.9], ['coin', 'G7', 0.75, 0.3, 0.9]]),
}
const MISSED = {
  id: 'missed-p', moment: 'missed', label: 'Missed',
  notes: notes([['pan', 'Bb4', 0, 0.18, 0.9], ['pan', 'G4', 0.14, 0.18, 0.9], ['pan', 'Eb4', 0.28, 0.45, 0.9]]),
}
const ERROR = {
  id: 'error-p', moment: 'error', label: 'Didn’t go through',
  notes: notes([['wood', 'G4', 0, 0.1, 1], ['wood', 'Eb4', 0.09, 0.16, 1]]),
}

describe('checks on real renders', () => {
  test('a pan note at E flat 4 (311 Hz) counts as in the phone band', () => {
    const x = render({ id: 'checkin-x', moment: 'checkin', notes: [{ v: 'pan', n: 'Eb4', at: 0, len: 0.5, lv: 1 }] })
    const share = measure(x).bandShare
    assert.ok(share > 0.7, `pan Eb4 bandShare ${share}`)
  })

  test('the low, falling recipes (missed, error) pass the phone band', () => {
    for (const r of [MISSED, ERROR]) {
      const band = check(r, normalize(render(r), tierOf(r.moment))).find((c) => c.id === 'band')
      assert.equal(band.pass, true, `${r.moment}: ${band.why}`)
    }
  })

  test('big, peaky recipes land on their tier through the soft knee, peak at or under -1 dB', () => {
    for (const r of [APPROVED, CHECKIN, CELEBRATE]) {
      const out = normalize(render(r), tierOf(r.moment))
      const m = measure(out)
      assert.ok(Math.abs(m.loud300Db - TIERS[tierOf(r.moment)].db) <= 0.3, `${r.moment} loud300 ${m.loud300Db}`)
      assert.ok(m.peakDb <= PEAK_CEILING_DB, `${r.moment} peak ${m.peakDb}`)
    }
  })

  test('the proof-approved and check-in drafts pass all seven checks', () => {
    for (const r of [APPROVED, CHECKIN]) {
      const failed = check(r, normalize(render(r), tierOf(r.moment))).filter((c) => !c.pass)
      assert.deepEqual(failed, [], r.moment)
    }
  })

  test('the check-in streak lift keeps it on level at every step', () => {
    for (const semitones of [0, 4, 7, 12]) {
      const m = measure(normalize(render(CHECKIN, { semitones }), 'big'))
      assert.ok(Math.abs(m.loud300Db - TIERS.big.db) <= 0.3, `+${semitones}: ${m.loud300Db}`)
      assert.ok(m.peakDb <= PEAK_CEILING_DB)
      assert.ok(m.bandShare >= 0.7, `+${semitones}: band ${m.bandShare}`)
    }
  })
})

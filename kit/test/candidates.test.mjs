// Tests for the candidate sounds (candidates.js): the set is complete, every
// recipe passes every check on its normalized render, the check-in passes at
// every streak lift, and the three drafts of a moment are not near-copies.
// Run: node --test "<Sound Workbench>\kit\test\candidates.test.mjs"

import { describe, test } from 'node:test'
import assert from 'node:assert/strict'

import { CANDIDATES } from '../candidates.js'
import { MOMENTS } from '../moments.js'
import { TIERS } from '../language.js'
import { render, INSTRUMENTS } from '../render.js'
import { normalize, check } from '../checks.js'

const LETTERS = ['a', 'b', 'c']
const byMoment = new Map(MOMENTS.map((m) => [m.id, CANDIDATES.filter((r) => r.moment === m.id)]))

/** The failing checks of a recipe rendered at `semitones`, as readable lines. */
function failures(recipe, semitones = 0) {
  const moment = MOMENTS.find((m) => m.id === recipe.moment)
  const samples = normalize(render(recipe, { semitones }), moment.tier)
  return check(recipe, samples)
    .filter((c) => !c.pass)
    .map((c) => `${recipe.id}${semitones ? ` +${semitones}` : ''} ${c.id}: ${c.why}`)
}

// --- distinctness ---------------------------------------------------------------
//
// Two drafts of one moment must differ in their notes AND in more than a detail
// of how they are played: a different set of instruments, a different balance
// between instruments, or a different rhythm.

/** The notes as a sorted multiset of "instrument note>glide" strings. */
const noteList = (r) => r.notes.map((n) => `${n.v} ${n.n}${n.to ? `>${n.to}` : ''}`).sort().join(', ')

const instrumentSet = (r) => [...new Set(r.notes.map((n) => n.v))].sort().join(',')

/** Each instrument's share of the recipe's summed level x length (its weight in the sound). */
function balance(r) {
  const w = {}
  let total = 0
  for (const n of r.notes) {
    const x = (n.lv ?? 1) * n.len
    w[n.v] = (w[n.v] || 0) + x
    total += x
  }
  for (const k in w) w[k] /= total
  return w
}
/** Half the L1 distance between two balances: 0 the same mix, 1 nothing shared. */
function balanceDistance(a, b) {
  const wa = balance(a)
  const wb = balance(b)
  let d = 0
  for (const k of new Set([...Object.keys(wa), ...Object.keys(wb)])) d += Math.abs((wa[k] || 0) - (wb[k] || 0))
  return d / 2
}

/**
 * How different two rhythms are, 0 to 1: the share of onsets in one with no
 * onset of the other within 15 ms, both ways, averaged; plus how far apart the
 * matched ones are, as a share of 50 ms.
 */
function onsetDistance(a, b) {
  const on = (r) => [...new Set(r.notes.map((n) => Math.round(n.at * 1000)))].sort((x, y) => x - y)
  const oa = on(a)
  const ob = on(b)
  const oneWay = (p, q) => {
    let unmatched = 0
    let drift = 0
    for (const t of p) {
      const near = Math.min(...q.map((u) => Math.abs(u - t)))
      if (near > 15) unmatched++
      else drift += near / 50
    }
    return (unmatched + drift) / p.length
  }
  return (oneWay(oa, ob) + oneWay(ob, oa)) / 2
}

export function distinctness(a, b) {
  return {
    notes: noteList(a) !== noteList(b),
    instruments: instrumentSet(a) !== instrumentSet(b),
    balance: balanceDistance(a, b),
    onsets: onsetDistance(a, b),
  }
}
const MIN_BALANCE = 0.25
const MIN_ONSETS = 0.25
const distinct = (d) => d.notes && (d.instruments || d.balance >= MIN_BALANCE || d.onsets >= MIN_ONSETS)

// --------------------------------------------------------------------------------

describe('the set', () => {
  test('69 recipes with unique ids, three per moment, -a -b -c', () => {
    assert.equal(CANDIDATES.length, MOMENTS.length * 3)
    assert.equal(CANDIDATES.length, 69)
    const ids = CANDIDATES.map((r) => r.id)
    assert.equal(new Set(ids).size, ids.length, 'ids are unique')
    for (const m of MOMENTS) {
      const mine = byMoment.get(m.id)
      assert.deepEqual(mine.map((r) => r.id).sort(), LETTERS.map((l) => `${m.id}-${l}`), `${m.id} has -a, -b, -c`)
    }
    for (const r of CANDIDATES) assert.ok(MOMENTS.some((m) => m.id === r.moment), `${r.id}: unknown moment ${r.moment}`)
  })

  test('every recipe has a 1-4 word label and well-formed notes', () => {
    for (const r of CANDIDATES) {
      assert.equal(typeof r.label, 'string', `${r.id}: label`)
      const words = r.label.trim().split(/\s+/).filter(Boolean)
      assert.ok(words.length >= 1 && words.length <= 4, `${r.id}: label "${r.label}" has ${words.length} words`)
      assert.ok(Array.isArray(r.notes) && r.notes.length > 0, `${r.id}: notes`)
      for (const n of r.notes) {
        assert.ok(INSTRUMENTS[n.v], `${r.id}: instrument ${n.v}`)
        assert.ok(n.lv > 0 && n.lv <= 1, `${r.id}: lv ${n.lv}`)
        assert.ok(n.at >= 0 && n.len > 0, `${r.id}: timing`)
      }
    }
  })

  test('recipes are plain JSON (they round-trip unchanged)', () => {
    assert.deepEqual(JSON.parse(JSON.stringify(CANDIDATES)), CANDIDATES)
  })
})

describe('every check passes on every normalized render', () => {
  for (const m of MOMENTS) {
    test(`${m.id} (${m.tier}, ${m.mood})`, () => {
      const bad = byMoment.get(m.id).flatMap((r) => failures(r))
      assert.deepEqual(bad, [])
    })
  }
})

describe('the check-in climbs a full octave', () => {
  const steps = Array.from({ length: 13 }, (_, i) => i)
  for (const r of byMoment.get('checkin')) {
    test(`${r.id} passes at semitones 0 to 12`, () => {
      const bad = steps.flatMap((s) => failures(r, s))
      assert.deepEqual(bad, [])
    })
  }
})

describe('length budgets', () => {
  test('touch sounds fit in 120 ms; nothing passes its moment', () => {
    for (const r of CANDIDATES) {
      const m = MOMENTS.find((x) => x.id === r.moment)
      const end = Math.max(...r.notes.map((n) => n.at + n.len))
      const limit = m.maxLen ?? TIERS[m.tier].maxLen
      assert.ok(end <= limit + 1e-9, `${r.id}: ${end} s, limit ${limit} s`)
      if (m.family === 'touch') assert.ok(end <= 0.12 + 1e-9, `${r.id}: a touch sound lasts ${end} s`)
    }
  })
})

describe('the three drafts of a moment are not near-copies', () => {
  for (const m of MOMENTS) {
    test(m.id, () => {
      const rs = byMoment.get(m.id)
      for (let i = 0; i < rs.length; i++) {
        for (let j = i + 1; j < rs.length; j++) {
          const d = distinctness(rs[i], rs[j])
          assert.ok(distinct(d), `${rs[i].id} vs ${rs[j].id} too alike: ${JSON.stringify(d)}`)
        }
      }
    })
  }

  test('the measure itself: one note moved is a near-copy; a new rhythm or instrument is not', () => {
    const base = { notes: [{ v: 'wood', n: 'G5', at: 0, len: 0.1, lv: 1 }, { v: 'wood', n: 'Bb5', at: 0.04, len: 0.08, lv: 1 }] }
    const moved = { notes: [{ v: 'wood', n: 'G5', at: 0, len: 0.1, lv: 1 }, { v: 'wood', n: 'C6', at: 0.04, len: 0.08, lv: 1 }] }
    const same = { notes: base.notes.map((n) => ({ ...n })) }
    const newRhythm = { notes: [{ v: 'wood', n: 'G5', at: 0, len: 0.1, lv: 1 }, { v: 'wood', n: 'C6', at: 0.09, len: 0.03, lv: 1 }] }
    const newVoice = { notes: [{ v: 'wood', n: 'G5', at: 0, len: 0.1, lv: 1 }, { v: 'bell', n: 'C6', at: 0.04, len: 0.08, lv: 1 }] }
    assert.equal(distinct(distinctness(base, same)), false)
    assert.equal(distinct(distinctness(base, moved)), false)
    assert.equal(distinct(distinctness(base, newRhythm)), true)
    assert.equal(distinct(distinctness(base, newVoice)), true)
  })
})

describe('directions and families', () => {
  test('error and missed fall gently: no thump, every note at or below the first', () => {
    for (const id of ['error', 'missed']) {
      for (const r of byMoment.get(id)) {
        const pitched = r.notes.filter((n) => INSTRUMENTS[n.v].pitched)
        assert.ok(!pitched.some((n) => n.v === 'thump'), `${r.id}: no thump in a miss`)
        const first = pitched.reduce((a, b) => (b.at < a.at ? b : a))
        const midi = (s) => {
          const m = /^([A-G])(b?)(\d)$/.exec(s)
          return 12 * (Number(m[3]) + 1) + { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 }[m[1]] - (m[2] ? 1 : 0)
        }
        for (const n of pitched) assert.ok(midi(n.n) <= midi(first.n), `${r.id}: ${n.n} rises above the first note ${first.n}`)
      }
    }
  })

  test('checkin-a and approved-a keep the shipped notes', () => {
    const notes = (id, v) => byMoment.get(id.split('-')[0]).find((r) => r.id === id).notes.filter((n) => n.v === v).map((n) => n.n)
    // compose-checkin.mjs `run`: Bb4 Eb5 G5 Bb5 up to Eb6, its octave below, a bell on top, coin Bb6 then Eb7.
    assert.deepEqual(notes('checkin-a', 'pan'), ['Bb4', 'Eb5', 'G5', 'Bb5', 'Eb6', 'Eb5'])
    assert.deepEqual(notes('checkin-a', 'bell'), ['Eb6'])
    assert.deepEqual(notes('checkin-a', 'coin'), ['Bb6', 'Eb7'])
    // compose-approved.mjs: a thump, then Eb5 G5 Bb5 Eb6 and Eb4 on the pan, a bell on Eb6, coin Bb6 then Eb7.
    assert.deepEqual(notes('approved-a', 'pan').sort(), ['Bb5', 'Eb4', 'Eb5', 'Eb6', 'G5'])
    assert.deepEqual(notes('approved-a', 'bell'), ['Eb6'])
    assert.deepEqual(notes('approved-a', 'coin'), ['Bb6', 'Eb7'])
    assert.equal(notes('approved-a', 'thump').length, 1)
  })
})

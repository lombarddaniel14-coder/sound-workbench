// Tests for the rules (language.js), the measurements and checks (checks.js)
// and the moment map (moments.js).
// Run: node --test "<Sound Workbench>\kit\test\checks.test.mjs"

import { describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

import { KEY, FAMILIES, TIERS, BAND, PEAK_CEILING_DB, CHECKIN_STEPS, stepFor } from '../language.js'
import { measure, normalize, check } from '../checks.js'
import { MOMENTS, SEQUENCES } from '../moments.js'

const SR = 44100
const db = (x) => 20 * Math.log10(x)

/** A steady sine. */
const sine = (hz, amp, seconds) =>
  Float32Array.from({ length: Math.round(seconds * SR) }, (_, i) => amp * Math.sin((2 * Math.PI * hz * i) / SR))

/** A struck note: 3 ms attack, then down to -60 dB by its end, like a voice. */
const struck = (hz, seconds, amp = 0.5) =>
  Float32Array.from({ length: Math.round(seconds * SR) }, (_, i) => {
    const t = i / SR
    return amp * Math.min(1, t / 0.003) * 10 ** ((-3 * t) / seconds) * Math.sin(2 * Math.PI * hz * t)
  })

/** A click train over a quiet tone: an 800 Hz hum with a sharp click every 50 ms (crest over 20 dB). */
const clickTrain = (toneAmp = 0.02, clickAmp = 0.5, every = 0.05, seconds = 1) =>
  Float32Array.from({ length: Math.round(seconds * SR) }, (_, i) => {
    const t = i / SR
    const tc = t % every
    return toneAmp * Math.sin(2 * Math.PI * 800 * t) + clickAmp * Math.exp(-tc / 0.0006) * Math.sin(2 * Math.PI * 2500 * tc)
  })

const near = (actual, expected, tol, what) =>
  assert.ok(Math.abs(actual - expected) <= tol, `${what}: ${actual} not within ${tol} of ${expected}`)

const byId = (results, id) => results.find((r) => r.id === id)
const recipe = (moment, notes) => ({ id: `${moment}-t`, moment, label: 'Test', notes })

// The game's SOUND_CUES as read from src/data/feedback.js on origin/main, 2026-12-13.
const SOUND_CUES = {
  tap: { file: 'select-a-soft-note.mp3', db: -8.6, rank: 0, gap: 45 },
  toggle: { file: 'select-a-soft-note.mp3', db: -8.6, rank: 0, gap: 60 },
  send: { file: 'select-a-soft-note.mp3', db: -8.6, rank: 0, gap: 400 },
  select: { file: 'build-a-hammer-and-chime.mp3', db: -11.3, rank: 1, gap: 120 },
  sheetOpen: { file: 'sheetOpen-d-page-turn.mp3', db: -0.3, rank: 1, gap: 150 },
  sheetClose: { file: 'sheetOpen-d-page-turn.mp3', db: -0.3, rank: 1, gap: 150 },
  receive: { file: 'receive-a-ding-dong.mp3', db: -1.2, rank: 2, gap: 4000 },
  notice: { file: 'notice-d-paper-pinned.mp3', db: -0.7, rank: 2, gap: 600 },
  error: { file: 'error-a-soft-low-buzz.mp3', db: -12.3, rank: 2, gap: 400 },
  sail: { file: 'sail-a-wave-wash.mp3', db: -4.2, rank: 3, gap: 1500 },
  arrive: { file: 'sail-b-small-wave.mp3', db: 1.1, rank: 3, gap: 1500 },
  settle: { file: 'market-c-shop-door.mp3', db: 2.6, rank: 3, gap: 1000 },
  friend: { file: 'friend-a-pizzicato-hi.mp3', db: -7.5, rank: 3, gap: 600 },
  purchase: { file: 'purchase-b-coins-handful.mp3', db: 3.2, rank: 3, gap: 300 },
  missed: { file: 'missed-a-pizzicato-down.mp3', db: -7.8, rank: 3, gap: 1000 },
  reward: { file: 'reward-a-coin-pouch.mp3', db: 3.9, rank: 4, gap: 600 },
  checkin: { file: 'checkin-e-steel-drum-run.mp3', db: -12.4, rank: 5, gap: 1000 },
  build: { file: 'build-a-hammer-and-chime.mp3', db: -1.3, rank: 5, gap: 800 },
  goalComplete: { file: 'goalComplete-a-steel-drum-fanfare.mp3', db: -2.4, rank: 6, gap: 1500 },
  celebrate: { file: 'goalComplete-b-pizzicato-fanfare.mp3', db: -5.2, rank: 6, gap: 1500 },
  press: { file: 'select-a-soft-note.mp3', db: -8.6, rank: 0, gap: 60 },
  approved: { file: 'approved-a-stamp-and-chime.mp3', db: -12.5, rank: 6, gap: 1500 },
  cheer: { file: 'goalComplete-b-pizzicato-fanfare.mp3', db: -5.2, rank: 6, gap: 2500 },
}
const IDS = [
  'tap', 'toggle', 'send', 'select', 'sheetOpen', 'sheetClose', 'receive', 'notice', 'error',
  'sail', 'arrive', 'settle', 'friend', 'purchase', 'missed', 'reward', 'checkin', 'build',
  'goalComplete', 'celebrate', 'press', 'approved', 'cheer',
]

// ---------------------------------------------------------------------------

describe('language.js', () => {
  test('the key, tiers, band and ceiling are the contract\'s', () => {
    assert.equal(KEY.name, 'E♭ major pentatonic')
    assert.deepEqual([...KEY.pitchClasses], ['Eb', 'F', 'G', 'Bb', 'C'])
    assert.deepEqual(Object.keys(FAMILIES), ['touch', 'paper', 'clan', 'sea', 'progress'])
    assert.equal(FAMILIES.progress.instrument, 'Steel pan and coins')
    assert.deepEqual(
      Object.fromEntries(Object.entries(TIERS).map(([k, t]) => [k, [t.db, t.maxLen]])),
      { big: [-20, 2.0], small: [-24, 1.2], notice: [-28, 0.8], tap: [-32, 0.3] },
    )
    assert.equal(TIERS.small.name, 'Smaller moment')
    assert.deepEqual({ ...BAND }, { low: 300, high: 6000, minShare: 0.7 })
    assert.equal(PEAK_CEILING_DB, -1)
    assert.deepEqual([...CHECKIN_STEPS], [0, 2, 4, 5, 7, 9, 11, 12])
  })

  test('stepFor climbs a step a day and holds the octave', () => {
    assert.deepEqual([1, 2, 3, 4, 5, 6, 7, 8].map(stepFor), [0, 2, 4, 5, 7, 9, 11, 12])
    assert.equal(stepFor(30), 12)
    assert.equal(stepFor(3.9), 4)
    for (const bad of [0, -2, NaN, undefined, null, 'x']) assert.equal(stepFor(bad), 0)
  })

  test('the rules are frozen', () => {
    assert.ok(Object.isFrozen(TIERS) && Object.isFrozen(TIERS.big) && Object.isFrozen(KEY.pitchClasses))
  })
})

// ---------------------------------------------------------------------------

describe('measure', () => {
  test('a 1 kHz sine at amplitude 0.5: peak -6.02 dB, loudest 300 ms -9.03 dB', () => {
    const m = measure(sine(1000, 0.5, 1))
    near(m.peakDb, db(0.5), 0.2, 'peakDb')
    near(m.loud300Db, db(0.5) - 3.0103, 0.2, 'loud300Db')
    near(m.tailDb, db(0.5) - 3.0103, 0.2, 'tailDb of a sine still playing')
    near(m.lengthMs, 1000, 0.01, 'lengthMs')
  })

  test('a 1 kHz sine at amplitude 0.1 reads 14 dB lower', () => {
    const m = measure(sine(1000, 0.1, 0.8))
    near(m.peakDb, -20, 0.2, 'peakDb')
    near(m.loud300Db, -23.01, 0.2, 'loud300Db')
  })

  test('the loudest 300 ms is found wherever it sits', () => {
    const quiet = sine(1000, 0.05, 1)
    const loud = sine(1000, 0.5, 0.3)
    const x = new Float32Array(quiet.length * 2 + loud.length)
    x.set(quiet, 0); x.set(loud, quiet.length); x.set(quiet, quiet.length + loud.length)
    near(measure(x).loud300Db, db(0.5) - 3.0103, 0.2, 'loud300Db')
  })

  test('a sound shorter than 300 ms is measured over its whole length', () => {
    near(measure(sine(1000, 0.5, 0.1)).loud300Db, db(0.5) - 3.0103, 0.2, 'loud300Db')
  })

  test('phone band is a straight energy share: 100 and 250 Hz out, 311 Hz and 1 kHz in', () => {
    const share = (hz) => measure(sine(hz, 0.5, 1)).bandShare
    assert.ok(share(100) < 0.05, `100 Hz bandShare ${share(100)}`)
    assert.ok(share(250) < 0.05, `250 Hz bandShare ${share(250)}`)
    assert.ok(share(311) > 0.95, `311 Hz (E flat 4) bandShare ${share(311)}`)
    assert.ok(share(1000) > 0.99, `1 kHz bandShare ${share(1000)}`)
    assert.ok(share(5900) > 0.95, `5.9 kHz bandShare ${share(5900)}`)
    assert.ok(share(12000) < 0.05, '12 kHz is over the band')
  })

  test('phone band: two equal tones, one each side of 300 Hz, split it in half', () => {
    const x = sine(1000, 0.3, 1)
    const lo = sine(100, 0.3, 1)
    for (let i = 0; i < x.length; i++) x[i] += lo[i]
    near(measure(x).bandShare, 0.5, 0.03, 'half in band')
  })

  test('a struck note fades: tail well under -50 dB', () => {
    assert.ok(measure(normalize(struck(1000, 0.5), 'big')).tailDb < -50)
  })

  test('silence and an empty array read the floor, never -Infinity', () => {
    for (const x of [new Float32Array(4410), new Float32Array(0)]) {
      const m = measure(x)
      assert.equal(m.peakDb, -120)
      assert.equal(m.loud300Db, -120)
      assert.equal(m.tailDb, -120)
      assert.equal(m.bandShare, 0)
      assert.ok(JSON.stringify(m).length > 0)
    }
  })

  test('a 2-second sound measures in under 30 ms', () => {
    const x = struck(700, 2)
    measure(x)
    const times = []
    for (let i = 0; i < 5; i++) {
      const t0 = performance.now()
      measure(x)
      times.push(performance.now() - t0)
    }
    const median = times.sort((a, b) => a - b)[2]
    assert.ok(median < 30, `median ${median.toFixed(1)} ms`)
  })
})

// ---------------------------------------------------------------------------

describe('normalize', () => {
  for (const [tier, t] of Object.entries(TIERS)) {
    test(`hits the ${tier} tier (${t.db} dB) within 0.3 dB, peak under the ceiling`, () => {
      for (const x of [sine(1000, 0.01, 0.6), struck(880, 0.5, 0.9), sine(600, 0.3, 0.12)]) {
        const m = measure(normalize(x, tier))
        near(m.loud300Db, t.db, 0.3, `${tier} loud300Db`)
        assert.ok(m.peakDb <= PEAK_CEILING_DB, `peak ${m.peakDb}`)
      }
    })
  }

  test('a plain sine at every tier is only scaled: the knee never touches it', () => {
    for (const [tier, t] of Object.entries(TIERS)) {
      const x = sine(1000, 0.2, 0.6)
      const out = normalize(x, tier)
      const gain = 10 ** ((t.db - measure(x).loud300Db) / 20)
      let worst = 0
      for (let i = 0; i < x.length; i++) worst = Math.max(worst, Math.abs(out[i] - x[i] * gain))
      assert.ok(worst < 1e-6, `${tier}: off plain scaling by ${worst}`)
    }
  })

  test('a 20 dB-crest click train hits every tier within 0.3 dB, peak at or under -1 dB', () => {
    const x = clickTrain()
    const raw = measure(x)
    assert.ok(raw.peakDb - raw.loud300Db >= 20, `crest ${raw.peakDb - raw.loud300Db} dB`)
    // Plain scaling to the big tier would put the peak over the ceiling.
    assert.ok(raw.peakDb + (TIERS.big.db - raw.loud300Db) > PEAK_CEILING_DB)
    for (const [tier, t] of Object.entries(TIERS)) {
      const m = measure(normalize(x, tier))
      near(m.loud300Db, t.db, 0.3, `${tier} loud300Db`)
      assert.ok(m.peakDb <= PEAK_CEILING_DB, `${tier} peak ${m.peakDb}`)
    }
  })

  test('the knee bends only the peaks: everything 6 dB under the ceiling is plain scaling', () => {
    const x = clickTrain()
    const out = normalize(x, 'big')
    const knee = 10 ** ((PEAK_CEILING_DB - 6) / 20) * 0.999
    let k = null
    let bent = 0
    for (let i = 0; i < x.length; i++) {
      if (Math.abs(out[i]) < knee) {
        if (Math.abs(x[i]) < 1e-3) continue
        k ??= out[i] / x[i]
        near(out[i] / x[i], k, 1e-4, `sample ${i} ratio`)
      } else bent++
    }
    assert.ok(bent > 0, 'some peaks went through the knee')
  })

  test('a sound that is all spike falls back to a plain pull-down to the ceiling', () => {
    const x = new Float32Array(SR)
    x[22050] = 0.9 // one sample in a second of silence: no level can reach the tier
    const out = normalize(x, 'big')
    const m = measure(out)
    near(m.peakDb, PEAK_CEILING_DB, 0.01, 'peak pulled to the ceiling')
    assert.ok(m.peakDb <= PEAK_CEILING_DB)
    assert.ok(m.loud300Db < TIERS.big.db - 1, `loud300 ${m.loud300Db} should fall short of the tier`)
    assert.ok(out.every((v, i) => i === 22050 || v === 0))
  })

  test('returns a new Float32Array and never changes its input', () => {
    const x = sine(1000, 0.2, 0.4)
    const before = Float32Array.from(x)
    const out = normalize(x, 'small')
    assert.notEqual(out, x)
    assert.ok(out instanceof Float32Array)
    assert.equal(out.length, x.length)
    assert.deepEqual(x, before)
    const arr = Array.from(before)
    normalize(arr, 'tap')
    assert.deepEqual(arr, Array.from(before), 'a plain array is untouched too')
  })

  test('silence comes back as a silent copy; an unknown tier throws', () => {
    const z = new Float32Array(100)
    const out = normalize(z, 'big')
    assert.notEqual(out, z)
    assert.ok(out.every((v) => v === 0))
    assert.throws(() => normalize(sine(1000, 0.1, 0.1), 'huge'), /unknown tier/)
  })
})

// ---------------------------------------------------------------------------

describe('check', () => {
  const good = recipe('checkin', [
    { v: 'pan', n: 'Bb4', at: 0, len: 0.3, lv: 1 },
    { v: 'pluck', n: 'Eb5', at: 0.1, len: 0.4, lv: 0.8, to: 'G5' },
    { v: 'paper', n: 'up', at: 0, len: 0.2, lv: 0.5 },
  ])
  const goodSamples = normalize(struck(1000, 0.6), 'big')

  test('returns the seven rules in order, each with a plain sentence', () => {
    const results = check(good, goodSamples)
    assert.deepEqual(results.map((r) => r.id), ['length', 'peak', 'level', 'band', 'key', 'tail', 'shape'])
    for (const r of results) {
      assert.deepEqual(Object.keys(r).sort(), ['id', 'label', 'limit', 'pass', 'value', 'why'])
      assert.equal(typeof r.pass, 'boolean')
      assert.equal(typeof r.label, 'string')
      assert.match(r.why, /^[A-Z0-9].*\.$/, `${r.id}: "${r.why}"`)
    }
    assert.ok(JSON.stringify(results))
  })

  test('a well-made sound passes everything', () => {
    const failed = check(good, goodSamples).filter((r) => !r.pass)
    assert.deepEqual(failed, [])
  })

  test('length: passes inside the limit, fails past it (touch moments allow 120 ms)', () => {
    const tapOk = byId(check(recipe('tap', [{ v: 'wood', n: 'Bb5', at: 0, len: 0.05, lv: 1 }]), normalize(struck(1000, 0.06), 'tap')), 'length')
    assert.equal(tapOk.pass, true)
    assert.equal(tapOk.limit, 120)
    const tapLong = byId(check(recipe('tap', [{ v: 'wood', n: 'Bb5', at: 0.02, len: 0.16, lv: 1 }]), goodSamples), 'length')
    assert.equal(tapLong.pass, false)
    assert.equal(tapLong.value, 180)
    assert.equal(tapLong.why, 'Longer than a touch sound should be: 180 ms, limit 120 ms.')
    const bigLong = byId(check(recipe('celebrate', [{ v: 'pan', n: 'Eb5', at: 1.5, len: 0.8, lv: 1 }]), goodSamples), 'length')
    assert.equal(bigLong.pass, false)
    assert.equal(bigLong.why, 'Longer than a big moment should be: 2.3 s, limit 2 s.')
    // A tap-tier moment outside the touch family keeps the tier's 300 ms.
    assert.equal(byId(check(recipe('sheetOpen', [{ v: 'paper', n: 'up', at: 0, len: 0.25, lv: 1 }]), goodSamples), 'length').pass, true)
  })

  test('peak: a normalized render passes, a raw full-scale one fails', () => {
    assert.equal(byId(check(good, goodSamples), 'peak').pass, true)
    const raw = byId(check(good, struck(1000, 0.6, 1.0)), 'peak')
    assert.equal(raw.pass, false)
    assert.match(raw.why, /ceiling/)
  })

  test('level: on tier passes; too quiet, too loud and ceiling-capped fail', () => {
    assert.equal(byId(check(good, goodSamples), 'level').pass, true)
    const quiet = byId(check(good, normalize(struck(1000, 0.6), 'tap')), 'level')
    assert.equal(quiet.pass, false)
    assert.match(quiet.why, /^Quieter than a big moment should be/)
    const loud = byId(check(recipe('tap', []), normalize(struck(1000, 0.1), 'big')), 'level')
    assert.equal(loud.pass, false)
    assert.match(loud.why, /^Louder than a tap or sheet should be/)
    const spiky = new Float32Array(SR)
    spiky[22050] = 0.9 // all spike: normalize falls back to the plain pull-down
    const capped = byId(check(good, normalize(spiky, 'big')), 'level')
    assert.equal(capped.pass, false)
    assert.match(capped.why, /peaks reach the ceiling first/)
  })

  test('band: 1 kHz passes, 100 Hz fails and says it is too low', () => {
    assert.equal(byId(check(good, goodSamples), 'band').pass, true)
    const low = byId(check(good, normalize(struck(100, 0.6), 'big')), 'band')
    assert.equal(low.pass, false)
    assert.match(low.why, /too low for a phone/)
    const high = byId(check(good, normalize(struck(12000, 0.6), 'big')), 'band')
    assert.equal(high.pass, false)
    assert.match(high.why, /over 6 kHz/)
  })

  test('key: every pitched note and glide in E-flat pentatonic passes; anything else fails', () => {
    const ok = byId(check(recipe('checkin', [
      { v: 'pan', n: 'Eb4', at: 0, len: 0.1 }, { v: 'pan', n: 'F4', at: 0.1, len: 0.1 },
      { v: 'bell', n: 'G5', at: 0.2, len: 0.1 }, { v: 'coin', n: 'Bb6', at: 0.3, len: 0.1 },
      { v: 'pluck', n: 'C5', at: 0.4, len: 0.1, to: 'Eb6' }, { v: 'wave', n: 'swell', at: 0, len: 0.5 },
    ]), goodSamples), 'key')
    assert.equal(ok.pass, true)
    assert.equal(ok.value, 0)
    const offNote = byId(check(recipe('checkin', [{ v: 'pan', n: 'E5', at: 0, len: 0.2 }]), goodSamples), 'key')
    assert.equal(offNote.pass, false)
    assert.equal(offNote.value, 1)
    assert.match(offNote.why, /E5/)
    const offGlide = byId(check(recipe('send', [{ v: 'pluck', n: 'Eb5', at: 0, len: 0.1, to: 'A5' }]), goodSamples), 'key')
    assert.equal(offGlide.pass, false)
    assert.match(offGlide.why, /A5 \(glide\)/)
    const notANote = byId(check(recipe('checkin', [{ v: 'pan', n: 'H4', at: 0, len: 0.2 }, { v: 'pan', n: 'D#5', at: 0, len: 0.2 }]), goodSamples), 'key')
    assert.equal(notANote.pass, false)
    assert.equal(notANote.value, 2)
    const cFlat = byId(check(recipe('checkin', [{ v: 'pan', n: 'Cb5', at: 0, len: 0.2 }]), goodSamples), 'key')
    assert.equal(cFlat.pass, false, 'C flat is B, not in the key')
    const unpitched = byId(check(recipe('sheetOpen', [{ v: 'paper', n: 'up', at: 0, len: 0.16 }]), goodSamples), 'key')
    assert.equal(unpitched.pass, true)
  })

  test('tail: a fading note passes, a sound cut off mid-note fails', () => {
    assert.equal(byId(check(good, goodSamples), 'tail').pass, true)
    const cut = byId(check(good, normalize(sine(1000, 0.3, 0.6), 'big')), 'tail')
    assert.equal(cut.pass, false)
    assert.match(cut.why, /^Still sounding when it ends/)
  })

  test('shape: good news must not fall, a miss must not rise, neutral may do either', () => {
    const rising = [{ v: 'pan', n: 'Bb4', at: 0, len: 0.1 }, { v: 'pan', n: 'Eb5', at: 0.1, len: 0.2 }]
    const falling = [{ v: 'pan', n: 'Bb4', at: 0, len: 0.1 }, { v: 'pan', n: 'Eb4', at: 0.1, len: 0.2 }]
    const shape = (m, notes) => byId(check(recipe(m, notes), goodSamples), 'shape')

    assert.equal(shape('checkin', rising).pass, true)
    assert.equal(shape('checkin', rising).value, 5)
    const upFalls = shape('checkin', falling)
    assert.equal(upFalls.pass, false)
    assert.equal(upFalls.value, -7)
    assert.match(upFalls.why, /^Falls when it should rise/)

    assert.equal(shape('missed', falling).pass, true)
    const downRises = shape('error', rising)
    assert.equal(downRises.pass, false)
    assert.match(downRises.why, /^Rises when it should fall/)

    assert.equal(shape('notice', rising).pass, true)
    assert.equal(shape('notice', falling).pass, true)
    assert.equal(shape('notice', falling).limit, null)

    // Holding one pitch is fine both ways.
    const flat = [{ v: 'wood', n: 'G5', at: 0, len: 0.05 }, { v: 'wood', n: 'G5', at: 0.06, len: 0.05 }]
    assert.equal(shape('toggle', flat).pass, true)
    assert.equal(shape('error', flat).pass, true)

    // No pitched note: nothing to check.
    const none = shape('send', [{ v: 'paper', n: 'tap', at: 0, len: 0.05 }])
    assert.equal(none.pass, true)
    assert.equal(none.value, null)
    assert.equal(shape('missed', []).pass, true)

    // Start order, not array order; a glide's target is where the last note ends.
    assert.equal(shape('checkin', [rising[1], rising[0]]).pass, true)
    assert.equal(shape('send', [{ v: 'pluck', n: 'Eb5', at: 0, len: 0.14, to: 'Bb5' }]).pass, true)
    assert.equal(shape('send', [{ v: 'pluck', n: 'Eb5', at: 0, len: 0.14, to: 'Bb4' }]).pass, false)
  })

  test('every check id both passes and fails somewhere above', () => {
    // A compact re-run: one passing and one failing input for each id.
    const fails = {
      length: check(recipe('tap', [{ v: 'wood', n: 'Bb5', at: 0, len: 0.2 }]), goodSamples),
      peak: check(good, struck(1000, 0.6, 1)),
      level: check(good, normalize(struck(1000, 0.6), 'tap')),
      band: check(good, normalize(struck(100, 0.6), 'big')),
      key: check(recipe('checkin', [{ v: 'pan', n: 'D5', at: 0, len: 0.2 }]), goodSamples),
      tail: check(good, normalize(sine(1000, 0.3, 0.6), 'big')),
      shape: check(recipe('missed', [{ v: 'pan', n: 'Eb4', at: 0, len: 0.2 }, { v: 'pan', n: 'Bb4', at: 0.2, len: 0.2 }]), goodSamples),
    }
    const passes = check(good, goodSamples)
    for (const id of ['length', 'peak', 'level', 'band', 'key', 'tail', 'shape']) {
      assert.equal(byId(passes, id).pass, true, `${id} should pass`)
      assert.equal(byId(fails[id], id).pass, false, `${id} should fail`)
    }
  })

  test('an unknown moment throws', () => {
    assert.throws(() => check(recipe('dance', []), goodSamples), /unknown moment "dance"/)
  })
})

// ---------------------------------------------------------------------------

describe('moments.js', () => {
  test('23 unique ids, exactly the game\'s SOUND_CUES', () => {
    const ids = MOMENTS.map((m) => m.id)
    assert.equal(ids.length, 23)
    assert.equal(new Set(ids).size, 23)
    assert.deepEqual([...ids].sort(), [...IDS].sort())
  })

  test('today, todayDb, rank and gap match SOUND_CUES', () => {
    for (const m of MOMENTS) {
      const cue = SOUND_CUES[m.id]
      assert.deepEqual([m.today, m.todayDb, m.rank, m.gap], [cue.file, cue.db, cue.rank, cue.gap], m.id)
    }
  })

  test('every today file is an .mp3', () => {
    for (const m of MOMENTS) assert.match(m.today, /\.mp3$/, m.id)
  })

  test('families, tiers and moods are the kit\'s', () => {
    const group = (key) => {
      const out = {}
      for (const m of MOMENTS) (out[m[key]] ??= []).push(m.id)
      for (const k of Object.keys(out)) out[k].sort()
      return out
    }
    const sorted = (o) => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, [...v].sort()]))
    assert.deepEqual(group('family'), sorted({
      touch: ['tap', 'toggle', 'press', 'select'],
      paper: ['sheetOpen', 'sheetClose', 'notice', 'error'],
      clan: ['send', 'receive', 'friend', 'cheer'],
      sea: ['sail', 'arrive', 'settle'],
      progress: ['checkin', 'approved', 'reward', 'purchase', 'build', 'goalComplete', 'celebrate', 'missed'],
    }))
    assert.deepEqual(group('tier'), sorted({
      tap: ['tap', 'toggle', 'press', 'select', 'send', 'sheetOpen', 'sheetClose'],
      notice: ['notice', 'error', 'receive'],
      small: ['friend', 'sail', 'arrive', 'settle', 'purchase', 'missed', 'reward'],
      big: ['checkin', 'build', 'goalComplete', 'celebrate', 'approved', 'cheer'],
    }))
    const moods = group('mood')
    assert.deepEqual(moods.down, ['error', 'missed'])
    assert.deepEqual(moods.neutral, ['arrive', 'notice', 'receive', 'sail', 'sheetClose', 'sheetOpen', 'tap'])
    assert.equal(moods.up.length, 23 - 2 - 7)
    for (const m of MOMENTS) {
      assert.ok(FAMILIES[m.family], `${m.id} family`)
      assert.ok(TIERS[m.tier], `${m.id} tier`)
    }
  })

  test('touch moments allow 120 ms; the rest take their tier\'s length', () => {
    for (const m of MOMENTS) {
      if (m.family === 'touch') assert.equal(m.maxLen, 0.12, m.id)
      else if (m.id === 'checkin') assert.equal(m.maxLen, 2.7, m.id) // rings like the shipped one
      else assert.equal(m.maxLen, undefined, m.id)
    }
  })

  test('every moment has a name and a plain one-line description', () => {
    for (const m of MOMENTS) {
      assert.match(m.name, /^[A-Z]/, m.id)
      assert.ok(m.name.split(' ').length <= 4, `${m.id} name is short`)
      assert.match(m.what, /^[A-Z].*\.$/, m.id)
      assert.equal(typeof m.todayDb, 'number')
    }
  })

  test('sequences: four stretches of real play with room for every sound', () => {
    assert.deepEqual(SEQUENCES.map((s) => s.id), ['morning', 'chat', 'voyage', 'bad-day'])
    assert.deepEqual(SEQUENCES.map((s) => s.steps.map(([id]) => id)), [
      ['sheetOpen', 'checkin', 'reward'],
      ['send', 'receive', 'receive'],
      ['press', 'sail', 'arrive', 'settle'],
      ['tap', 'error', 'missed'],
    ])
    const moment = Object.fromEntries(MOMENTS.map((m) => [m.id, m]))
    for (const s of SEQUENCES) {
      assert.ok(typeof s.name === 'string' && s.name.length > 0)
      assert.ok(s.steps.length >= 3 && s.steps.length <= 5, s.id)
      assert.equal(s.steps[0][1], 0, `${s.id} starts at 0`)
      const lastAt = {}
      s.steps.forEach(([id, at], i) => {
        assert.ok(moment[id], `${s.id}: ${id} is a moment`)
        if (i > 0) {
          const [prevId, prevAt] = s.steps[i - 1]
          const room = Math.min(moment[prevId].maxLen ?? TIERS[moment[prevId].tier].maxLen, 1)
          assert.ok(at >= prevAt + room - 1e-9, `${s.id}: ${id} at ${at}s starts before ${prevId} has room`)
        }
        if (id in lastAt) assert.ok(at - lastAt[id] >= moment[id].gap / 1000, `${s.id}: ${id} repeats inside its gap`)
        lastAt[id] = at
      })
    }
  })
})

// ---------------------------------------------------------------------------

describe('purity', () => {
  test('the three modules import only each other: no engine, no Node, no DOM', () => {
    for (const file of ['language.js', 'checks.js', 'moments.js']) {
      const src = readFileSync(new URL(`../${file}`, import.meta.url), 'utf8')
      const imports = [...src.matchAll(/^\s*import\b[^'"]*['"]([^'"]+)['"]/gm)].map((m) => m[1])
      for (const spec of imports) assert.ok(['./language.js', './moments.js'].includes(spec), `${file} imports ${spec}`)
      assert.doesNotMatch(src, /\brequire\(|\bprocess\.\w|\bdocument\.\w|\bwindow\.\w|\bimport\(/, file)
      assert.doesNotMatch(src, /Math\.random/, file)
    }
  })
})

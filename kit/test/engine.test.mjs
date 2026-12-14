// Engine tests: notes.js, voices.js, render.js.
//   node --test kit/test/engine.test.mjs
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { A4, hz, isNote, noteName, midiOf } from '../notes.js'
import { SAMPLE_RATE, INSTRUMENTS, lengthOf, render } from '../render.js'
import { VOICES, mulberry32 } from '../voices.js'

const SR = SAMPLE_RATE

// --- helpers -------------------------------------------------------------------

function one(v, n, { at = 0, len = 0.4, lv = 1, to } = {}) {
  const note = { v, n, at, len, lv }
  if (to) note.to = to
  return { id: `${v}-test`, notes: [note] }
}

function peakOf(x) {
  let p = 0
  for (let i = 0; i < x.length; i++) p = Math.max(p, Math.abs(x[i]))
  return p
}

// The pitch of x[from, from + size) by YIN (de Cheveigne and Kawahara 2002):
// the first lag whose cumulative-mean-normalised difference dips under 0.15,
// refined by a parabola. Good to well under 1% on these voices.
function pitchOf(x, from, size, lo = 100, hi = 6000) {
  const maxLag = Math.ceil(SR / lo)
  const minLag = Math.max(2, Math.floor(SR / hi))
  const n = size - maxLag
  const d = new Float64Array(maxLag + 2)
  for (let lag = 1; lag <= maxLag + 1; lag++) {
    let s = 0
    for (let j = 0; j < n; j++) {
      const e = x[from + j] - x[from + j + lag]
      s += e * e
    }
    d[lag] = s
  }
  const c = new Float64Array(maxLag + 2)
  let run = 0
  c[0] = 1
  for (let lag = 1; lag <= maxLag + 1; lag++) {
    run += d[lag]
    c[lag] = run > 0 ? (d[lag] * lag) / run : 1
  }
  for (let lag = minLag; lag <= maxLag; lag++) {
    if (c[lag] < 0.15) {
      while (lag + 1 <= maxLag && c[lag + 1] < c[lag]) lag++
      const a = c[lag - 1]
      const b = c[lag]
      const g = c[lag + 1]
      const shift = (a - g) / (2 * (a - 2 * b + g) || 1)
      return SR / (lag + shift)
    }
  }
  return NaN
}

// Share of the energy between lo and hi Hz (radix-2 FFT of the zero-padded signal).
function bandShare(x, lo = 300, hi = 6000) {
  let n = 1
  while (n < x.length) n <<= 1
  const re = new Float64Array(n)
  const im = new Float64Array(n)
  for (let i = 0; i < x.length; i++) re[i] = x[i]
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1
    for (; j & bit; bit >>= 1) j ^= bit
    j ^= bit
    if (i < j) {
      ;[re[i], re[j]] = [re[j], re[i]]
    }
  }
  for (let size = 2; size <= n; size <<= 1) {
    const ang = (-2 * Math.PI) / size
    for (let i = 0; i < n; i += size) {
      for (let k = 0; k < size / 2; k++) {
        const wr = Math.cos(ang * k)
        const wi = Math.sin(ang * k)
        const a = i + k
        const b = a + size / 2
        const tr = re[b] * wr - im[b] * wi
        const ti = re[b] * wi + im[b] * wr
        re[b] = re[a] - tr
        im[b] = im[a] - ti
        re[a] += tr
        im[a] += ti
      }
    }
  }
  let total = 0
  let inside = 0
  for (let k = 1; k < n / 2; k++) {
    const f = (k * SR) / n
    const p = re[k] * re[k] + im[k] * im[k]
    total += p
    if (f >= lo && f <= hi) inside += p
  }
  return inside / total
}

// Every instrument with its notes or modes, at a typical pitch and length.
const TYPICAL = [
  ['pan', 'Bb5', 0.9], ['bell', 'Eb6', 0.8], ['glint', 'Eb7', 0.3], ['coin', 'Eb7', 0.4],
  ['thump', 'F4', 0.4], ['wood', 'Bb5', 0.08], ['pluck', 'Eb5', 0.3],
  ['paper', 'up', 0.16], ['paper', 'down', 0.14], ['paper', 'tap', 0.06],
  ['wave', 'swell', 1.4], ['wave', 'lap', 0.8],
]

// The check-in recipe from the proposal page (Outposts sound kit.html, R.checkin), as objects.
const CHECKIN = {
  id: 'checkin-proposal',
  moment: 'checkin',
  label: 'Steel-drum run',
  notes: [
    { v: 'pan', n: 'Bb4', at: 0, len: 0.09, lv: 1 },
    { v: 'pan', n: 'Eb5', at: 0.066, len: 0.09, lv: 1 },
    { v: 'pan', n: 'G5', at: 0.132, len: 0.09, lv: 1 },
    { v: 'pan', n: 'Bb5', at: 0.198, len: 0.1, lv: 1 },
    { v: 'pan', n: 'Eb6', at: 0.276, len: 0.4, lv: 1 },
    { v: 'bell', n: 'Eb6', at: 0.276, len: 0.4, lv: 0.4 },
    { v: 'pan', n: 'Eb5', at: 0.276, len: 0.26, lv: 0.7 },
    { v: 'glint', n: 'Bb6', at: 0.376, len: 0.07, lv: 1 },
    { v: 'coin', n: 'Eb7', at: 0.446, len: 0.24, lv: 1 },
  ],
}

// --- notes.js ------------------------------------------------------------------

test('A4 is 440 and Eb5 is 622.25 Hz', () => {
  assert.equal(A4, 440)
  assert.equal(hz('A4'), 440)
  assert.ok(Math.abs(hz('Eb5') - 622.254) < 0.001)
  assert.ok(Math.abs(hz('C4') - 261.626) < 0.001)
  assert.equal(midiOf('A4'), 69)
  assert.equal(midiOf('Eb4'), 63)
})

test('hz / noteName / midiOf round trip, flats only', () => {
  for (let m = 12; m <= 131; m++) {
    const name = noteName(m)
    assert.ok(!name.includes('#'), name)
    assert.ok(isNote(name), name)
    assert.equal(midiOf(name), m)
    assert.ok(Math.abs(hz(name) - 440 * 2 ** ((m - 69) / 12)) < 1e-9 * hz(name))
  }
  assert.equal(noteName(63), 'Eb4')
  assert.equal(noteName(61), 'Db4')
  assert.equal(noteName(70), 'Bb4')
  assert.equal(noteName(60), 'C4')
})

test('isNote tells names from modes, and bad names throw clearly', () => {
  for (const s of ['Bb4', 'Eb5', 'G5', 'C6', 'A0', 'B9']) assert.equal(isNote(s), true, s)
  for (const s of ['up', 'swell', 'C#5', 'H4', 'Eb', 'eb5', 'Eb10', '', null, 5]) assert.equal(isNote(s), false, String(s))
  assert.throws(() => hz('Q5'), /Not a note name: "Q5"/)
  assert.throws(() => hz('C#5'), /Db5/)
  assert.throws(() => noteName(63.5), /MIDI/)
  assert.throws(() => noteName(200), /MIDI/)
})

// --- instruments ---------------------------------------------------------------

test('INSTRUMENTS lists the nine, with the fixed modes', () => {
  assert.deepEqual(Object.keys(INSTRUMENTS).sort(), ['bell', 'coin', 'glint', 'pan', 'paper', 'pluck', 'thump', 'wave', 'wood'])
  assert.deepEqual([...INSTRUMENTS.paper.modes], ['up', 'down', 'tap'])
  assert.deepEqual([...INSTRUMENTS.wave.modes], ['swell', 'lap'])
  for (const [id, info] of Object.entries(INSTRUMENTS)) {
    assert.equal(info.pitched, !info.modes, id)
    assert.equal(typeof VOICES[id], 'function', id)
  }
})

// Every instrument at three pitches (or every mode), plain and gliding.
function everyNote() {
  const list = []
  for (const [v, info] of Object.entries(INSTRUMENTS)) {
    if (info.pitched) {
      for (const n of ['Eb4', 'Bb5', 'Eb7']) list.push([v, n, undefined])
      list.push([v, 'Eb5', 'Bb5'])
    } else {
      for (const n of info.modes) list.push([v, n, undefined])
    }
  }
  return list
}

test('every instrument and mode renders finite, audible samples', () => {
  for (const [v, n, to] of everyNote()) {
    for (const len of [0.03, 0.3, 1.5]) {
      for (const semitones of [0, 12]) {
        const x = render(one(v, n, { len, to }), { semitones, detune: 0.02 })
        for (let i = 0; i < x.length; i++) {
          if (!Number.isFinite(x[i])) assert.fail(`${v} ${n} len ${len}: sample ${i} is ${x[i]}`)
        }
        assert.ok(peakOf(x) > 1e-3, `${v} ${n} len ${len} is silent`)
      }
    }
  }
})

test('silence before at, nothing after at + len + 0.01', () => {
  for (const [v, n, to] of everyNote()) {
    for (const [at, len] of [[0.1234567, 0.25], [0, 0.05], [0.5, 0.71]]) {
      const pad = { v: 'glint', n: 'Eb6', at: 0, len: 0.001, lv: 0 } // stretch the buffer past the note
      const recipe = { notes: [{ v, n, at, len, lv: 1, ...(to ? { to } : {}) }, { ...pad, at: at + len + 0.2 }] }
      const x = render(recipe, { semitones: 3, detune: 0.03 })
      const first = at * SR
      const last = (at + len + 0.01) * SR
      for (let i = 0; i < x.length; i++) {
        if ((i < first || i > last) && x[i] !== 0) {
          assert.fail(`${v} ${n} at ${at} len ${len}: sample ${i} (${(i / SR).toFixed(5)} s) is ${x[i]}, window ${(first / SR).toFixed(5)}..${(last / SR).toFixed(5)} s`)
        }
      }
    }
  }
})

test('len is the time to -60 dB, and the end fades without a click', () => {
  for (const [v, n, len] of TYPICAL) {
    const at = 0.05
    const x = render(one(v, n, { at, len }))
    const peak = peakOf(x)
    // RMS envelope in 5 ms windows from the note's start.
    const w = Math.round(0.005 * SR)
    const start = Math.ceil(at * SR)
    const env = []
    for (let i = start; i + w <= x.length; i += w) {
      let s = 0
      for (let j = 0; j < w; j++) s += x[i + j] * x[i + j]
      env.push(Math.sqrt(s / w))
    }
    const top = Math.max(...env)
    let t60 = 0
    env.forEach((e, k) => {
      if (e > top * 0.001) t60 = (k + 1) * w / SR
    })
    assert.ok(t60 <= len + 0.01 + 1e-9, `${v} ${n}: still above -60 dB at ${t60.toFixed(3)} s, len ${len}`)
    assert.ok(t60 >= 0.75 * len, `${v} ${n}: down 60 dB at ${t60.toFixed(3)} s, well before len ${len}`)
    // The fade after len: no sample-to-sample step bigger than -50 dB of the peak.
    const from = Math.floor((at + len) * SR)
    const to = Math.min(x.length - 1, Math.ceil((at + len + 0.01) * SR) + 1)
    let jump = 0
    for (let i = from; i <= to; i++) jump = Math.max(jump, Math.abs(x[i] - x[i - 1]))
    assert.ok(jump < peak * 10 ** (-50 / 20), `${v} ${n}: step of ${(20 * Math.log10(jump / peak)).toFixed(1)} dB in the end fade`)
    // The 3 ms attack: the first sample of the note is zero.
    assert.equal(x[start], 0, `${v} ${n}: first sample not zero`)
  }
})

test('most of each voice sits between 300 Hz and 6 kHz', () => {
  for (const [v, n, len] of TYPICAL) {
    const share = bandShare(render(one(v, n, { len })))
    assert.ok(share >= 0.7, `${v} ${n}: only ${(share * 100).toFixed(1)}% in 300-6000 Hz`)
  }
})

test('a thump at F4 carries most of its energy above 300 Hz', () => {
  const x = render(one('thump', 'F4', { len: 0.4 }))
  assert.ok(bandShare(x, 300, 20000) > 0.7)
})

// --- render.js -----------------------------------------------------------------

test('deterministic: the same input gives identical samples', () => {
  const recipe = { notes: TYPICAL.map(([v, n, len], i) => ({ v, n, at: i * 0.05, len, lv: 0.8 })) }
  const a = render(recipe, { seed: 7, semitones: 2, detune: 0.01 })
  render(CHECKIN) // reuse the engine's scratch space in between
  render(one('wave', 'swell', { len: 1.9 }))
  const b = render(recipe, { seed: 7, semitones: 2, detune: 0.01 })
  assert.equal(a.length, b.length)
  assert.ok(a.every((s, i) => Object.is(s, b[i])), 'two renders differ')
  // The seed changes the noise; one note's texture does not depend on its neighbours.
  const c = render(recipe, { seed: 8, semitones: 2, detune: 0.01 })
  assert.ok(c.some((s, i) => s !== a[i]), 'seed had no effect')
  const alone = render({ notes: [{ v: 'paper', n: 'up', at: 0, len: 0.16, lv: 1 }] }, { seed: 3 })
  const withOther = render({ notes: [{ v: 'wave', n: 'lap', at: 0.5, len: 0.3, lv: 1 }, { v: 'paper', n: 'up', at: 0, len: 0.16, lv: 1 }] }, { seed: 3 })
  for (let i = 0; i < alone.length; i++) assert.ok(Object.is(alone[i], withOther[i]), `paper changed at ${i} when a later note was added`)
})

test('mulberry32 is the repo generator', () => {
  // Values from the repo's `seeded` (scripts/sounds/compose-checkin.mjs, origin/main).
  const r = mulberry32(20261113)
  assert.deepEqual([r(), r(), r(), r()], [0.7961874215397984, 0.2869089210871607, 0.6110482160001993, 0.9620725377462804])
  const q = mulberry32(1)
  assert.deepEqual([q(), q()], [0.6270739405881613, 0.002735721180215478])
})

test('fuzz: odd lengths, extreme notes, big shifts and other sample rates stay finite and in their window', () => {
  const r = mulberry32(2026)
  const ids = Object.keys(INSTRUMENTS)
  for (let k = 0; k < 60; k++) {
    const sampleRate = [8000, 22050, 44100, 48000, 96000][Math.floor(r() * 5)]
    const opts = { sampleRate, semitones: Math.round(r() * 480 - 240) / 10, detune: r() * 0.9 - 0.45, seed: Math.floor(r() * 1e9) }
    const info = INSTRUMENTS[ids[Math.floor(r() * ids.length)]]
    const v = ids.find((id) => INSTRUMENTS[id] === info)
    const note = {
      v,
      n: info.pitched ? noteName(24 + Math.floor(r() * 90)) : info.modes[Math.floor(r() * info.modes.length)],
      at: Math.round(r() * 5000) / 10000,
      len: [0.0005, 0.001, 0.004, 0.02, 0.3, 1.5, 3][Math.floor(r() * 7)],
      lv: r(),
    }
    if (info.pitched && r() < 0.3) note.to = noteName(24 + Math.floor(r() * 90))
    const x = render({ notes: [note, { v: 'glint', n: 'C4', at: note.at + note.len + 0.05, len: 0.001, lv: 0 }] }, opts)
    const where = `${JSON.stringify(note)} ${JSON.stringify(opts)}`
    for (let i = 0; i < x.length; i++) {
      if (!Number.isFinite(x[i]) || Math.abs(x[i]) > 4) assert.fail(`sample ${i} is ${x[i]}: ${where}`)
      if ((i < note.at * sampleRate || i > (note.at + note.len + 0.01) * sampleRate) && x[i] !== 0) assert.fail(`sample ${i} outside the note: ${where}`)
    }
  }
})

test('a note pitched past what the sample rate can carry is left silent, not garbled', () => {
  for (const v of ['pluck', 'pan', 'bell', 'glint', 'coin', 'wood', 'thump']) {
    const x = render(one(v, 'F8', { len: 0.3 }), { sampleRate: 8000, semitones: 24 })
    assert.ok(peakOf(x) < 1, `${v}: peak ${peakOf(x)}`)
    assert.ok(x.every(Number.isFinite), v)
  }
})

test('semitones +12 doubles the measured fundamental; detune is a ratio', () => {
  const cases = [['pan', 'Bb4'], ['bell', 'Eb5'], ['glint', 'Eb6'], ['coin', 'Bb5'], ['wood', 'Bb4'], ['pluck', 'Eb5']]
  for (const [v, n] of cases) {
    // 100 ms in, the bell's inharmonic partials (2.756x, 5.404x) have died away.
    const from = Math.round(0.1 * SR)
    const size = Math.round(0.04 * SR)
    const base = pitchOf(render(one(v, n, { len: 0.8 })), from, size)
    const up = pitchOf(render(one(v, n, { len: 0.8 }), { semitones: 12 }), from, size)
    const sharp = pitchOf(render(one(v, n, { len: 0.8 }), { detune: 0.03 }), from, size)
    assert.ok(Math.abs(base / hz(n) - 1) < 0.01, `${v} ${n}: measured ${base.toFixed(1)} Hz, expected ${hz(n).toFixed(1)}`)
    assert.ok(Math.abs(up / base - 2) < 0.02, `${v} ${n}: +12 gave ${(up / base).toFixed(3)}x`)
    assert.ok(Math.abs(sharp / base - 1.03) < 0.006, `${v} ${n}: detune 0.03 gave ${(sharp / base).toFixed(4)}x`)
  }
  // The thump falls, so compare the same window at both pitches, late enough
  // (60 ms) that the slap is gone and the fall has nearly settled.
  const from = Math.round(0.06 * SR)
  const size = Math.round(0.025 * SR)
  const low = pitchOf(render(one('thump', 'F4', { len: 0.4 })), from, size, 100, 3000)
  const high = pitchOf(render(one('thump', 'F4', { len: 0.4 }), { semitones: 12 }), from, size, 100, 3000)
  assert.ok(low > hz('F4') / 3 && low < hz('F4') / 2, `thump: ${low.toFixed(1)} Hz at 60 ms, expected on its way down to a third`)
  assert.ok(Math.abs(high / low - 2) < 0.04, `thump: +12 gave ${(high / low).toFixed(3)}x`)
})

test('a pluck glides to its "to" note', () => {
  const x = render(one('pluck', 'Eb5', { len: 0.5, to: 'Bb5' }))
  const early = pitchOf(x, Math.round(0.004 * SR), Math.round(0.012 * SR))
  const late = pitchOf(x, Math.round(0.3 * SR), Math.round(0.04 * SR))
  assert.ok(Math.abs(early / hz('Eb5') - 1) < 0.03, `start ${early.toFixed(1)} Hz`)
  assert.ok(Math.abs(late / hz('Bb5') - 1) < 0.01, `end ${late.toFixed(1)} Hz`)
})

test('lengthOf and the rendered length', () => {
  assert.ok(Math.abs(lengthOf({ notes: [{ v: 'pan', n: 'Eb5', at: 0, len: 0.1 }, { v: 'bell', n: 'Bb5', at: 0.5, len: 0.2 }] }) - 0.71) < 1e-12)
  assert.equal(lengthOf({ notes: [] }), 0.01)
  assert.ok(Math.abs(lengthOf(CHECKIN) - 0.696) < 1e-12)
  for (const sampleRate of [44100, 48000, 22050]) {
    const x = render(CHECKIN, { sampleRate })
    assert.equal(x.length, Math.ceil(lengthOf(CHECKIN) * sampleRate))
  }
  assert.equal(render({ notes: [] }).length, Math.ceil(0.01 * SR))
  assert.throws(() => lengthOf({ notes: [{ v: 'pan', n: 'Eb5', at: 0, len: -1 }] }), /len/)
  assert.throws(() => lengthOf({}), /notes array/)
})

test('a bad recipe throws an Error that names the note', () => {
  assert.throws(() => render({ id: 'x-a', notes: [{ v: 'pan', n: 'Eb5', at: 0, len: 0.1 }, { v: 'drum', n: 'Eb5', at: 0.1, len: 0.1 }] }),
    (e) => e instanceof Error && /Note 2 of "x-a"/.test(e.message) && /"drum"/.test(e.message) && /unknown instrument/.test(e.message))
  assert.throws(() => render({ notes: [{ v: 'pluck', n: 'E#5', at: 0, len: 0.1 }] }),
    (e) => e instanceof Error && /Note 1/.test(e.message) && /"E#5"/.test(e.message))
  assert.throws(() => render({ notes: [{ v: 'pluck', n: 'Eb5', to: 'up', at: 0, len: 0.1 }] }), /"to"/)
  assert.throws(() => render({ notes: [{ v: 'paper', n: 'sideways', at: 0, len: 0.1 }] }), /bad mode "sideways".*up, down, tap/)
  assert.throws(() => render({ notes: [{ v: 'paper', n: 'Eb5', at: 0, len: 0.1 }] }), /bad mode "Eb5"/)
  assert.throws(() => render({ notes: [{ v: 'wave', n: 'lap', to: 'Eb5', at: 0, len: 0.1 }] }), /cannot glide/)
  assert.throws(() => render({ notes: [{ v: 'toString', n: 'Eb5', at: 0, len: 0.1 }] }), /unknown instrument/)
  assert.throws(() => render({ notes: [{ v: 'pan', n: 'Eb5', at: 0, len: 0.1, lv: 2 }] }), /"lv"/)
  assert.throws(() => render({ notes: [{ v: 'pan', n: 'Eb5', at: -1, len: 0.1 }] }), /"at"/)
  assert.throws(() => render(CHECKIN, { sampleRate: 0 }), /sampleRate/)
})

test('lv scales a note linearly', () => {
  const full = render(one('bell', 'Eb5', { lv: 1 }))
  const half = render(one('bell', 'Eb5', { lv: 0.5 }))
  for (let i = 0; i < full.length; i++) assert.ok(Math.abs(half[i] - full[i] / 2) < 1e-6)
})

test('the check-in recipe from the proposal page renders, at every streak step', () => {
  let last = 0
  for (const semitones of [0, 2, 4, 5, 7, 9, 11, 12]) {
    const x = render(CHECKIN, { semitones })
    assert.equal(x.length, Math.ceil(0.696 * SR))
    assert.ok(x.every(Number.isFinite))
    const peak = peakOf(x)
    assert.ok(peak > 0.1, `streak lift ${semitones}: peak ${peak}`)
    const f = pitchOf(x, Math.round(0.01 * SR), Math.round(0.04 * SR))
    assert.ok(f > last, `streak lift ${semitones}: first note at ${f.toFixed(1)} Hz is not above the last step`)
    last = f
  }
})

test('speed: a 2 s recipe with 15 notes renders in under 40 ms', () => {
  const recipe = {
    id: 'speed-test',
    notes: [
      { v: 'wave', n: 'swell', at: 0, len: 1.99, lv: 0.5 },
      { v: 'thump', n: 'F4', at: 0, len: 0.4, lv: 0.6 },
      { v: 'pan', n: 'Bb4', at: 0.05, len: 0.8, lv: 0.7 },
      { v: 'pan', n: 'Eb5', at: 0.116, len: 0.8, lv: 0.8 },
      { v: 'pan', n: 'G5', at: 0.182, len: 0.8, lv: 0.9 },
      { v: 'pan', n: 'Bb5', at: 0.248, len: 0.9, lv: 1 },
      { v: 'pan', n: 'Eb6', at: 0.326, len: 1.6, lv: 1 },
      { v: 'pan', n: 'Eb5', at: 0.326, len: 1.4, lv: 0.5 },
      { v: 'bell', n: 'Eb6', at: 0.326, len: 1.6, lv: 0.4 },
      { v: 'pluck', n: 'Eb5', at: 0.4, len: 0.6, lv: 0.6, to: 'Bb5' },
      { v: 'glint', n: 'Bb6', at: 0.45, len: 0.3, lv: 0.8 },
      { v: 'glint', n: 'Eb7', at: 0.55, len: 0.3, lv: 0.7 },
      { v: 'coin', n: 'Bb6', at: 0.6, len: 0.25, lv: 0.9 },
      { v: 'coin', n: 'Eb7', at: 0.67, len: 1.0, lv: 0.9 },
      { v: 'paper', n: 'up', at: 1.2, len: 0.3, lv: 0.5 },
    ],
  }
  assert.equal(recipe.notes.length, 15)
  assert.ok(Math.abs(lengthOf(recipe) - 2) < 1e-9)
  for (let i = 0; i < 3; i++) render(recipe)
  // The best of nine is the engine's own speed: another process taking the CPU
  // only ever adds time. Up to four rounds, so a burst of load elsewhere does
  // not fail the test; the cost of one Math.sin is printed to show how busy
  // the machine was (about 10-15 ns on an idle laptop).
  let times = []
  for (let round = 0; round < 4; round++) {
    times = []
    for (let i = 0; i < 9; i++) {
      const t = performance.now()
      render(recipe)
      times.push(performance.now() - t)
    }
    times.sort((a, b) => a - b)
    if (times[0] < 40) break
  }
  let s = 0
  const t = performance.now()
  for (let i = 0; i < 1e6; i++) s += Math.sin(i * 0.001)
  const sinNs = (performance.now() - t) + (s > 1e9 ? 1 : 0)
  console.log(`  render of the 2 s, 15-note recipe: best ${times[0].toFixed(1)} ms, median ${times[4].toFixed(1)} ms (Math.sin ${sinNs.toFixed(0)} ns here)`)
  assert.ok(times[0] < 40, `best of nine took ${times[0].toFixed(1)} ms (Math.sin ${sinNs.toFixed(0)} ns: is the machine busy?)`)
})

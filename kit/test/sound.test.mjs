// Tests for the Sound document (kit/sound.js) and WAV in and out (kit/wav.js).
// Run: node --test "<Sound Workbench>\kit\test\sound.test.mjs"

import { describe, test } from 'node:test'
import assert from 'node:assert/strict'

import {
  newId, newSound, fromRecipe, newLayer, validateSound, renderLayer, renderSound,
  soundToRecipe, checkRecipe, SOUND_LIMITS, clearRenderCache,
} from '../sound.js'
import { encodeWav, decodeWav, resample } from '../wav.js'
import { CANDIDATES } from '../candidates.js'
import { MOMENTS } from '../moments.js'
import { render } from '../render.js'
import { normalize, measure } from '../checks.js'
import { applyOp, OPS } from '../fx/index.js'
import { generate, GENERATORS } from '../gen.js'

const SR = 44100

// --- helpers ----------------------------------------------------------------------

/** Exact, sample-for-sample equality, with the first difference in the message. */
function sameSamples(a, b, what = 'samples') {
  assert.ok(a instanceof Float32Array, `${what}: not a Float32Array`)
  assert.equal(a.length, b.length, `${what}: length ${a.length} vs ${b.length}`)
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i] && !(Number.isNaN(a[i]) && Number.isNaN(b[i]))) {
      assert.fail(`${what}: sample ${i} differs: ${a[i]} vs ${b[i]}`)
    }
  }
}

function close(a, b, tol, what = 'samples') {
  assert.equal(a.length, b.length, `${what}: length ${a.length} vs ${b.length}`)
  let worst = 0
  let at = -1
  for (let i = 0; i < a.length; i++) {
    const d = Math.abs(a[i] - b[i])
    if (d > worst) { worst = d; at = i }
  }
  assert.ok(worst <= tol, `${what}: off by ${worst} at ${at} (allowed ${tol})`)
}

const peak = (x) => x.reduce((m, v) => Math.max(m, Math.abs(v)), 0)
const sine = (hz, seconds, sr = SR, amp = 0.5) => {
  const out = new Float32Array(Math.round(seconds * sr))
  for (let i = 0; i < out.length; i++) out[i] = amp * Math.sin((2 * Math.PI * hz * i) / sr)
  return out
}
const noise = (seconds, seed = 1, amp = 0.3) => {
  let s = seed >>> 0
  const out = new Float32Array(Math.round(seconds * SR))
  for (let i = 0; i < out.length; i++) {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0
    out[i] = amp * (s / 2 ** 31 - 1)
  }
  return out
}

/** Places and sums layers exactly as a mix should: Float32 sums at rounded offsets. */
function mixOf(parts) {
  const len = parts.reduce((m, [x, start]) => Math.max(m, Math.round(start * SR) + x.length), 0)
  const out = new Float32Array(len)
  for (const [x, start] of parts) {
    const off = Math.round(start * SR)
    for (let i = 0; i < x.length; i++) out[off + i] += x[i]
  }
  return out
}

const recipe = (id) => CANDIDATES.find((r) => r.id === id)
const notesLayer = (id, init = {}) => newLayer('notes', { notes: structuredClone(recipe(id).notes), ...init })
const soundWith = (layers, extra = {}) => ({ ...newSound({ name: 'Test', project: 'outposts' }), layers, ...extra })
const op = (type, params = {}, extra = {}) => ({ id: newId('o'), type, on: true, params, ...extra })
const tierOf = (r) => MOMENTS.find((m) => m.id === r.moment).tier

// --- ids and new documents ---------------------------------------------------------

describe('ids and new documents', () => {
  test('newId: prefix, underscore, 6 lower-case base36 characters, no repeats', () => {
    const seen = new Set()
    for (let i = 0; i < 2000; i++) {
      const id = newId('s')
      assert.match(id, /^s_[0-9a-z]{6}$/)
      seen.add(id)
    }
    assert.equal(seen.size, 2000)
    assert.match(newId('l'), /^l_[0-9a-z]{6}$/)
  })

  test('newSound: version 2, one empty notes layer, no effects, valid, renders silence', () => {
    const s = newSound({ name: 'Coin pickup', project: 'outposts', slot: 'reward', tier: 'big' })
    assert.equal(s.v, 2)
    assert.match(s.id, /^s_[0-9a-z]{6}$/)
    assert.equal(s.name, 'Coin pickup')
    assert.equal(s.project, 'outposts')
    assert.equal(s.slot, 'reward')
    assert.equal(s.tier, 'big')
    assert.equal(s.from, null)
    assert.deepEqual(s.fx, [])
    assert.equal(s.layers.length, 1)
    assert.equal(s.layers[0].kind, 'notes')
    assert.deepEqual(s.layers[0].notes, [])
    assert.deepEqual(validateSound(s), [])
    const r = renderSound(s)
    assert.ok(r.mix.length > 0)
    assert.equal(peak(r.mix), 0)
    assert.equal(r.duration, r.mix.length / SR)
    const plain = newSound({ project: 'my-game' })
    assert.equal(plain.name, 'New sound')
    assert.equal(plain.slot, null)
    assert.equal(plain.tier, null)
  })

  test('newLayer: every kind gets its defaults, a fresh id and valid fields', () => {
    const n = newLayer('notes')
    assert.deepEqual({ kind: n.kind, start: n.start, gainDb: n.gainDb, mute: n.mute, solo: n.solo, fx: n.fx, notes: n.notes },
      { kind: 'notes', start: 0, gainDb: 0, mute: false, solo: false, fx: [], notes: [] })
    assert.match(n.id, /^l_[0-9a-z]{6}$/)
    const a = newLayer('audio', { audio: { file: 'audio/9f2c0e1ab4.wav', name: 'door.mp3', duration: 1.82 } })
    assert.equal(a.name, 'door')
    assert.deepEqual(a.audio, { file: 'audio/9f2c0e1ab4.wav', name: 'door.mp3', duration: 1.82 })
    const type = Object.keys(GENERATORS)[0]
    const g = newLayer('gen', { gen: { type, seed: 7 } })
    assert.equal(g.gen.type, type)
    assert.equal(g.gen.seed, 7)
    assert.equal(typeof g.gen.params, 'object')
    assert.equal(g.name, GENERATORS[type].name)
    for (const l of [n, a, g]) assert.deepEqual(validateSound(soundWith([l])), [], l.kind)
    const custom = newLayer('notes', { id: 'l_mine', name: 'Steel pan', start: 0.5, gainDb: -3, notes: [{ v: 'pan', n: 'Bb4', at: 0, len: 0.2 }] })
    assert.equal(custom.id, 'l_mine')
    assert.equal(custom.start, 0.5)
    assert.equal(custom.gainDb, -3)
    assert.throws(() => newLayer('video'), /notes, audio or gen/)
    const synth = newLayer('gen', { gen: { type: 'synth', seed: 2 } })
    assert.equal(synth.name, 'Synth')
    assert.deepEqual(validateSound(soundWith([synth])), [], 'the full synth (Advanced) is a generator too')
    assert.ok(renderLayer(synth).length > 0)
  })

  test('newLayer copies what it is given, so the caller\'s objects are never shared', () => {
    const notes = [{ v: 'pan', n: 'Bb4', at: 0, len: 0.2, lv: 1 }]
    const l = newLayer('notes', { notes })
    l.notes[0].n = 'C5'
    assert.equal(notes[0].n, 'Bb4')
  })
})

// --- recipes ---------------------------------------------------------------------

describe('recipes', () => {
  test(`all ${CANDIDATES.length} candidates: fromRecipe -> renderSound equals normalize(render(recipe), tier), sample for sample`, () => {
    assert.equal(CANDIDATES.length, 69)
    clearRenderCache()
    for (const r of CANDIDATES) {
      const s = fromRecipe(r)
      assert.deepEqual(validateSound(s), [], r.id)
      assert.equal(s.from, r.id)
      assert.equal(s.slot, r.moment)
      assert.equal(s.tier, tierOf(r))
      assert.equal(s.name, r.label)
      assert.equal(s.layers.length, 1)
      const expected = normalize(render(r), tierOf(r))
      sameSamples(renderSound(s).mix, expected, `${r.id} (cached)`)
      sameSamples(renderSound(s, { cache: false }).mix, expected, `${r.id} (uncached)`)
      sameSamples(renderSound(s).mix, expected, `${r.id} (from the cache)`)
    }
  })

  test('fromRecipe: tier can be overridden or switched off; another project gets no slot', () => {
    const r = recipe('checkin-a')
    assert.equal(fromRecipe(r, { tier: 'small' }).tier, 'small')
    const raw = fromRecipe(r, { tier: null })
    assert.equal(raw.tier, null)
    sameSamples(renderSound(raw).mix, render(r), 'tier null is not leveled')
    const other = fromRecipe(r, { project: 'space-game' })
    assert.equal(other.project, 'space-game')
    assert.equal(other.slot, null)
    assert.throws(() => fromRecipe({ id: 'x' }), /notes array/)
  })

  test('the layer is named for its instruments', () => {
    assert.equal(fromRecipe(recipe('tap-a')).layers[0].name, 'Wood block')
    assert.equal(fromRecipe(recipe('tap-b')).layers[0].name, 'Wood block & Glint')
  })

  test('soundToRecipe gives the recipe back for one plain notes layer, else null', () => {
    const r = recipe('reward-a')
    const s = fromRecipe(r)
    const back = soundToRecipe(s)
    assert.deepEqual(back.notes, r.notes)
    assert.equal(back.moment, r.moment)
    assert.equal(back.label, r.label)
    const variants = [
      (x) => { x.layers.push(newLayer('notes')) },
      (x) => { x.layers[0].gainDb = -3 },
      (x) => { x.layers[0].start = 0.1 },
      (x) => { x.layers[0].mute = true },
      (x) => { x.layers[0].fx.push(op('lowpass')) },
      (x) => { x.fx.push(op('lowpass')) },
      (x) => { x.layers[0] = newLayer('audio', { audio: { file: 'audio/a.wav', name: 'a.wav', duration: 1 } }) },
    ]
    for (const change of variants) {
      const x = structuredClone(s)
      change(x)
      assert.equal(soundToRecipe(x), null, change.toString())
    }
    const off = structuredClone(s)
    off.fx.push(op('lowpass', {}, { on: false }))
    assert.notEqual(soundToRecipe(off), null, 'a step switched off changes nothing')
  })

  test('checkRecipe: the notes you hear, at their place in the mix; none when a step changes pitch or length', () => {
    const a = notesLayer('tap-a')
    const b = notesLayer('send-a', { start: 0.25 })
    const s = soundWith([a, b], { slot: 'send' })
    const c = checkRecipe(s)
    assert.equal(c.moment, 'send')
    assert.equal(c.notes.length, a.notes.length + b.notes.length)
    const shifted = c.notes.filter((n) => n.at >= 0.25 - 1e-9)
    assert.ok(shifted.length >= b.notes.length)
    assert.deepEqual(c.notes.map((n) => n.at), [...c.notes.map((n) => n.at)].sort((x, y) => x - y))
    s.layers[1].mute = true
    assert.equal(checkRecipe(s).notes.length, a.notes.length)
    s.layers[0].fx.push(op('lowpass'))
    assert.equal(checkRecipe(s).notes.length, a.notes.length, 'a filter keeps the notes')
    s.layers[0].fx.push(op('reverse'))
    assert.deepEqual(checkRecipe(s).notes, [], 'reversed notes cannot be judged as notes')
  })
})

// --- mixing ----------------------------------------------------------------------

describe('mixing', () => {
  const A = () => notesLayer('tap-a')
  const B = () => notesLayer('reward-a', { start: 0.25 })

  test('layers are placed at their start (in seconds) and summed', () => {
    const a = A()
    const b = B()
    const s = soundWith([a, b])
    const r = renderSound(s)
    const ra = render(recipe('tap-a'))
    const rb = render(recipe('reward-a'))
    sameSamples(r.mix, mixOf([[ra, 0], [rb, 0.25]]), 'mix')
    sameSamples(r.layers[a.id], ra, 'layer a, unplaced')
    sameSamples(r.layers[b.id], rb, 'layer b, unplaced')
    assert.equal(r.mix.length, Math.round(0.25 * SR) + rb.length)
    assert.equal(r.duration, r.mix.length / SR)
  })

  test('an offset that is not a whole sample rounds to the nearest sample', () => {
    const b = notesLayer('tap-a', { start: 0.123456 })
    const r = renderSound(soundWith([b]))
    assert.equal(r.mix.length, Math.round(0.123456 * SR) + render(recipe('tap-a')).length)
  })

  test('mute takes a layer out of the mix; the mix ends where the last layer you hear ends', () => {
    const a = A()
    const b = B()
    const ra = render(recipe('tap-a'))
    const rb = render(recipe('reward-a'))
    b.mute = true
    let r = renderSound(soundWith([a, b]))
    sameSamples(r.mix, ra, 'only a')
    assert.ok(r.layers[b.id] && r.layers[b.id].length === rb.length, 'a muted layer is still rendered for its lane')
    b.mute = false
    a.mute = true
    r = renderSound(soundWith([a, b]))
    sameSamples(r.mix, mixOf([[rb, 0.25]]), 'only b, still at 0.25 s')
  })

  test('solo wins over mute: with any layer soloed only the soloed ones play', () => {
    const a = A()
    const b = B()
    const c = notesLayer('tap-b', { start: 0.1 })
    const ra = render(recipe('tap-a'))
    const rb = render(recipe('reward-a'))
    const rc = render(recipe('tap-b'))
    a.solo = true
    a.mute = true
    sameSamples(renderSound(soundWith([a, b, c])).mix, ra, 'a soloed and muted still plays alone')
    c.solo = true
    sameSamples(renderSound(soundWith([a, b, c])).mix, mixOf([[ra, 0], [rc, 0.1]]), 'a and c soloed')
    a.solo = false
    c.solo = false
    a.mute = false
    b.mute = true
    sameSamples(renderSound(soundWith([a, b, c])).mix, mixOf([[ra, 0], [rc, 0.1]]), 'no solo: b muted')
  })

  test('with every layer muted the mix is silence as long as the layers', () => {
    const a = A()
    const b = B()
    a.mute = true
    b.mute = true
    const r = renderSound(soundWith([a, b]))
    assert.equal(r.mix.length, Math.round(0.25 * SR) + render(recipe('reward-a')).length)
    assert.equal(peak(r.mix), 0)
  })

  test('a sound with no layers renders as nothing, without an error', () => {
    const r = renderSound(soundWith([], { fx: [op('lowpass')] }))
    assert.equal(r.mix.length, 0)
    assert.equal(r.duration, 0)
    assert.deepEqual(r.layers, {})
  })

  test('layer gain: dB to amplitude, after the layer\'s effects', () => {
    const src = render(recipe('reward-a'))
    for (const db of [-60, -12, -6, 0, 3.5, 6, 24]) {
      const l = notesLayer('reward-a', { gainDb: db })
      const out = renderLayer(l)
      const g = 10 ** (db / 20)
      const expected = src.map((x) => x * g)
      sameSamples(out, expected, `${db} dB`)
    }
    const l = notesLayer('reward-a', { gainDb: -6, fx: [op('normalize')] })
    const out = renderLayer(l)
    const expected = applyOp(src, SR, l.fx[0]).map((x) => x * 10 ** (-6 / 20))
    sameSamples(out, expected, 'normalize, then -6 dB')
    const wrongOrder = applyOp(src.map((x) => x * 10 ** (-6 / 20)), SR, l.fx[0])
    assert.ok(Math.abs(peak(out) - peak(wrongOrder)) > 0.05, 'gain before the effect would have been undone by normalize')
  })

  test('two layers of the same notes at -6 dB each sum to about the one at 0 dB', () => {
    const a = notesLayer('tap-a', { gainDb: -6.0206 })
    const b = notesLayer('tap-a', { gainDb: -6.0206 })
    const r = renderSound(soundWith([a, b]))
    close(r.mix, render(recipe('tap-a')), 1e-6, 'halves sum to a whole')
  })

  test('effect order: the layer chain runs in order, then the mix, then the master chain', () => {
    const src = render(recipe('reward-a'))
    const chain = [op('reverse'), op('fadeOut'), op('lowpass', { hz: 2000 })]
    const l = notesLayer('reward-a', { fx: chain })
    let expected = src
    for (const o of chain) expected = applyOp(expected, SR, o)
    sameSamples(renderLayer(l), expected, 'layer chain in order')
    const swapped = notesLayer('reward-a', { fx: [chain[1], chain[0], chain[2]] })
    assert.notDeepEqual(Array.from(renderLayer(swapped)), Array.from(expected), 'order matters')

    const other = notesLayer('tap-a', { start: 0.1 })
    const master = [op('fadeIn'), op('reverse')]
    const s = soundWith([l, other], { fx: master })
    let m = mixOf([[expected, 0], [render(recipe('tap-a')), 0.1]])
    for (const o of master) m = applyOp(m, SR, o)
    sameSamples(renderSound(s).mix, m, 'master after the mix')
    sameSamples(renderSound(s, { cache: false }).mix, m, 'master after the mix (uncached)')
  })

  test('a step switched off is skipped; a step on a part only changes that part', () => {
    const src = render(recipe('reward-a'))
    const l = notesLayer('reward-a', { fx: [op('reverse', {}, { on: false })] })
    sameSamples(renderLayer(l), src, 'off')
    const part = notesLayer('reward-a', { fx: [op('lowpass', { hz: 500 }, { from: 0.2, to: 0.4 })] })
    const out = renderLayer(part)
    const a = Math.round(0.2 * SR) - 10
    for (let i = 0; i < a; i++) assert.equal(out[i], src[i], `before the part, sample ${i}`)
    sameSamples(out, applyOp(src, SR, part.fx[0]), 'part')
  })

  test('master effects then the tier: renderSound levels the mix with normalize', () => {
    const a = notesLayer('reward-a')
    const b = notesLayer('tap-b', { start: 0.3 })
    const fx = [op('lowpass', { hz: 3000 })]
    const loose = renderSound(soundWith([a, b], { fx, tier: null }))
    const leveled = renderSound(soundWith([a, b], { fx, tier: 'small' }))
    sameSamples(leveled.mix, normalize(loose.mix, 'small'), 'small tier')
    assert.ok(Math.abs(measure(leveled.mix).loud300Db - -24) < 1.01)
  })

  test('semitones shifts every notes layer (the check-in\'s streak lift)', () => {
    const l = notesLayer('checkin-a')
    sameSamples(renderLayer(l, { semitones: 4 }), render(recipe('checkin-a'), { semitones: 4 }))
    sameSamples(renderSound(soundWith([l]), { semitones: 4 }).mix, render(recipe('checkin-a'), { semitones: 4 }))
  })

  test('the streak lift plays audio and gen layers faster: higher and shorter, the way today\'s file climbs', () => {
    const FILE = 'audio/9f2c0e1ab4.wav'
    const data = sine(440, 1)
    const audio = () => data
    const aL = newLayer('audio', { audio: { file: FILE, name: 'tone.wav', duration: 1 } })
    const lifted = renderSound(soundWith([aL]), { audio, fileSemitones: 7 }).mix
    const r = 2 ** (7 / 12)
    assert.equal(lifted.length, Math.round(data.length / r), '1/1.498 as long')
    // Pitch from zero crossings over the steady middle.
    const zc = (x, a, b) => { let c = 0; for (let i = a + 1; i < b; i++) if ((x[i - 1] < 0) !== (x[i] < 0)) c++; return c / ((b - a) / SR) / 2 }
    const hz = zc(lifted, 2000, lifted.length - 2000)
    assert.ok(Math.abs(hz - 659.26) <= 1, `lifted tone at ${hz.toFixed(2)} Hz`)
    // fileSemitones follows semitones unless given; notes layers still take semitones only.
    sameSamples(renderSound(soundWith([aL]), { audio, semitones: 7 }).mix, lifted, 'fileSemitones defaults to semitones')
    const nL = notesLayer('checkin-a')
    sameSamples(renderSound(soundWith([nL]), { semitones: 4, fileSemitones: 0 }).mix, render(recipe('checkin-a'), { semitones: 4 }))
    // A gen layer moves too.
    const gL = newLayer('gen', { gen: { type: 'coin', seed: 3 } })
    const g0 = renderSound(soundWith([gL]), { semitones: 0 }).mix
    const g7 = renderSound(soundWith([gL]), { semitones: 7 }).mix
    assert.ok(g7.length < g0.length && g7.length === Math.round(g0.length / r), `gen ${g0.length} -> ${g7.length}`)
    // At 0 nothing changes, bit for bit, cached or not.
    sameSamples(renderSound(soundWith([aL]), { audio, semitones: 0 }).mix, data, 'audio at 0')
    sameSamples(renderSound(soundWith([gL]), { semitones: 0, fileSemitones: 0 }).mix, generate(gL.gen, SR), 'gen at 0')
    sameSamples(renderLayer(gL, { semitones: 0 }), generate(gL.gen, SR), 'renderLayer gen at 0')
    // The cache keys hold the lift: switching back and forth never serves the wrong one.
    for (const st of [7, 0, 7, -5, 0]) {
      sameSamples(renderSound(soundWith([aL, gL]), { audio, semitones: st }).mix, renderSound(soundWith([aL, gL]), { audio, semitones: st, cache: false }).mix, `cache at ${st}`)
    }
    // Missing audio holds the lifted length; a bad value is a plain error.
    assert.equal(renderSound(soundWith([aL]), { fileSemitones: 12 }).mix.length, Math.round(SR / 2))
    assert.throws(() => renderSound(soundWith([aL]), { fileSemitones: 'up' }), /fileSemitones must be a number/)
  })
})

// --- audio and generated layers ----------------------------------------------------

describe('audio and generated layers', () => {
  const FILE = 'audio/9f2c0e1ab4.wav'
  const audioLayer = (init = {}) => newLayer('audio', { audio: { file: FILE, name: 'door.mp3', duration: 1.5 }, ...init })

  test('an audio layer plays the preloaded samples, through its chain and gain', () => {
    const data = noise(1.5)
    const audio = (file) => (file === FILE ? data : undefined)
    const l = audioLayer({ gainDb: -3, fx: [op('fadeIn')] })
    const expected = applyOp(data, SR, l.fx[0]).map((x) => x * 10 ** (-3 / 20))
    sameSamples(renderLayer(l, { audio }), expected)
    const map = new Map([[FILE, data]])
    sameSamples(renderLayer(l, { audio: map }), expected, 'a Map works too')
  })

  test('a plain audio layer hands back a copy, never the caller\'s own array', () => {
    const data = noise(0.5)
    const out = renderLayer(audioLayer(), { audio: () => data })
    assert.notEqual(out, data)
    sameSamples(out, data)
    out[0] = 9
    assert.notEqual(data[0], 9)
  })

  test('missing audio is silence as long as the file says, with no error', () => {
    const l = audioLayer()
    const out = renderLayer(l, { audio: () => undefined })
    assert.equal(out.length, Math.round(1.5 * SR))
    assert.equal(peak(out), 0)
    assert.equal(renderLayer(l).length, Math.round(1.5 * SR), 'no audio function at all')
    const r = renderSound(soundWith([l, notesLayer('tap-a')]), {})
    assert.equal(r.duration, 1.5)
  })

  test('the mix uses new audio when the cache gets a new array for the same file', () => {
    const l = audioLayer()
    const s = soundWith([l])
    const first = noise(1.5, 1)
    const second = noise(1.5, 2)
    sameSamples(renderSound(s, { audio: () => first }).mix, first)
    sameSamples(renderSound(s, { audio: () => second }).mix, second)
  })

  test('at another sample rate the 44.1 kHz audio is resampled', () => {
    const data = sine(1000, 1.5)
    const out = renderLayer(audioLayer(), { audio: () => data, sampleRate: 48000 })
    assert.equal(out.length, Math.round(1.5 * 48000))
  })

  test('a generated layer is kit/gen.js generate(), then its chain and gain', () => {
    const type = Object.keys(GENERATORS)[0]
    const l = newLayer('gen', { gen: { type, seed: 3 }, gainDb: -2, fx: [op('reverse')] })
    const expected = applyOp(generate(l.gen, SR), SR, l.fx[0]).map((x) => x * 10 ** (-2 / 20))
    sameSamples(renderLayer(l), expected)
    const r = renderSound(soundWith([l, notesLayer('tap-a', { start: 0.05 })]))
    sameSamples(r.layers[l.id], expected)
  })

  test('the render cache never changes a result, even as steps change', () => {
    const type = Object.keys(GENERATORS)[0]
    const data = noise(1.2, 5)
    const audio = () => data
    const s = soundWith([
      notesLayer('checkin-a', { fx: [op('lowpass', { hz: 3000 }), op('fadeOut')] }),
      newLayer('gen', { gen: { type, seed: 11 }, start: 0.2, gainDb: -4 }),
      audioLayer({ start: 0.1, fx: [op('highpass', { hz: 400 })] }),
    ], { fx: [op('fadeIn'), op('lowpass', { hz: 5000 })], tier: 'big' })
    for (let k = 0; k < 6; k++) {
      s.layers[0].fx[0].params.hz = 1000 + k * 700
      s.fx[1].on = k % 2 === 0
      s.layers[1].mute = k === 3
      sameSamples(renderSound(s, { audio }).mix, renderSound(s, { audio, cache: false }).mix, `edit ${k}`)
    }
  })
})

// --- validation --------------------------------------------------------------------

describe('validateSound', () => {
  const good = () => soundWith([notesLayer('reward-a')])
  const problemsOf = (change) => {
    const s = good()
    change(s)
    return validateSound(s)
  }
  const plain = (list) => {
    for (const p of list) {
      assert.equal(typeof p, 'string')
      assert.match(p, /[.]$/, `a sentence ends with a full stop: ${p}`)
      assert.doesNotMatch(p, /undefined|NaN|\[object|null\b/, `no code leaks into the sentence: ${p}`)
    }
    return list
  }
  const expectOne = (change, pattern) => {
    const list = plain(problemsOf(change))
    assert.ok(list.some((p) => pattern.test(p)), `expected ${pattern} in ${JSON.stringify(list)}`)
  }

  test('a good sound has no problems', () => {
    assert.deepEqual(validateSound(good()), [])
  })

  test('not a sound at all', () => {
    plain(validateSound(null))
    assert.equal(validateSound(null).length, 1)
    plain(validateSound({}))
    assert.ok(validateSound({}).length >= 3)
  })

  test('document fields', () => {
    expectOne((s) => { s.v = 1 }, /format 2/)
    expectOne((s) => { s.id = 'Bad Id!' }, /id .* lower-case/)
    expectOne((s) => { s.name = '  ' }, /needs a name/)
    expectOne((s) => { s.project = undefined }, /which project/)
    expectOne((s) => { s.tier = 'huge' }, /not a loudness level/)
    expectOne((s) => { s.layers = 'x' }, /no list of layers/)
    expectOne((s) => { s.fx = null }, /no list of master effects/)
  })

  test('limits: layers, steps, notes, start, gain', () => {
    expectOne((s) => { s.layers = Array.from({ length: 17 }, () => newLayer('notes')) }, /17 layers; the most is 16/)
    assert.deepEqual(problemsOf((s) => { s.layers = Array.from({ length: 16 }, () => newLayer('notes')) }), [])
    expectOne((s) => { s.fx = Array.from({ length: 129 }, () => op('fadeIn')) }, /^This sound holds 128 edits, the most it can\. Open Effects to remove some\.$/)
    assert.deepEqual(problemsOf((s) => { s.fx = Array.from({ length: 128 }, () => op('fadeIn')) }), [])
    expectOne((s) => { s.layers[0].fx = Array.from({ length: 129 }, () => op('fadeIn')) }, /^Layer 1 .*holds 128 edits, the most it can\. Open Effects to remove some\.$/)
    expectOne((s) => {
      s.layers[0].notes = Array.from({ length: 257 }, (_, i) => ({ v: 'wood', n: 'Bb5', at: i * 0.01, len: 0.05, lv: 1 }))
    }, /257 notes; a layer holds at most 256/)
    expectOne((s) => { s.layers[0].start = 61 }, /starts at 61 s; a layer can start from 0 to 60 s/)
    expectOne((s) => { s.layers[0].start = -1 }, /can start from 0 to 60 s/)
    expectOne((s) => { s.layers[0].gainDb = 30 }, /volume of 30 dB; keep it from -60 to \+24 dB/)
    expectOne((s) => { s.layers[0].gainDb = -61 }, /volume of -61 dB/)
    assert.deepEqual(problemsOf((s) => { s.layers[0].gainDb = 24; s.layers[0].start = 30 }), [])
    assert.equal(SOUND_LIMITS.layers, 16)
    assert.equal(SOUND_LIMITS.steps, 128)
    assert.equal(SOUND_LIMITS.notes, 256)
  })

  test('100 part edits in a row (Fade in, then Cut, alternating) on a 2 s sound all apply', () => {
    // Each waveform-toolbar edit adds one master step; the store refuses an edit whose
    // draft fails validateSound. Here every one of the 100 must pass and render.
    const FILE = 'audio/9f2c0e1ab4.wav'
    const data = sine(330, 2)
    let s = soundWith([newLayer('audio', { audio: { file: FILE, name: 'tone.wav', duration: 2 } })])
    let len = 2
    for (let k = 0; k < 100; k++) {
      const draft = structuredClone(s)
      const a = 0.05 + (k % 10) * 0.1
      if (k % 2 === 0) draft.fx.push(op('fadeIn', {}, { from: a, to: a + 0.05 }))
      else { draft.fx.push(op('cut', {}, { from: a, to: a + 0.01 })); len -= 0.01 }
      assert.deepEqual(validateSound(draft), [], `edit ${k + 1}`)
      s = draft
    }
    assert.equal(s.fx.length, 100)
    const r = renderSound(s, { audio: () => data, cache: false })
    assert.ok(Math.abs(r.duration - len) < 0.001, `duration ${r.duration} vs ${len}`)
  })

  test('kinds, instruments, generators and effects the app knows', () => {
    expectOne((s) => { s.layers[0].kind = 'video' }, /unknown kind .*notes, audio or gen/)
    expectOne((s) => { s.layers[0].fx.push(op('wobble')) }, /step 1: “wobble” is not an effect the app knows/)
    expectOne((s) => { s.fx.push(op('wobble')) }, /master effects, step 1/)
    expectOne((s) => { const g = newLayer('gen'); g.gen.type = 'kazoo'; s.layers.push(g) }, /generator the app does not have/)
    assert.throws(() => newLayer('gen', { gen: { type: 'kazoo' } }), /no generator called “kazoo”/)
    expectOne((s) => { s.layers.push(newLayer('audio')) }, /no audio file yet/)
    expectOne((s) => { s.layers[0].notes[0].v = 'tuba' }, /instrument the app does not have/)
  })

  test('notes as kit/render.js reads them', () => {
    expectOne((s) => { s.layers[0].notes[0].n = 'H5' }, /“H5” is not a note name. Use one like Eb5/)
    expectOne((s) => { s.layers[0].notes[0].n = 'C#5' }, /not a note name/)
    expectOne((s) => { s.layers[0].notes[0].to = 'Q9' }, /glides to “Q9”/)
    expectOne((s) => { s.layers[0].notes.push({ v: 'paper', n: 'sideways', at: 0, len: 0.1 }) }, /paper plays “up”, “down” or “tap”/)
    expectOne((s) => { s.layers[0].notes.push({ v: 'wave', n: 'swell', at: 0, len: 0.5, to: 'Bb4' }) }, /no pitch, so it cannot glide/)
    expectOne((s) => { s.layers[0].notes[0].at = -0.1 }, /starts at -0.1; a note starts at 0 s or later/)
    expectOne((s) => { s.layers[0].notes[0].len = 0 }, /must last longer than 0 s/)
    expectOne((s) => { s.layers[0].notes[0].lv = 1.5 }, /level of 1.5; a level goes from 0 to 1/)
    expectOne((s) => { delete s.layers[0].notes[0].at }, /note 1 has no start time/)
    expectOne((s) => { delete s.layers[0].notes[0].len }, /note 1 has no length/)
    expectOne((s) => { delete s.layers[0].notes[0].v }, /note 1 has no instrument/)
    expectOne((s) => { delete s.layers[0].notes[0].n }, /note 1 has no note. Give it one like Eb5/)
    // Anything validateSound accepts, render accepts.
    for (const r of CANDIDATES) assert.deepEqual(validateSound(fromRecipe(r)), [], r.id)
  })

  test('parts of steps', () => {
    expectOne((s) => { s.fx.push(op('fadeIn', {}, { from: 0.5, to: 0.2 })) }, /which is empty: the end must come after the start/)
    expectOne((s) => { s.fx.push(op('fadeIn', {}, { from: -1 })) }, /starts its part at -1/)
    expectOne((s) => { const o = op('fadeIn'); s.fx.push(o, { ...o }) }, /same id as another step/)
    expectOne((s) => { s.layers.push({ ...newLayer('notes'), id: s.layers[0].id }) }, /same id as another layer/)
    expectOne((s) => { delete s.fx[s.fx.push(op('fadeIn')) - 1].id }, /master effects, step 1 has no id/)
    expectOne((s) => { s.layers[0].fx.push(op('fadeIn', {}, { id: 'o 1' })) }, /broken id \(“o 1”\)/)
    expectOne((s) => { s.layers[0].id = 'layer one' }, /Layer 1 .*broken id/)
    expectOne((s) => { s.slot = 'a/b' }, /slot must be a slot id/)
    assert.deepEqual(problemsOf((s) => { s.slot = 'sheetOpen' }), [], 'moment ids are camelCase')
    expectOne((s) => { s.layers.push(newLayer('audio', { audio: { file: 'C:/door.mp3', name: 'door.mp3', duration: 1 } })) }, /named like “audio\/9f2c0e1ab4.wav”/)
  })

  test('rendered length: at most 60 s, counting starts and steps that lengthen', () => {
    expectOne((s) => { s.layers[0].start = 59.5 }, /would last about 6\d(\.\d+)? s; a sound can be at most 60 s/)
    const long = (init = {}) => newLayer('audio', { audio: { file: 'audio/x.wav', name: 'x.wav', duration: 20 }, ...init })
    expectOne((s) => { s.layers = [long({ fx: [op('speed', { rate: 0.25 })] })] }, /Layer 1 .*would last about 80 s with its effects; a layer can be at most 60 s/)
    expectOne((s) => { s.layers = [long({ fx: [op('repeat', { times: 4, gap: 0 })] })] }, /would last about 80 s/)
    expectOne((s) => { s.layers = [long()]; s.fx = [op('speed', { rate: 0.25 })] }, /The sound would last about 80 s/)
    expectOne((s) => { s.layers = [long({ audio: { file: 'audio/x.wav', name: 'x.wav', duration: 700 } })] }, /at most 10 minutes/)
    // A long upload is fine once a step trims it under the limit.
    assert.deepEqual(problemsOf((s) => { s.layers = [long({ audio: { file: 'audio/x.wav', name: 'x.wav', duration: 300 }, fx: [op('trim', {}, { from: 10, to: 20 })] })] }), [])
    assert.deepEqual(problemsOf((s) => { s.layers = [long({ fx: [op('speed', { rate: 0.5 })] })] }), [])
  })

  test('renderSound refuses an invalid sound with the first problem as its message', () => {
    const s = good()
    s.layers[0].gainDb = 99
    assert.throws(() => renderSound(s), /volume of 99 dB/)
  })
})

// --- WAV ------------------------------------------------------------------------

/** A WAV file built by hand, so decodeWav is tested against more than encodeWav. */
function buildWav({ format = 1, channels = 1, rate = SR, bits = 16, frames, write, extensible = false, chunksBefore = [], dataSize }) {
  const bps = bits / 8
  const block = bps * channels
  const fmtLen = extensible ? 40 : 16
  const extra = chunksBefore.reduce((n, c) => n + 8 + c.body.length + (c.body.length & 1), 0)
  const dataBytes = frames * block
  const total = 12 + 8 + fmtLen + extra + 8 + dataBytes
  const buf = new ArrayBuffer(total)
  const v = new DataView(buf)
  const u8 = new Uint8Array(buf)
  const put = (at, s) => { for (let i = 0; i < 4; i++) u8[at + i] = s.charCodeAt(i) }
  put(0, 'RIFF'); v.setUint32(4, total - 8, true); put(8, 'WAVE')
  let p = 12
  for (const c of chunksBefore) {
    put(p, c.id); v.setUint32(p + 4, c.body.length, true); u8.set(c.body, p + 8)
    p += 8 + c.body.length + (c.body.length & 1)
  }
  put(p, 'fmt '); v.setUint32(p + 4, fmtLen, true)
  v.setUint16(p + 8, extensible ? 0xfffe : format, true)
  v.setUint16(p + 10, channels, true); v.setUint32(p + 12, rate, true)
  v.setUint32(p + 16, rate * block, true); v.setUint16(p + 20, block, true); v.setUint16(p + 22, bits, true)
  if (extensible) {
    v.setUint16(p + 24, 22, true); v.setUint16(p + 26, bits, true); v.setUint32(p + 28, channels === 2 ? 3 : 0, true)
    v.setUint16(p + 32, format, true) // sub-format GUID starts with the format code
    u8.set([0x00, 0x00, 0x00, 0x00, 0x10, 0x00, 0x80, 0x00, 0x00, 0xaa, 0x00, 0x38, 0x9b, 0x71], p + 34)
  }
  p += 8 + fmtLen
  put(p, 'data'); v.setUint32(p + 4, dataSize ?? dataBytes, true)
  p += 8
  for (let f = 0; f < frames; f++) for (let c = 0; c < channels; c++) write(v, p + f * block + c * bps, f, c)
  return u8
}

describe('wav', () => {
  const x = sine(440, 0.25, SR, 0.8)
  x[10] = 1
  x[11] = -1

  test('16-bit round trip within half a step of 1/32768', () => {
    const bytes = encodeWav(x, SR, { bits: 16 })
    assert.equal(bytes.length, 44 + x.length * 2)
    const d = decodeWav(bytes)
    assert.equal(d.sampleRate, SR)
    assert.equal(d.channels, 1)
    assert.equal(d.bits, 16)
    close(d.samples.subarray(12), x.subarray(12), 0.5 / 32768 + 1e-9, '16-bit')
    assert.ok(Math.abs(d.samples[10] - 1) <= 1 / 32768, 'full scale clips to the top step')
    assert.equal(d.samples[11], -1)
  })

  test('24-bit round trip within half a step of 1/8388608', () => {
    const d = decodeWav(encodeWav(x, SR, { bits: 24 }))
    assert.equal(d.bits, 24)
    close(d.samples.subarray(12), x.subarray(12), 0.5 / 8388608 + 1e-9, '24-bit')
  })

  test('32-bit float round trip is exact; 32-bit int and 8-bit within their steps', () => {
    const f = encodeWav(x, 48000, { bits: 32 })
    const d = decodeWav(f)
    assert.equal(d.float, true)
    assert.equal(d.sampleRate, 48000)
    sameSamples(d.samples, x, '32-bit float')
    const i32 = decodeWav(encodeWav(x, SR, { bits: 32, float: false }))
    assert.equal(i32.float, false)
    close(i32.samples.subarray(12), x.subarray(12), 1e-7, '32-bit int')
    const u8 = decodeWav(encodeWav(x, SR, { bits: 8 }))
    close(u8.samples.subarray(12), x.subarray(12), 0.5 / 128 + 1e-9, '8-bit')
  })

  test('encode clips past full scale, writes NaN as silence, and refuses odd settings', () => {
    const d = decodeWav(encodeWav(Float32Array.from([2, -2, NaN, 0.5]), SR))
    assert.deepEqual(Array.from(d.samples), [32767 / 32768, -1, 0, 0.5])
    assert.throws(() => encodeWav(x, SR, { bits: 12 }), /8, 16, 24 or 32/)
    assert.throws(() => encodeWav(x, 0), /sample rate/)
    assert.equal(decodeWav(encodeWav(new Float32Array(0))).samples.length, 0)
    const odd = encodeWav(Float32Array.from([0.1, 0.2, 0.3]), SR, { bits: 8 })
    assert.equal(odd.length % 2, 0, 'an odd-sized data chunk gets its pad byte')
    assert.equal(decodeWav(odd).samples.length, 3)
  })

  test('stereo decodes to the average of the two channels', () => {
    const L = sine(440, 0.1, SR, 0.6)
    const R = sine(660, 0.1, SR, 0.3)
    const bytes = buildWav({ channels: 2, frames: L.length,
      write: (v, at, f, c) => v.setInt16(at, Math.round((c ? R : L)[f] * 32767), true) })
    const d = decodeWav(bytes)
    assert.equal(d.channels, 2)
    close(d.samples, L.map((l, i) => (l + R[i]) / 2), 2 / 32768, 'stereo average')
  })

  test('any channel count, float32 and float64', () => {
    const chans = [0.5, -0.25, 0.125, 0.75]
    const f32 = buildWav({ format: 3, bits: 32, channels: 4, frames: 50, write: (v, at, f, c) => v.setFloat32(at, chans[c], true) })
    close(decodeWav(f32).samples, new Float32Array(50).fill(0.28125), 1e-7, '4 channels float32')
    const f64 = buildWav({ format: 3, bits: 64, channels: 1, frames: 10, write: (v, at, f) => v.setFloat64(at, f / 10, true) })
    close(decodeWav(f64).samples, Float32Array.from({ length: 10 }, (_, i) => i / 10), 1e-7, 'float64')
    const bad = buildWav({ format: 3, bits: 32, frames: 3, write: (v, at, f) => v.setFloat32(at, [NaN, Infinity, 0.5][f], true) })
    assert.deepEqual(Array.from(decodeWav(bad).samples), [0, 0, 0.5], 'NaN and Infinity in a float file become 0')
  })

  test('WAVE_FORMAT_EXTENSIBLE, 24-bit stereo', () => {
    const bytes = buildWav({ extensible: true, format: 1, bits: 24, channels: 2, frames: 20,
      write: (v, at, f, c) => {
        const n = c ? -4194304 : 2097152 // -0.5 and 0.25 of 24-bit full scale
        v.setUint8(at, n & 0xff); v.setUint8(at + 1, (n >> 8) & 0xff); v.setUint8(at + 2, (n >> 16) & 0xff)
      } })
    const d = decodeWav(bytes)
    assert.equal(d.bits, 24)
    close(d.samples, new Float32Array(20).fill(-0.125), 1e-7, 'extensible')
    const ext32f = buildWav({ extensible: true, format: 3, bits: 32, channels: 1, frames: 5, write: (v, at) => v.setFloat32(at, 0.3, true) })
    close(decodeWav(ext32f).samples, new Float32Array(5).fill(0.3), 1e-7, 'extensible float')
  })

  test('odd-sized chunks before the data are skipped with their pad byte', () => {
    const bytes = buildWav({ frames: 8, chunksBefore: [{ id: 'LIST', body: new Uint8Array([1, 2, 3, 4, 5]) }, { id: 'junk', body: new Uint8Array(3) }],
      write: (v, at, f) => v.setInt16(at, f * 1000, true) })
    close(decodeWav(bytes).samples, Float32Array.from({ length: 8 }, (_, f) => (f * 1000) / 32768), 1e-9, 'after padded chunks')
  })

  test('8-bit unsigned and 32-bit int PCM by hand', () => {
    const u8 = buildWav({ bits: 8, frames: 3, write: (v, at, f) => v.setUint8(at, [0, 128, 255][f]) })
    close(decodeWav(u8).samples, Float32Array.from([-1, 0, 127 / 128]), 1e-9, '8-bit')
    const i32 = buildWav({ bits: 32, frames: 2, write: (v, at, f) => v.setInt32(at, [-2147483648, 1073741824][f], true) })
    close(decodeWav(i32).samples, Float32Array.from([-1, 0.5]), 1e-9, '32-bit int')
  })

  test('a data chunk whose size was never filled in is read to the end of the file', () => {
    for (const size of [0, 0xffffffff]) {
      const bytes = buildWav({ frames: 100, dataSize: size, write: (v, at, f) => v.setInt16(at, 100, true) })
      assert.equal(decodeWav(bytes).samples.length, 100, `size ${size}`)
    }
    const cut = buildWav({ frames: 100, write: (v, at) => v.setInt16(at, 100, true) }).slice(0, 44 + 51)
    assert.equal(decodeWav(cut).samples.length, 25, 'a cut-off file gives the whole frames it has')
  })

  test('plain-English refusals', () => {
    assert.throws(() => decodeWav(new Uint8Array(4)), /too short/)
    assert.throws(() => decodeWav(new TextEncoder().encode('ID3\u0004 this is an mp3 file....')), /not a WAV file/)
    const adpcm = buildWav({ format: 2, bits: 16, frames: 4, write: () => {} })
    assert.throws(() => decodeWav(adpcm), /compressed \(Microsoft ADPCM\)/)
    const noData = encodeWav(x).slice(0, 36)
    assert.throws(() => decodeWav(noData), /no sound data/)
    assert.throws(() => decodeWav('nope'), /bytes/)
    const ab = encodeWav(x).buffer
    assert.equal(decodeWav(ab).samples.length, x.length, 'an ArrayBuffer works too')
  })
})

// --- resample ---------------------------------------------------------------------

/** Frequency from upward zero crossings with linear interpolation, over the middle of the signal. */
function frequencyOf(samples, sr) {
  const a = Math.floor(samples.length * 0.2)
  const b = Math.floor(samples.length * 0.8)
  const ups = []
  for (let i = a; i < b; i++) {
    if (samples[i - 1] < 0 && samples[i] >= 0) ups.push(i - 1 + samples[i - 1] / (samples[i - 1] - samples[i]))
  }
  return ((ups.length - 1) * sr) / (ups[ups.length - 1] - ups[0])
}

const rms = (x, a = 0, b = x.length) => {
  let s = 0
  for (let i = a; i < b; i++) s += x[i] * x[i]
  return Math.sqrt(s / Math.max(1, b - a))
}

describe('resample', () => {
  test('48 kHz -> 44.1 kHz keeps a 1 kHz sine at 1 kHz, its level, and its length', () => {
    const src = sine(1000, 1, 48000, 0.5)
    const out = resample(src, 48000, 44100)
    assert.equal(out.length, 44100)
    const f = frequencyOf(out, 44100)
    assert.ok(Math.abs(f - 1000) < 0.05, `frequency ${f}`)
    const mid = [Math.floor(out.length * 0.1), Math.floor(out.length * 0.9)]
    assert.ok(Math.abs(rms(out, ...mid) - 0.5 / Math.SQRT2) < 0.002, `level ${rms(out, ...mid)}`)
    // Sample for sample against the exact sine at the new rate, away from the ends.
    const exact = sine(1000, 1, 44100, 0.5)
    let worst = 0
    for (let i = mid[0]; i < mid[1]; i++) worst = Math.max(worst, Math.abs(out[i] - exact[i]))
    assert.ok(worst < 1e-3, `largest error ${worst}`)
  })

  test('44.1 -> 48, 22.05 -> 44.1 and 8 -> 44.1 kHz keep pitch and length', () => {
    for (const [from, to] of [[44100, 48000], [22050, 44100], [8000, 44100], [96000, 44100], [44100, 44056]]) {
      const out = resample(sine(440, 0.5, from), from, to)
      assert.equal(out.length, Math.round(0.5 * from * to / from), `${from} -> ${to} length`)
      const f = frequencyOf(out, to)
      assert.ok(Math.abs(f - 440) < 0.05, `${from} -> ${to}: ${f} Hz`)
    }
  })

  test('going down, tones above the new Nyquist are filtered out, not folded back', () => {
    const out = resample(sine(14000, 0.5, 48000, 0.5), 48000, 22050)
    const mid = [Math.floor(out.length * 0.1), Math.floor(out.length * 0.9)]
    const db = 20 * Math.log10(rms(out, ...mid) / (0.5 / Math.SQRT2))
    assert.ok(db < -60, `alias at ${db.toFixed(1)} dB`)
  })

  test('same rate is a copy; empty is empty; bad rates are refused', () => {
    const src = sine(440, 0.01)
    const same = resample(src, SR, SR)
    assert.notEqual(same, src)
    sameSamples(same, src)
    assert.equal(resample(new Float32Array(0), 48000, 44100).length, 0)
    assert.throws(() => resample(src, 0, SR), /sample rate/)
    assert.throws(() => resample(src, SR, NaN), /sample rate/)
  })

  test('10 s at 48 kHz resamples in well under a second', () => {
    const src = noise(10 * 48000 / SR)
    const t0 = performance.now()
    resample(src, 48000, 44100)
    const ms = performance.now() - t0
    assert.ok(ms < 1000, `${ms.toFixed(0)} ms`)
  })
})

// --- speed ------------------------------------------------------------------------

describe('performance', () => {
  test('a 3 s sound with 4 layers and 5 effects renders in under 150 ms', () => {
    const type = Object.keys(GENERATORS)[0]
    const data = noise(3, 9)
    const audio = () => data
    const s = soundWith([
      notesLayer('checkin-a', { fx: [op('lowpass', { hz: 4000 })] }),
      newLayer('gen', { gen: { type, seed: 4 }, start: 0.5, fx: [op('fadeOut')] }),
      newLayer('audio', { audio: { file: 'audio/n.wav', name: 'n.wav', duration: 3 }, gainDb: -12, fx: [op('eq3', { low: 3, high: -3 })] }),
      notesLayer('reward-b', { start: 1.2 }),
    ], { fx: [op('fadeIn', {}, { from: 0, to: 0.2 }), op('gain', {})], tier: 'big' })
    assert.equal(s.layers.length + 0, 4)
    assert.equal(s.layers.reduce((n, l) => n + l.fx.length, 0) + s.fx.length, 5)
    renderSound(s, { audio, cache: false }) // warm up
    const times = []
    for (let i = 0; i < 5; i++) {
      const t0 = performance.now()
      const r = renderSound(s, { audio, cache: false })
      times.push(performance.now() - t0)
      assert.ok(Math.abs(r.duration - 3) < 0.01, `duration ${r.duration}`)
    }
    times.sort((a, b) => a - b)
    assert.ok(times[2] < 150, `median ${times[2].toFixed(1)} ms (all: ${times.map((t) => t.toFixed(1)).join(', ')})`)
    // With the cache, moving one master slider re-renders only the master chain.
    renderSound(s, { audio })
    s.fx[1].params.db = -2
    const t0 = performance.now()
    renderSound(s, { audio })
    assert.ok(performance.now() - t0 < 150)
  })
})

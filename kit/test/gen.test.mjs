// Generator tests: kit/gen.js (create sounds from scratch).
//   node --test kit/test/gen.test.mjs
import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  GENERATORS, PARAMS, PARAM_GROUPS, SYNTH, PEAK_DB, MIN_SECONDS,
  randomize, mutate, generate, snapToKey, toSynth, defaults, clampParams, schemaFor,
  formatParam, describe, noteLabel,
} from '../gen.js'
import { KEY } from '../language.js'
import { measure } from '../checks.js'

const SR = 44100
const TYPES = Object.keys(GENERATORS)
const CEILING = 10 ** (-1 / 20) // -1 dBFS

// --- helpers -------------------------------------------------------------------

function stats(x) {
  let peak = 0
  let sum = 0
  let sq = 0
  let finite = true
  for (let i = 0; i < x.length; i++) {
    const v = x[i]
    if (!Number.isFinite(v)) finite = false
    const a = Math.abs(v)
    if (a > peak) peak = a
    sum += v
    sq += v * v
  }
  return { peak, mean: sum / x.length, rms: Math.sqrt(sq / x.length), finite, seconds: x.length / SR }
}

/** The house rules every generated sound keeps. */
function assertUsable(x, label) {
  assert.ok(x instanceof Float32Array, `${label}: not a Float32Array`)
  const s = stats(x)
  assert.ok(s.finite, `${label}: NaN or Infinity in the output`)
  assert.ok(s.peak <= CEILING, `${label}: peak ${(20 * Math.log10(s.peak)).toFixed(2)} dBFS is above -1 dBFS`)
  assert.ok(s.rms > 0.01, `${label}: silent (RMS ${(20 * Math.log10(s.rms || 1e-12)).toFixed(1)} dBFS)`)
  assert.ok(s.seconds >= 0.05 - 1e-9 && s.seconds <= 3 + 1e-9, `${label}: length ${s.seconds.toFixed(3)} s is outside 0.05-3 s`)
  assert.ok(Math.abs(s.mean) <= 0.01, `${label}: DC offset ${s.mean.toFixed(4)}`)
  assert.ok(Math.abs(x[x.length - 1]) < 1e-3, `${label}: does not fade out (last sample ${x[x.length - 1]})`)
  return s
}

const rmsTrack = (x, win) => {
  const n = Math.floor(x.length / win)
  const r = new Float64Array(n)
  for (let k = 0; k < n; k++) {
    let s = 0
    for (let j = 0; j < win; j++) s += x[k * win + j] ** 2
    r[k] = Math.sqrt(s / win)
  }
  return r
}

/** Where the sound is within 20 dB of its loudest 5 ms. */
function activeSpan(x) {
  const win = Math.round(0.005 * SR)
  const r = rmsTrack(x, win)
  const top = Math.max(...r)
  let a = -1
  let b = -1
  for (let k = 0; k < r.length; k++) if (r[k] > top * 0.1) { if (a < 0) a = k; b = k }
  return { from: a * win, to: (b + 1) * win }
}

/** Zero crossings per second / 2: the fundamental of a clean tone. */
function zcrHz(x, from, to) {
  let c = 0
  for (let i = from + 1; i < to; i++) if ((x[i - 1] < 0) !== (x[i] < 0)) c++
  return c / ((to - from) / SR) / 2
}

/** The best normalised autocorrelation over lags lo..hi seconds (1 = a perfect repeat). */
function periodicity(x, from, size, lo = 0.0025, hi = 0.02) {
  let best = 0
  for (let lag = Math.round(lo * SR); lag <= Math.round(hi * SR); lag++) {
    let s = 0
    let e1 = 0
    let e2 = 0
    for (let i = 0; i < size; i++) {
      const u = x[from + i]
      const v = x[from + i + lag]
      s += u * v
      e1 += u * u
      e2 += v * v
    }
    best = Math.max(best, s / Math.sqrt(e1 * e2 + 1e-12))
  }
  return best
}

/** Seconds until the sound has fallen below -40 dB of its peak for good. */
function audibleSeconds(x) {
  const { peak } = stats(x)
  let last = 0
  for (let i = 0; i < x.length; i++) if (Math.abs(x[i]) > peak * 0.01) last = i
  return (last + 1) / SR
}

/** Params drawn uniformly inside a schema (not curated like randomize). */
function uniformParams(schema, seed) {
  let s = seed * 2654435761
  const next = () => {
    s = (Math.imul(s ^ (s >>> 15), 2246822507) + 0x6d2b79f5) | 0
    return ((s ^ (s >>> 13)) >>> 0) / 4294967296
  }
  const p = {}
  for (const [k, spec] of Object.entries(schema)) {
    if (spec.kind === 'choice') p[k] = spec.options[Math.floor(next() * spec.options.length)][0]
    else if (spec.kind === 'bool') p[k] = next() < 0.5
    else p[k] = spec.min + (spec.max - spec.min) * next()
  }
  return p
}

const inKey = (m, pcs) => pcs.includes(((m % 12) + 12) % 12)
const OUTPOSTS_PCS = [3, 5, 7, 10, 0] // Eb F G Bb C

// --- schemas ---------------------------------------------------------------------

function assertSchema(schema, where) {
  for (const [k, s] of Object.entries(schema)) {
    const at = `${where}.${k}`
    assert.equal(typeof s.name, 'string', `${at}: no name`)
    assert.ok(s.name.length > 0 && s.name.length <= 20, `${at}: name "${s.name}" too long for a slider`)
    assert.equal(typeof s.what, 'string', `${at}: no plain "what" sentence`)
    if (s.kind === 'choice') {
      assert.ok(Array.isArray(s.options) && s.options.length >= 2, `${at}: a choice needs options`)
      for (const o of s.options) assert.ok(Array.isArray(o) && o.length === 2 && typeof o[1] === 'string', `${at}: option ${o}`)
      assert.ok(s.options.some(([v]) => v === s.default), `${at}: default not among the options`)
    } else {
      for (const f of ['min', 'max', 'step', 'default']) assert.ok(Number.isFinite(s[f]), `${at}: ${f} is not a number`)
      assert.ok(s.min < s.max, `${at}: min >= max`)
      assert.ok(s.step > 0, `${at}: step <= 0`)
      assert.ok(s.default >= s.min && s.default <= s.max, `${at}: default outside the range`)
    }
  }
}

test('GENERATORS: the twelve categories, each with a name, a plain "what" and 4-7 friendly sliders', () => {
  assert.deepEqual(TYPES, ['coin', 'jump', 'laser', 'explosion', 'powerup', 'hit', 'blip', 'click', 'whoosh', 'magic', 'alarm', 'bubble'])
  for (const t of TYPES) {
    const g = GENERATORS[t]
    assert.equal(typeof g.name, 'string')
    assert.ok(g.what.endsWith('.') && g.what.length < 90, `${t}: "what" should be one short sentence`)
    const n = Object.keys(g.params).length
    assert.ok(n >= 4 && n <= 7, `${t}: ${n} sliders`)
    assert.ok(!('wave' in g.params), `${t}: a category slider may not be called "wave" (it marks full synth params)`)
    assertSchema(g.params, t)
  }
  assert.ok(Object.isFrozen(GENERATORS) && Object.isFrozen(GENERATORS.coin.params.pitch))
})

test('PARAMS: the full synth schema, every knob in a known group', () => {
  assertSchema(PARAMS, 'PARAMS')
  const want = ['wave', 'duty', 'dutySweep', 'attack', 'sustain', 'punch', 'decay', 'pitch', 'slide', 'deltaSlide',
    'pitchLimit', 'vibDepth', 'vibSpeed', 'arpAmount', 'arpTime', 'repeat', 'repeatGap', 'repeatNotes',
    'phaserOffset', 'phaserSweep', 'lpf', 'lpfSweep', 'lpfResonance', 'hpf', 'hpfSweep']
  assert.deepEqual(Object.keys(PARAMS).sort(), [...want].sort())
  for (const [k, s] of Object.entries(PARAMS)) assert.ok(PARAM_GROUPS.includes(s.group), `${k}: group ${s.group}`)
  assert.deepEqual(PARAMS.wave.options.map(([v]) => v), ['square', 'saw', 'sine', 'triangle', 'noise'])
})

test('defaults, clampParams and schemaFor', () => {
  for (const t of [...TYPES, SYNTH]) {
    const d = defaults(t)
    assert.deepEqual(clampParams(t, d), d, `${t}: defaults should clamp to themselves`)
  }
  const c = clampParams('coin', { pitch: 999, length: 'x', jump: null, tone: 'banana', punch: -3, extra: 1 })
  assert.deepEqual(c, { ...defaults('coin'), pitch: 98, punch: 0 })
  assert.equal(schemaFor('coin'), GENERATORS.coin.params)
  assert.equal(schemaFor('coin', { wave: 'sine' }), PARAMS, 'full params are read as the full synth')
  assert.equal(schemaFor(SYNTH), PARAMS)
  assert.throws(() => schemaFor('kazoo'), /Unknown sound type "kazoo"/)
})

// --- the house rules on every sound -------------------------------------------------

test('every category x seeds 1-50: randomize gives a usable sound (finite, audible, <= -1 dBFS, 0.05-3 s, no DC, fades out)', () => {
  for (const t of TYPES) {
    for (let seed = 1; seed <= 50; seed++) {
      const params = randomize(t, seed)
      assert.deepEqual(clampParams(t, params), params, `${t} seed ${seed}: randomize left its own limits`)
      assertUsable(generate({ type: t, params, seed }), `${t} seed ${seed}`)
    }
  }
})

test('every category x seeds 1-50 passes the app\'s own "Ends cleanly" check (last 10 ms at or under -50 dB)', () => {
  assert.equal(TYPES.length, 12)
  const bad = []
  for (const t of TYPES) {
    for (let seed = 1; seed <= 50; seed++) {
      const x = generate({ type: t, params: randomize(t, seed), seed })
      const { tailDb } = measure(x)
      if (!(tailDb <= -50)) bad.push(`${t} seed ${seed}: ${tailDb.toFixed(1)} dB`)
    }
    // The slider limits and the full synth too.
    for (const end of ['min', 'max']) {
      const schema = GENERATORS[t].params
      const params = Object.fromEntries(Object.entries(schema).map(([k, s]) => [k, s.kind ? s.options[end === 'min' ? 0 : s.options.length - 1][0] : s[end]]))
      const { tailDb } = measure(generate({ type: t, params, seed: 3 }))
      if (!(tailDb <= -50)) bad.push(`${t} all-${end}: ${tailDb.toFixed(1)} dB`)
    }
  }
  for (let seed = 1; seed <= 50; seed++) {
    const { tailDb } = measure(generate({ type: SYNTH, params: randomize(SYNTH, seed), seed }))
    if (!(tailDb <= -50)) bad.push(`synth seed ${seed}: ${tailDb.toFixed(1)} dB`)
  }
  assert.deepEqual(bad, [])
  // At other sample rates as well.
  for (const t of TYPES) {
    for (const sr of [22050, 48000]) {
      const { tailDb } = measure(generate({ type: t, params: randomize(t, 9), seed: 9 }, sr), sr)
      assert.ok(tailDb <= -50, `${t} at ${sr} Hz: ${tailDb.toFixed(1)} dB`)
    }
  }
})

test('every category: any slider values inside the limits still give a usable sound (uniform draws, all-min, all-max)', () => {
  for (const t of TYPES) {
    const schema = GENERATORS[t].params
    for (let i = 1; i <= 25; i++) {
      const params = uniformParams(schema, i * 7919 + t.length)
      assertUsable(generate({ type: t, params, seed: i }), `${t} uniform #${i} ${JSON.stringify(params)}`)
    }
    for (const end of ['min', 'max']) {
      const params = Object.fromEntries(Object.entries(schema).map(([k, s]) => [k, s.kind ? s.options[end === 'min' ? 0 : s.options.length - 1][0] : s[end]]))
      assertUsable(generate({ type: t, params, seed: 3 }), `${t} all-${end}`)
    }
  }
})

test('SYNTH: randomize(SYNTH) gives usable sounds for seeds 1-50, and the peak is exactly PEAK_DB', () => {
  for (let seed = 1; seed <= 50; seed++) {
    const params = randomize(SYNTH, seed)
    assert.deepEqual(clampParams(SYNTH, params), params)
    const x = generate({ type: SYNTH, params, seed })
    const s = stats(x)
    assert.ok(s.finite && s.peak <= CEILING && s.rms > 0.005 && Math.abs(s.mean) <= 0.01, `synth seed ${seed}`)
    assert.ok(Math.abs(20 * Math.log10(s.peak) - PEAK_DB) < 0.01)
  }
})

test('SYNTH: extreme knobs never give NaN, and a sound that filters to nothing comes back as silence, not noise', () => {
  const wild = { ...defaults(SYNTH), slide: 1, deltaSlide: 1, vibDepth: 1, vibSpeed: 1, lpfResonance: 1, lpf: 0.05, lpfSweep: -1,
    hpf: 1, hpfSweep: 1, phaserOffset: -1, phaserSweep: 1, repeat: 0.001, repeatGap: 0.9, arpAmount: 24, arpTime: 0.005 }
  for (const wave of PARAMS.wave.options.map(([v]) => v)) {
    const x = generate({ type: SYNTH, params: { ...wild, wave }, seed: 5 })
    assert.ok(stats(x).finite && stats(x).peak <= CEILING, wave)
  }
  const nothing = generate({ type: SYNTH, params: { ...defaults(SYNTH), attack: 0, sustain: 0, decay: 0 }, seed: 1 })
  assert.ok(nothing.length >= Math.round(MIN_SECONDS * SR) && stats(nothing).finite)
})

// --- determinism ---------------------------------------------------------------------

test('generate is deterministic: same gen, same samples; another seed changes the noise', () => {
  for (const t of TYPES) {
    const gen = { type: t, params: randomize(t, 11), seed: 11 }
    assert.deepEqual(generate(gen), generate(structuredClone(gen)), t)
  }
  const a = generate({ type: 'explosion', params: defaults('explosion'), seed: 1 })
  const b = generate({ type: 'explosion', params: defaults('explosion'), seed: 2 })
  assert.equal(a.length, b.length)
  assert.notDeepEqual(a, b)
  // Tonal sounds without noise do not depend on the seed.
  assert.deepEqual(generate({ type: 'coin', params: defaults('coin'), seed: 1 }), generate({ type: 'coin', params: defaults('coin'), seed: 99 }))
})

test('randomize: same seed, same params; seeds give variety; never Math.random', () => {
  const saved = Math.random
  Math.random = () => { throw new Error('Math.random used') }
  try {
    for (const t of [...TYPES, SYNTH]) {
      assert.deepEqual(randomize(t, 7), randomize(t, 7), t)
      const seen = new Set()
      for (let s = 1; s <= 20; s++) seen.add(JSON.stringify(randomize(t, s)))
      assert.ok(seen.size >= 18, `${t}: only ${seen.size} different sounds in 20 seeds`)
      generate({ type: t, params: randomize(t, 3), seed: 3 })
      mutate(randomize(t, 3), 4, 0.15, t)
    }
  } finally {
    Math.random = saved
  }
})

test('toSynth: the Advanced view of a category sound plays exactly the same samples', () => {
  for (const t of TYPES) {
    for (const seed of [1, 2, 3]) {
      const gen = { type: t, params: randomize(t, seed), seed }
      const full = toSynth(gen)
      assert.equal(full.type, SYNTH)
      assert.equal(full.seed, seed)
      assert.deepEqual(clampParams(SYNTH, full.params), full.params, `${t}: toSynth params outside PARAMS`)
      const want = generate(gen)
      assert.deepEqual(generate(full), want, `${t} seed ${seed}: SYNTH differs`)
      // A category type holding full params (the Advanced panel keeps the tile) plays the same too.
      assert.deepEqual(generate({ type: t, params: full.params, seed }), want, `${t} seed ${seed}: kept type differs`)
    }
  }
})

// --- mutate --------------------------------------------------------------------------

test('mutate(amount 0.15): changes something, every number stays within 15% of its range, choices rarely flip', () => {
  let flips = 0
  let choices = 0
  for (const t of [...TYPES, SYNTH]) {
    const schema = t === SYNTH ? PARAMS : GENERATORS[t].params
    for (let seed = 1; seed <= 30; seed++) {
      const base = randomize(t, seed)
      const m = mutate(base, seed + 100, 0.15)
      assert.deepEqual(Object.keys(m).sort(), Object.keys(base).sort(), `${t}: keys changed`)
      assert.notDeepEqual(m, base, `${t} seed ${seed}: nothing changed`)
      assert.deepEqual(clampParams(t, m), m, `${t}: mutate left the limits`)
      for (const [k, s] of Object.entries(schema)) {
        if (s.kind === 'choice') {
          choices++
          if (m[k] !== base[k]) flips++
          continue
        }
        const span = s.unit === 'note' ? Math.min(24, s.max - s.min) : s.max - s.min
        assert.ok(Math.abs(m[k] - base[k]) <= 0.15 * span + s.step + 1e-9, `${t}.${k}: moved ${base[k]} -> ${m[k]}`)
      }
      const x = generate({ type: t, params: m, seed })
      if (t === SYNTH) assert.ok(stats(x).finite && stats(x).peak <= CEILING, `${t} mutated seed ${seed}`)
      else assertUsable(x, `${t} mutated seed ${seed}`)
    }
  }
  assert.ok(flips / choices < 0.1, `choices flipped too often: ${flips}/${choices}`)
})

test('mutate: deterministic, amount 0 changes nothing, the type is found from the params, bigger amounts move further', () => {
  const base = randomize('laser', 5)
  assert.deepEqual(mutate(base, 9), mutate(base, 9))
  assert.notDeepEqual(mutate(base, 9), mutate(base, 10))
  assert.deepEqual(mutate(base, 9, 0), base)
  assert.deepEqual(mutate(base, 9, 0.15), mutate(base, 9, 0.15, 'laser'))
  // hit's sliders are a subset of laser's: each is still read with its own schema.
  const hit = randomize('hit', 2)
  assert.deepEqual(clampParams('hit', mutate(hit, 3)), mutate(hit, 3))
  const dist = (a, amt) => {
    let d = 0
    for (let s = 1; s <= 40; s++) {
      const m = mutate(a, s, amt)
      d += Math.abs(m.pitch - a.pitch) + Math.abs(m.length - a.length) * 10
    }
    return d
  }
  assert.ok(dist(base, 0.5) > dist(base, 0.05) * 3)
  assert.deepEqual(mutate({ nonsense: 1 }, 1), { nonsense: 1 }, 'unknown params come back as they are')
})

// --- key -----------------------------------------------------------------------------

test('snapToKey: the pitch lands on the nearest note of the key, inside the slider', () => {
  const pcs = KEY.pitchClasses
  for (const t of TYPES) {
    const spec = GENERATORS[t].params.pitch
    if (!spec) continue
    for (let m = spec.min; m <= spec.max; m += 0.25) {
      const out = snapToKey({ ...defaults(t), pitch: m }, pcs)
      assert.ok(inKey(out.pitch, OUTPOSTS_PCS), `${t} ${m} -> ${out.pitch} not in key`)
      assert.ok(out.pitch >= spec.min && out.pitch <= spec.max, `${t} ${m} -> ${out.pitch} outside the slider`)
      for (let n = Math.ceil(spec.min); n <= spec.max; n++) {
        if (inKey(n, OUTPOSTS_PCS)) assert.ok(Math.abs(out.pitch - m) <= Math.abs(n - m) + 1e-9, `${t} ${m}: ${n} is nearer than ${out.pitch}`)
      }
    }
  }
  assert.equal(snapToKey({ ...defaults('coin'), pitch: 85 }, pcs).pitch, 84, 'Db6 -> C6')
  assert.equal(snapToKey({ ...defaults('coin'), pitch: 86 }, pcs).pitch, 87, 'D6 -> Eb6')
  assert.equal(snapToKey({ ...defaults('coin'), pitch: 87 }, pcs).pitch, 87, 'Eb6 stays')
  assert.equal(snapToKey({ ...defaults(SYNTH), pitch: 61.4 }, pcs).pitch, 60, 'full synth: Db4 + 40c -> C4')
})

test('snapToKey: second notes land in the key too; other params and keys are untouched', () => {
  const pcs = ['Eb', 'F', 'G', 'Bb', 'C']
  for (let s = 1; s <= 30; s++) {
    const coin = snapToKey(randomize('coin', s), pcs)
    if (coin.jump) assert.ok(inKey(coin.pitch + coin.jump, OUTPOSTS_PCS) && coin.jump > 0, `coin ${JSON.stringify(coin)}`)
    const alarm = snapToKey(randomize('alarm', s), pcs)
    if (alarm.interval) assert.ok(inKey(alarm.pitch + alarm.interval, OUTPOSTS_PCS), `alarm ${JSON.stringify(alarm)}`)
    const full = snapToKey({ ...randomize(SYNTH, s), arpAmount: 5 }, pcs)
    assert.ok(inKey(Math.round(full.pitch + full.arpAmount), OUTPOSTS_PCS))
  }
  const coin = randomize('coin', 4)
  const snapped = snapToKey(coin, pcs)
  for (const k of ['length', 'jumpAt', 'tone', 'punch']) assert.equal(snapped[k], coin[k])
  const whoosh = randomize('whoosh', 4)
  assert.deepEqual(snapToKey(whoosh, pcs), whoosh, 'no pitch, nothing to snap')
  assert.deepEqual(snapToKey(coin, []), coin, 'no key, nothing to snap')
  assert.deepEqual(snapToKey({ ...coin, pitch: 86 }, ['D#', 'F', 'G', 'A#', 'C']).pitch, 87, 'sharps read as their flats')
  assert.deepEqual(snapToKey({ ...coin, pitch: 86 }, [3, 5, 7, 10, 0]).pitch, 87, 'pitch classes as numbers')
  assert.notEqual(snapped, coin, 'returns a copy')
})

// --- what each category sounds like ----------------------------------------------------

test('laser: the pitch falls (seeds 1-50)', () => {
  for (let seed = 1; seed <= 50; seed++) {
    const x = generate({ type: 'laser', params: randomize('laser', seed), seed })
    const { from, to } = activeSpan(x)
    const third = Math.floor((to - from) / 3)
    const start = zcrHz(x, from, from + third)
    const end = zcrHz(x, to - third, to)
    assert.ok(end < start * 0.8, `laser seed ${seed}: ${start.toFixed(0)} Hz -> ${end.toFixed(0)} Hz`)
  }
})

test('jump: the pitch rises (seeds 1-50)', () => {
  for (let seed = 1; seed <= 50; seed++) {
    const x = generate({ type: 'jump', params: randomize('jump', seed), seed })
    const { from, to } = activeSpan(x)
    const third = Math.floor((to - from) / 3)
    const start = zcrHz(x, from, from + third)
    const end = zcrHz(x, to - third, to)
    assert.ok(end > start * 1.15, `jump seed ${seed}: ${start.toFixed(0)} Hz -> ${end.toFixed(0)} Hz`)
  }
})

test('explosion: noisy (no repeating period) and long (seeds 1-50)', () => {
  for (let seed = 1; seed <= 50; seed++) {
    const x = generate({ type: 'explosion', params: randomize('explosion', seed), seed })
    assert.ok(x.length / SR >= 0.4, `explosion seed ${seed}: only ${(x.length / SR).toFixed(2)} s`)
    assert.ok(audibleSeconds(x) >= 0.4, `explosion seed ${seed}: dies out after ${audibleSeconds(x).toFixed(2)} s`)
    const { from, to } = activeSpan(x)
    const at = Math.floor(from + (to - from) * 0.3)
    const p = periodicity(x, at, Math.round(0.05 * SR))
    assert.ok(p < 0.5, `explosion seed ${seed}: periodicity ${p.toFixed(2)} (sounds pitched, not noisy)`)
  }
})

test('click: a very short tick, under 60 ms in all (seeds 1-50 and the slider limits)', () => {
  const sounds = []
  for (let seed = 1; seed <= 50; seed++) sounds.push([`seed ${seed}`, generate({ type: 'click', params: randomize('click', seed), seed })])
  for (const tone of GENERATORS.click.params.tone.options.map(([v]) => v)) {
    sounds.push([`longest ${tone}`, generate({ type: 'click', params: { ...defaults('click'), tone, length: GENERATORS.click.params.length.max }, seed: 1 })])
  }
  for (const [label, x] of sounds) {
    assert.ok(x.length / SR < 0.06, `click ${label}: buffer ${(x.length / SR).toFixed(3)} s`)
    assert.ok(audibleSeconds(x) < 0.05, `click ${label}: audible for ${(audibleSeconds(x) * 1000).toFixed(1)} ms`)
  }
})

test('whoosh: noise that swells in, then fades (seeds 1-50)', () => {
  for (let seed = 1; seed <= 50; seed++) {
    const p = randomize('whoosh', seed)
    const x = generate({ type: 'whoosh', params: p, seed })
    const r = rmsTrack(x, Math.round(0.01 * SR))
    const loudest = r.indexOf(Math.max(...r)) / r.length
    assert.ok(loudest > 0.12 && loudest < 0.85, `whoosh seed ${seed}: loudest at ${(loudest * 100).toFixed(0)}% of the sound`)
    const { from, to } = activeSpan(x)
    assert.ok(periodicity(x, Math.floor((from + to) / 2) - 1000, 1500) < 0.6, `whoosh seed ${seed}: too tonal`)
  }
})

test('bubble: pure blips with gaps between them, each one rising (seeds 1-50)', () => {
  for (let seed = 1; seed <= 50; seed++) {
    const p = randomize('bubble', seed)
    const full = toSynth({ type: 'bubble', params: p, seed }).params
    const x = generate({ type: 'bubble', params: p, seed })
    // A gap: a 2 ms stretch near silence before the end of the first repeat, sound again after it.
    const win = Math.round(0.002 * SR)
    const r = rmsTrack(x, win)
    const top = Math.max(...r)
    const cycle = Math.round((full.repeat * SR) / win)
    const firstGap = r.slice(Math.round(cycle * 0.62), cycle).some((v) => v < top * 0.05)
    const after = Math.max(...r.slice(cycle, cycle * 2)) > top * 0.1
    assert.ok(firstGap && after, `bubble seed ${seed}: no separate blips`)
    // The first blip rises.
    const on = Math.round(full.repeat * (1 - full.repeatGap) * SR)
    const a = zcrHz(x, Math.round(0.002 * SR), Math.round(on * 0.45))
    const b = zcrHz(x, Math.round(on * 0.55), on - Math.round(0.002 * SR))
    assert.ok(b > a * 1.1, `bubble seed ${seed}: first blip ${a.toFixed(0)} Hz -> ${b.toFixed(0)} Hz`)
  }
})

test('coin and blip are clean tones; a coin with a jump ends higher than it starts', () => {
  for (let seed = 1; seed <= 50; seed++) {
    for (const t of ['coin', 'blip']) {
      const x = generate({ type: t, params: randomize(t, seed), seed })
      const p = periodicity(x, Math.round(0.004 * SR), Math.round(0.012 * SR), 0.0005, 0.012)
      assert.ok(p > 0.9, `${t} seed ${seed}: periodicity ${p.toFixed(2)}`)
    }
    const params = randomize('coin', seed)
    if (!params.jump) continue
    const x = generate({ type: 'coin', params, seed })
    const jumpAt = Math.round(toSynth({ type: 'coin', params }).params.arpTime * SR)
    const before = zcrHz(x, Math.round(0.003 * SR), jumpAt - 10)
    const after = zcrHz(x, jumpAt + 10, Math.min(x.length, jumpAt + Math.round(0.04 * SR)))
    const want = 2 ** (params.jump / 12)
    assert.ok(Math.abs(after / before / want - 1) < 0.08, `coin seed ${seed}: ${before.toFixed(0)} -> ${after.toFixed(0)} Hz, want x${want.toFixed(2)}`)
  }
})

test('hit is short; alarm and magic keep repeating to the end', () => {
  for (let seed = 1; seed <= 50; seed++) {
    assert.ok(generate({ type: 'hit', params: randomize('hit', seed), seed }).length / SR <= 0.4)
    for (const t of ['alarm', 'magic']) {
      // Seeds 1-40 from randomize, 41-50 the shortest, slowest sound the sliders allow.
      const p = seed <= 40 ? randomize(t, seed) : { ...randomize(t, seed), length: GENERATORS[t].params.length.min, speed: 0 }
      const x = generate({ type: t, params: p, seed })
      const rt = toSynth({ type: t, params: p }).params.repeat
      assert.ok(rt > 0 && x.length / SR >= rt * 3 - 0.002, `${t} seed ${seed}: fewer than 3 repeats`)
      // Still sounding in the last quarter (not a one-shot).
      const r = rmsTrack(x, Math.round(0.01 * SR))
      const q = Math.floor(r.length * 0.75)
      assert.ok(Math.max(...r.slice(q)) > Math.max(...r) * 0.05, `${t} seed ${seed}: silent at the end`)
    }
  }
})

test('magic and alarm: no note of the run drops out (seeds 1-50 and the uniform draws)', () => {
  for (const t of ['magic', 'alarm']) {
    for (let seed = 1; seed <= 80; seed++) {
      const p = seed <= 50 ? randomize(t, seed) : uniformParams(GENERATORS[t].params, seed * 31)
      const full = toSynth({ type: t, params: p, seed }).params
      const x = generate({ type: t, params: p, seed })
      const cyc = Math.round(full.repeat * SR)
      const on = Math.round(cyc * (1 - full.repeatGap))
      const levels = []
      for (let k = 0; (k + 1) * cyc <= x.length * 0.7; k++) {
        let s = 0
        for (let i = k * cyc; i < k * cyc + on; i++) s += x[i] * x[i]
        levels.push(Math.sqrt(s / on))
      }
      const top = Math.max(...levels)
      levels.forEach((v, k) => assert.ok(v > top * 0.15, `${t} seed ${seed}: note ${k + 1} at ${(20 * Math.log10(v / top)).toFixed(1)} dB`))
    }
  }
})

test('other sample rates: same length in seconds at 22.05 and 48 kHz, same house rules', () => {
  for (const t of TYPES) {
    const gen = { type: t, params: randomize(t, 6), seed: 6 }
    const lo = generate(gen, 22050)
    const hi = generate(gen, 48000)
    const c = generate(gen).length / SR
    assert.ok(Math.abs(lo.length / 22050 - c) < 0.001 && Math.abs(hi.length / 48000 - c) < 0.001, `${t}: lengths differ`)
    for (const x of [lo, hi]) {
      const s = stats(x)
      assert.ok(s.finite && s.peak <= CEILING && s.rms > 0.01 && Math.abs(s.mean) <= 0.01, `${t} at ${x === lo ? 22050 : 48000} Hz`)
    }
  }
})

test('synth: "Stop below" ends a falling sound early, with a fade', () => {
  const p = { ...defaults(SYNTH), wave: 'sine', pitch: 84, slide: -0.5, sustain: 0.5, decay: 0.5, pitchLimit: 60 }
  const x = generate({ type: SYNTH, params: p, seed: 1 })
  const off = generate({ type: SYNTH, params: { ...p, pitchLimit: 0 }, seed: 1 })
  // 2 octaves at 15 oct/s: about 0.13 s.
  assert.ok(x.length / SR > 0.1 && x.length / SR < 0.2, `${(x.length / SR).toFixed(3)} s`)
  assert.ok(off.length / SR > 0.99)
  assert.ok(Math.abs(x[x.length - 1]) < 1e-3)
})

// --- speed, errors, labels ---------------------------------------------------------------

test('speed: a 1-second sound renders in under 30 ms', () => {
  const gens = [
    { type: 'explosion', params: { ...defaults('explosion'), length: 1, rattle: 0.5 }, seed: 1 },
    { type: 'magic', params: { ...defaults('magic'), length: 1 }, seed: 1 },
    { type: SYNTH, params: { ...defaults(SYNTH), wave: 'square', sustain: 0.5, decay: 0.5, slide: 0.2, vibDepth: 0.3, vibSpeed: 0.4,
      arpAmount: 7, repeat: 0.1, repeatGap: 0.2, repeatNotes: 'random', phaserOffset: 0.4, phaserSweep: 0.3,
      lpf: 0.6, lpfSweep: 0.3, lpfResonance: 0.5, hpf: 0.2, hpfSweep: 0.2 }, seed: 1 },
  ]
  for (const gen of gens) {
    for (let i = 0; i < 3; i++) generate(gen) // warm up
    const times = []
    for (let i = 0; i < 7; i++) {
      const t0 = performance.now()
      const x = generate(gen)
      times.push(performance.now() - t0)
      assert.ok(Math.abs(x.length / SR - 1) < 0.01)
    }
    times.sort((a, b) => a - b)
    assert.ok(times[3] < 30, `${gen.type}: ${times[3].toFixed(1)} ms for 1 s`)
  }
})

test('errors are plain sentences; broken input falls back to defaults', () => {
  assert.throws(() => generate({ type: 'kazoo', params: {}, seed: 1 }), /Unknown sound type "kazoo"\. Expected one of: coin, .*synth\./)
  assert.throws(() => generate(null), /Nothing to generate/)
  assert.throws(() => generate({ type: 'coin' }, 0), /Sample rate 0 is not usable/)
  assert.throws(() => randomize('kazoo', 1), /Unknown sound type/)
  assert.deepEqual(generate({ type: 'coin' }), generate({ type: 'coin', params: defaults('coin'), seed: 1 }))
  assertUsable(generate({ type: 'laser', params: { pitch: NaN, length: Infinity, drop: '0.5', tone: 7 }, seed: 'abc' }), 'garbage params')
  assertUsable(generate({ type: 'laser', params: null, seed: null }), 'null params')
})

test('formatParam and describe read like a person would say them', () => {
  const coin = GENERATORS.coin.params
  assert.equal(formatParam(coin.pitch, 84), 'C6')
  assert.equal(formatParam(coin.pitch, 87), 'Eb6')
  assert.equal(formatParam(coin.length, 0.35), '350 ms')
  assert.equal(formatParam(GENERATORS.magic.params.length, 1.5), '1.5 s')
  assert.equal(formatParam(coin.jump, 7), '+7 st')
  assert.equal(formatParam(coin.tone, 'triangle'), 'Mellow')
  assert.equal(formatParam(coin.punch, 0.5), '50%')
  assert.equal(formatParam(PARAMS.lpf, 1), 'Off')
  assert.equal(formatParam(PARAMS.lpf, 0.5), '632 Hz')
  assert.equal(formatParam(PARAMS.hpf, 0), 'Off')
  assert.equal(formatParam(PARAMS.slide, 0.5), '+15 oct/s')
  assert.equal(formatParam(PARAMS.slide, -0.5), '-15 oct/s')
  assert.equal(formatParam(PARAMS.pitchLimit, 0), 'Off')
  assert.equal(formatParam(PARAMS.repeat, 0), 'Off')
  assert.equal(formatParam(PARAMS.duty, 0), '50%')
  assert.equal(noteLabel(63.2), 'Eb4 +20c')
  assert.equal(describe({ type: 'coin', params: { ...defaults('coin'), pitch: 87 } }), 'Coin · Eb6 · 350 ms')
  assert.equal(describe({ type: 'explosion', params: defaults('explosion') }), 'Explosion · 1 s')
  assert.match(describe(toSynth({ type: 'jump', params: defaults('jump') })), /^Synth · Square · D4 · 300 ms$/)
  assert.match(describe({ type: 'jump', params: toSynth({ type: 'jump', params: defaults('jump') }).params }), /^Jump \(advanced\) · /)
  assert.equal(describe({ type: 'kazoo' }), 'Unknown sound type "kazoo"')
})

// Tone, space and colour effects: kit/fx/tone.js, space.js, color.js (agent fx-tone).
//   node --test kit/test/fx-tone.test.mjs
// Every measurement runs the effect through kit/fx/index.js, the way the app does.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { OPS, GROUPS, applyOp, applyChain, defaults, describe } from '../fx/index.js'
import { OPS as TONE, EQ_LOW_HZ, EQ_HIGH_HZ } from '../fx/tone.js'
import { OPS as SPACE, TAIL_DB, MAX_TAIL_S } from '../fx/space.js'
import { OPS as COLOR } from '../fx/color.js'
import { render } from '../render.js'
import { CANDIDATES } from '../candidates.js'

const SR = 44100
const MINE = {
  lowpass: ['Tone', 'replace'], highpass: ['Tone', 'replace'], bandpass: ['Tone', 'replace'], eq3: ['Tone', 'replace'],
  reverb: ['Space', 'tail'], delay: ['Space', 'tail'], chorus: ['Space', 'replace'],
  tremolo: ['Colour', 'replace'], distort: ['Colour', 'replace'], bitcrush: ['Colour', 'replace'], compress: ['Colour', 'replace'],
}

// --- helpers -------------------------------------------------------------------

function mulberry32(seed) {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) | 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}
const noise = (sec, seed = 1, amp = 0.5) => {
  const r = mulberry32(seed)
  return Float32Array.from({ length: Math.round(sec * SR) }, () => (r() * 2 - 1) * amp)
}
const sine = (f, sec, amp = 0.5) => Float32Array.from({ length: Math.round(sec * SR) }, (_, i) => amp * Math.sin((2 * Math.PI * f * i) / SR))
// A 10 ms Hann-shaped 1 kHz ping followed by `rest` seconds of silence.
function ping(at = 0, total = 0.01, f = 1000, len = 0.01) {
  const x = new Float32Array(Math.round(total * SR))
  const a = Math.round(at * SR)
  const n = Math.round(len * SR)
  for (let i = 0; i < n && a + i < x.length; i++) x[a + i] = Math.sin((Math.PI * i) / n) ** 2 * Math.sin((2 * Math.PI * f * i) / SR)
  return x
}
const rms = (x, a = 0, b = x.length) => {
  let s = 0
  for (let i = a; i < b; i++) s += x[i] * x[i]
  return Math.sqrt(s / Math.max(1, b - a))
}
const peak = (x, a = 0, b = x.length) => {
  let p = 0
  for (let i = a; i < b; i++) p = Math.max(p, Math.abs(x[i]))
  return p
}
const db = (r) => 20 * Math.log10(Math.max(r, 1e-12))
const op = (type, params = {}, extra = {}) => ({ id: 'o_t', type, on: true, params, ...extra })
const run = (x, type, params, extra) => applyOp(x, SR, op(type, params, extra))

// The steady-state gain in dB of an effect on a sine at f.
function gainAt(type, params, f) {
  const x = sine(f, 0.6, 0.25)
  const y = run(x, type, params)
  const a = Math.round(0.3 * SR)
  const b = Math.round(0.55 * SR)
  return db(rms(y, a, b) / rms(x, a, b))
}
const near = (got, want, tol, what) => assert.ok(Math.abs(got - want) <= tol, `${what}: got ${got.toFixed(2)}, want ${want} +/- ${tol}`)

// --- registry ------------------------------------------------------------------

test('registry: the 11 effects, with group, region, plain text and a valid schema', () => {
  assert.deepEqual(Object.keys(TONE).sort(), ['bandpass', 'eq3', 'highpass', 'lowpass'])
  assert.deepEqual(Object.keys(SPACE).sort(), ['chorus', 'delay', 'reverb'])
  assert.deepEqual(Object.keys(COLOR).sort(), ['bitcrush', 'compress', 'distort', 'tremolo'])
  for (const [type, [group, region]] of Object.entries(MINE)) {
    const d = OPS[type]
    assert.ok(d, `${type} is registered`)
    assert.equal(d.group, group, `${type} group`)
    assert.ok(GROUPS.includes(d.group))
    assert.equal(d.region, region, `${type} region`)
    assert.ok(typeof d.name === 'string' && d.name.length > 1)
    assert.ok(typeof d.what === 'string' && /^[A-Z].{15,}\.$/.test(d.what), `${type}: plain sentence`)
    assert.equal(typeof d.apply, 'function')
    for (const [k, s] of Object.entries(d.params)) {
      assert.ok(s.name, `${type}.${k} has a name`)
      if (s.kind === 'bool') assert.equal(typeof s.default, 'boolean')
      else if (s.kind === 'choice') assert.ok(s.options.some(([v]) => v === s.default))
      else {
        assert.ok(s.min < s.max && s.step > 0, `${type}.${k} range`)
        assert.ok(s.default >= s.min && s.default <= s.max, `${type}.${k} default in range`)
      }
    }
    assert.ok(describe(op(type, defaults(type))).startsWith(d.name))
  }
  assert.match(describe(op('reverb', { size: 0.8 }, { from: 0.2, to: 0.6 })), /^Reverb · Room size 80% · 0\.20–0\.60 s$/)
})

// --- filters -------------------------------------------------------------------

test('low-pass: -3 dB at the cut-off, flat below, 12 or 24 dB per octave above', () => {
  for (const hz of [250, 1000, 4000]) {
    near(gainAt('lowpass', { hz }, hz), -3, 1, `low-pass ${hz} at cut-off`)
    near(gainAt('lowpass', { hz }, hz / 8), 0, 0.5, `low-pass ${hz} passband`)
    assert.ok(gainAt('lowpass', { hz }, hz * 4) <= -20, `low-pass ${hz} stopband`)
    near(gainAt('lowpass', { hz, steep: true }, hz), -3, 1, `steep low-pass ${hz} at cut-off`)
    near(gainAt('lowpass', { hz, steep: true }, hz / 8), 0, 0.5, `steep low-pass ${hz} passband`)
    assert.ok(gainAt('lowpass', { hz, steep: true }, hz * 4) <= -40, `steep low-pass ${hz} stopband`)
  }
})

test('high-pass: -3 dB at the cut-off, flat above, 12 or 24 dB per octave below', () => {
  for (const hz of [250, 1000, 4000]) {
    near(gainAt('highpass', { hz }, hz), -3, 1, `high-pass ${hz} at cut-off`)
    near(gainAt('highpass', { hz }, Math.min(hz * 4, 16000)), 0, 0.5, `high-pass ${hz} passband`)
    assert.ok(gainAt('highpass', { hz }, hz / 4) <= -20, `high-pass ${hz} stopband`)
    near(gainAt('highpass', { hz, steep: true }, hz), -3, 1, `steep high-pass ${hz} at cut-off`)
    assert.ok(gainAt('highpass', { hz, steep: true }, hz / 4) <= -40, `steep high-pass ${hz} stopband`)
  }
})

test('band-pass: 0 dB at the centre, -3 dB at the band edges, falls away outside', () => {
  for (const q of [0.7, 1, 3]) {
    const hz = 1000
    near(gainAt('bandpass', { hz, q }, hz), 0, 0.5, `band-pass Q ${q} centre`)
    const k = Math.sqrt(1 + 1 / (4 * q * q))
    near(gainAt('bandpass', { hz, q }, hz * (k + 1 / (2 * q))), -3, 1, `band-pass Q ${q} upper edge`)
    near(gainAt('bandpass', { hz, q }, hz * (k - 1 / (2 * q))), -3, 1, `band-pass Q ${q} lower edge`)
  }
  assert.ok(gainAt('bandpass', { hz: 1000, q: 1 }, 100) <= -15)
  assert.ok(gainAt('bandpass', { hz: 1000, q: 1 }, 10000) <= -15)
  near(gainAt('bandpass', { hz: 1000, q: 1, steep: true }, 1000), 0, 0.5, 'steep band-pass centre')
  assert.ok(gainAt('bandpass', { hz: 1000, q: 1, steep: true }, 10000) <= -30)
})

test('resonance lifts the cut-off above the passband', () => {
  const lift = gainAt('lowpass', { hz: 1000, q: 4 }, 1000) - gainAt('lowpass', { hz: 1000, q: 4 }, 125)
  assert.ok(lift >= 6, `lift ${lift.toFixed(1)} dB`)
  const hp = gainAt('highpass', { hz: 1000, q: 4 }, 1000) - gainAt('highpass', { hz: 1000, q: 4 }, 8000)
  assert.ok(hp >= 6, `high-pass lift ${hp.toFixed(1)} dB`)
})

test('EQ: flat at 0 dB; 100 Hz, 1 kHz and 10 kHz get the gain asked for, within 1 dB', () => {
  const x = noise(0.3, 3)
  const y = run(x, 'eq3', { low: 0, mid: 0, high: 0 })
  assert.ok(peak(Float32Array.from(y, (v, i) => v - x[i])) < 1e-6)
  assert.ok(EQ_LOW_HZ >= 200 && EQ_LOW_HZ <= 300 && EQ_HIGH_HZ >= 4000 && EQ_HIGH_HZ <= 5000)
  const cases = [[18, 0, 0], [-18, 0, 0], [0, 18, 0], [0, -18, 0], [0, 0, 18], [0, 0, -18]]
  for (const a of [-12, 0, 12]) for (const b of [-12, 0, 12]) for (const c of [-12, 0, 12]) cases.push([a, b, c])
  cases.push([6, -6, 6], [-6, 6, -6], [18, 18, 18], [-18, -18, -18])
  for (const [low, mid, high] of cases) {
    const p = { low, mid, high }
    near(gainAt('eq3', p, 100), low, 1, `EQ ${low}/${mid}/${high} at 100 Hz`)
    near(gainAt('eq3', p, 1000), mid, 1, `EQ ${low}/${mid}/${high} at 1 kHz`)
    near(gainAt('eq3', p, 10000), high, 1, `EQ ${low}/${mid}/${high} at 10 kHz`)
  }
})

// --- reverb --------------------------------------------------------------------

// Reverberation time from Schroeder's backward integration, fitted from -5 to -35 dB.
function t60(h) {
  const edc = new Float64Array(h.length)
  let s = 0
  for (let i = h.length - 1; i >= 0; i--) edc[i] = s += h[i] * h[i]
  const at = (dB) => edc.findIndex((e) => 10 * Math.log10(e / edc[0]) <= dB)
  return (2 * (at(-35) - at(-5))) / SR
}

test('reverb: rings for about the decay time, longer decay rings longer', () => {
  let prev = 0
  for (const decay of [0.5, 1.5, 4]) {
    const x = ping(0, 0.01)
    const y = run(x, 'reverb', { decay, mix: 0.3 })
    const ring = (y.length - x.length) / SR
    assert.ok(ring >= 0.5 * decay && ring <= 1.5 * decay, `decay ${decay}: rang ${ring.toFixed(2)} s`)
    assert.ok(ring > prev)
    prev = ring
    // The cut is where the ring falls 70 dB under the peak.
    assert.ok(db(peak(y, y.length - Math.round(0.02 * SR)) / peak(y)) <= TAIL_DB + 10)
    // Measured reverberation time of the wet signal alone (no damping) within 25%.
    const imp = new Float32Array(1)
    imp[0] = 1
    const h = run(imp, 'reverb', { decay, mix: 1, damp: 0, predelay: 0 })
    near(t60(h), decay, decay * 0.25, `T60 for decay ${decay}`)
  }
})

test('reverb: pre-delay holds the room back; damping darkens the tail', () => {
  const imp = new Float32Array(1)
  imp[0] = 1
  for (const ms of [0, 50, 200]) {
    const h = run(imp, 'reverb', { predelay: ms, mix: 1 })
    const first = h.findIndex((v) => Math.abs(v) > 1e-6)
    assert.ok(first >= Math.round((ms / 1000) * SR) && first < Math.round(((ms + 30) / 1000) * SR), `pre-delay ${ms}: first at ${first}`)
  }
  const n = noise(0.3, 9)
  const bright = run(n, 'reverb', { mix: 1, damp: 0, decay: 2 })
  const dark = run(n, 'reverb', { mix: 1, damp: 1, decay: 2 })
  const hiShare = (y) => {
    const hp = run(y.slice(Math.round(0.6 * SR), Math.round(1.2 * SR)), 'highpass', { hz: 4000 })
    return rms(hp) / rms(y, Math.round(0.6 * SR), Math.round(1.2 * SR))
  }
  assert.ok(hiShare(dark) < hiShare(bright) * 0.7)
})

test('reverb on a part rings past the end of the part', () => {
  // A ping at 0.1 s in one second of silence; reverb only on 0-0.3 s.
  const x = ping(0.1, 1)
  const y = run(x, 'reverb', { decay: 1.5, mix: 0.5 }, { from: 0, to: 0.3 })
  assert.ok(y.length >= x.length)
  assert.ok(rms(y, Math.round(0.35 * SR), Math.round(0.9 * SR)) > 1e-3, 'rings on after 0.3 s')
  assert.equal(rms(x, Math.round(0.35 * SR), Math.round(0.9 * SR)), 0)
  // A part at the very end makes the sound longer.
  const x2 = ping(0.3, 0.5)
  const y2 = run(x2, 'reverb', { decay: 1.5, mix: 0.5 }, { from: 0.25, to: 0.5 })
  assert.ok(y2.length > x2.length + 0.5 * SR, `grew by ${((y2.length - x2.length) / SR).toFixed(2)} s`)
  // Before the part nothing changes.
  for (let i = 0; i < Math.round(0.25 * SR) - 1; i++) assert.equal(y2[i], x2[i])
})

test('reverb and echo on a part: no hole and no click where the part starts or ends', () => {
  // A held 440 Hz tone at 0.55, the effect on 0.6-1.1 s only.
  const x = sine(440, 1.5, 0.55)
  const nat = (y, a, b) => {
    let m = 0
    for (let i = Math.max(1, a); i < b; i++) m = Math.max(m, Math.abs(y[i] - y[i - 1]))
    return m
  }
  const toneStep = nat(x, 1, x.length)
  const at = (t) => Math.round(t * SR)
  for (const type of ['reverb', 'delay']) {
    const y = run(x, type, {}, { from: 0.6, to: 1.1 })
    // Before the part (and its 5 ms edge) the audio is bit for bit the input.
    for (let i = 0; i < at(0.595); i++) if (y[i] !== x[i]) assert.fail(`${type}: sample ${i} before the part changed`)
    for (const edge of [0.6, 1.1]) {
      const near5 = nat(y, at(edge - 0.005), at(edge + 0.005))
      // No step beyond 1.5x the tone's own, or, where the effect has made the sound
      // itself bigger (an echo of a held tone adds to it), 1.5x what the result does
      // in the 30 ms right after the edge.
      const own = Math.max(toneStep, nat(y, at(edge + 0.005), at(edge + 0.035)))
      assert.ok(near5 <= 1.5 * own, `${type} at ${edge} s: step ${near5.toFixed(4)}, limit ${(1.5 * own).toFixed(4)}`)
    }
    if (type === 'reverb') assert.ok(nat(y, at(1.095), at(1.105)) <= 1.5 * toneStep, 'reverb: within 1.5x the tone\'s own step at 1.1 s')
    // The effect does not drop out over the part's last milliseconds (the old 5 ms hole).
    const wet = Float32Array.from({ length: x.length }, (_, i) => y[i] - x[i])
    const last = rms(wet, at(1.099), at(1.1))
    const before = rms(wet, at(1.089), at(1.099))
    assert.ok(last >= 0.5 * before, `${type}: the effect falls from ${before.toFixed(3)} to ${last.toFixed(3)} at the part's end`)
  }
})

test('reverb level: the wet signal sits near the dry level', () => {
  const n = noise(2, 4)
  for (const decay of [0.2, 1.5, 8]) {
    const y = run(n, 'reverb', { decay, mix: 1 })
    const r = db(rms(y, SR, Math.round(1.8 * SR)) / rms(n))
    assert.ok(r > -9 && r < 4, `decay ${decay}: wet ${r.toFixed(1)} dB`)
  }
})

// --- echo ----------------------------------------------------------------------

test('echo: repeats at the time set, each one quieter by the repeats setting', () => {
  const x = ping(0, 0.02, 500, 0.02)
  const D = 0.1
  for (const fb of [0.3, 0.5, 0.8]) {
    const y = run(x, 'delay', { time: D * 1000, feedback: fb, mix: 1, tone: 20000 })
    const echoes = [1, 2, 3, 4].map((k) => peak(y, Math.round(k * D * SR), Math.round((k * D + 0.03) * SR)))
    near(echoes[0] / peak(x), 1, 0.1, `first echo (feedback ${fb})`)
    for (let k = 1; k < 4; k++) near(echoes[k] / echoes[k - 1], fb, 0.05, `echo ${k + 1}/${k} at feedback ${fb}`)
    // Silent between echoes.
    assert.ok(peak(y, Math.round(0.05 * SR), Math.round(0.095 * SR)) < 1e-3)
  }
  // Dry stays at full level at 30%.
  const y = run(x, 'delay', { time: 100, mix: 0.3 })
  near(peak(y, 0, Math.round(0.02 * SR)) / peak(x), 1, 0.01, 'dry level at 30%')
})

test('echo rings until it falls 70 dB, is capped, and rings past a part', () => {
  const x = ping(0, 0.02, 500, 0.02)
  // 0.5 per repeat: 70 dB takes about 12 repeats of 100 ms.
  const y = run(x, 'delay', { time: 100, feedback: 0.5, mix: 0.5, tone: 20000 })
  const ring = (y.length - x.length) / SR
  assert.ok(ring > 0.9 && ring < 1.5, `rang ${ring.toFixed(2)} s`)
  assert.ok(db(peak(y, y.length - Math.round(0.1 * SR)) / peak(y)) <= TAIL_DB + 10)
  // No repeats: one echo only.
  const one = run(x, 'delay', { time: 200, feedback: 0, mix: 0.5 })
  assert.ok(one.length < x.length + 0.3 * SR)
  // 95% repeats of 1.5 s would ring for minutes: capped, and faded to quiet.
  const long = run(x, 'delay', { time: 1500, feedback: 0.95, mix: 0.5 })
  assert.ok(long.length <= x.length + MAX_TAIL_S * SR + 1)
  assert.ok(db(rms(long, long.length - Math.round(0.01 * SR)) / peak(long)) < -40)
  // On a part: echoes carry on over what follows.
  const x2 = ping(0.05, 1, 500, 0.02)
  const y2 = run(x2, 'delay', { time: 200, feedback: 0.4, mix: 0.5 }, { from: 0, to: 0.15 })
  assert.ok(peak(y2, Math.round(0.24 * SR), Math.round(0.3 * SR)) > 0.05, 'echo after the part')
  assert.ok(peak(y2, Math.round(0.44 * SR), Math.round(0.5 * SR)) > 0.02, 'second echo after the part')
})

// --- chorus --------------------------------------------------------------------

// The delays (in ms) of the chorus voices over time: a click every 50 ms comes out
// as one small blip per voice; each blip's centre, minus the click's time, is
// that voice's delay at that moment.
function chorusLags(depth) {
  const every = Math.round(0.05 * SR)
  const x = new Float32Array(Math.round(2.2 * SR))
  for (let t = every; t < x.length; t += every) x[t] = 1
  const y = run(x, 'chorus', { rate: 0.5, depth, mix: 1 })
  const lags = []
  for (let t = every; t + every <= x.length; t += every) {
    let i = t
    while (i < t + every) {
      if (Math.abs(y[i]) < 1e-9) { i++; continue }
      let w = 0
      let c = 0
      while (i < t + every && Math.abs(y[i]) >= 1e-9) { w += Math.abs(y[i]); c += i * Math.abs(y[i]); i++ }
      lags.push(((c / w - t) / SR) * 1000)
    }
  }
  return { lo: Math.min(...lags), hi: Math.max(...lags), y, x }
}

test('chorus: the delay sweeps across exactly the depth set, as loud as the input, never past full scale', () => {
  const ten = chorusLags(10)
  near(ten.hi - ten.lo, 10, 0.3, 'sweep of a 10 ms depth')
  const five = chorusLags(5)
  near(five.hi - five.lo, 5, 0.3, 'sweep of a 5 ms depth')
  near(five.lo, ten.lo, 0.1, 'same base delay')
  const zero = chorusLags(0)
  assert.ok(zero.hi - zero.lo < 0.05, 'no sweep at depth 0')
  const n = noise(1, 7)
  const nc = run(n, 'chorus', { depth: 10, mix: 1 })
  near(db(rms(nc) / rms(n)), 0, 1, 'noise, all chorus: level in dB')
  assert.ok(peak(nc) <= 1 + 1e-6)
  const s = sine(220, 1, 0.8)
  assert.ok(peak(run(s, 'chorus', { depth: 20, rate: 5, mix: 0.5 })) <= 1 + 1e-6, 'a loud sine never passes full scale')
  // At 0% it is the input, untouched.
  assert.deepEqual(run(s, 'chorus', { mix: 0 }), s)
})

test('chorus at its defaults keeps the loudness: a 0.55 sine stays within 1 dB, no sample above 1', () => {
  for (const f of [110, 220, 440, 1000]) {
    for (const sec of [1, 2]) {
      const x = sine(f, sec, 0.55)
      const y = run(x, 'chorus', {})
      near(db(rms(y) / rms(x)), 0, 1, `${f} Hz, ${sec} s: level in dB`)
      assert.ok(peak(y) <= 1, `${f} Hz, ${sec} s: peak ${peak(y)}`)
    }
  }
  const pan = render(CANDIDATES.find((r) => r.id === 'checkin-a'))
  near(db(rms(run(pan, 'chorus', {})) / rms(pan)), 0, 1, 'checkin-a: level in dB')
})

// --- tremolo -------------------------------------------------------------------

function envelope(y, frame = 0.002) {
  const n = Math.round(frame * SR)
  const env = []
  for (let i = 0; i + n <= y.length; i += n) env.push(peak(y, i, i + n))
  return env
}

test('tremolo: the volume swings by the depth set, at the speed set', () => {
  const x = sine(1000, 2, 0.8)
  for (const depth of [0.3, 0.6, 1]) {
    const env = envelope(run(x, 'tremolo', { rate: 4, depth, shape: 'sine' }))
    const lo = Math.min(...env)
    const hi = Math.max(...env)
    near(lo / hi, 1 - depth, 0.04, `depth ${depth}`)
    near(hi, 0.8, 0.01, 'full level at the top')
  }
  // 4 Hz over 2 s: 8 dips.
  const env = envelope(run(x, 'tremolo', { rate: 4, depth: 0.8, shape: 'sine' }))
  const mid = (Math.min(...env) + Math.max(...env)) / 2
  let dips = 0
  for (let i = 1; i < env.length; i++) if (env[i - 1] >= mid && env[i] < mid) dips++
  assert.equal(dips, 8)
  // Choppy: about half the time down, half up, with short ramps between.
  const sq = envelope(run(x, 'tremolo', { rate: 4, depth: 0.8, shape: 'square' }))
  const down = sq.filter((v) => v < 0.8 * 0.2 + 0.02).length / sq.length
  const up = sq.filter((v) => v > 0.8 - 0.02).length / sq.length
  assert.ok(down > 0.42 && down < 0.55 && up > 0.42 && up < 0.55, `down ${down.toFixed(2)}, up ${up.toFixed(2)}`)
})

// --- distortion and bitcrush -----------------------------------------------------

test('distortion at its defaults does not make it louder: a 0.55 sine and the checkin-a render', () => {
  const pan = render(CANDIDATES.find((r) => r.id === 'checkin-a'))
  for (const [name, x] of [['0.55 sine', sine(440, 1, 0.55)], ['checkin-a', pan]]) {
    const y = run(x, 'distort', {})
    near(db(rms(y) / rms(x)), 0, 0.5, `${name}: level in dB`)
    assert.ok(peak(y) <= peak(x) + 1e-6, `${name}: peak ${peak(y)} over ${peak(x)}`)
  }
  for (const mix of [0.25, 0.5, 0.75]) {
    const x = sine(330, 1, 0.4)
    near(db(rms(run(x, 'distort', { mix })) / rms(x)), 0, 0.5, `Amount ${mix}: level in dB`)
  }
})

// Amplitude of frequency f in x (a single DFT bin).
function bin(x, f) {
  let re = 0
  let im = 0
  for (let i = 0; i < x.length; i++) {
    re += x[i] * Math.cos((2 * Math.PI * f * i) / SR)
    im -= x[i] * Math.sin((2 * Math.PI * f * i) / SR)
  }
  return (2 * Math.hypot(re, im)) / x.length
}

test('distortion: more drive adds harmonics; as loud as the input (RMS), never peaking above it', () => {
  const x = sine(220, 1, 0.5)
  let prev = -1
  for (const drive of [0, 12, 24, 40]) {
    const y = run(x, 'distort', { drive, tone: 20000, mix: 1 })
    near(db(rms(y) / rms(x)), 0, 0.5, `level in dB at drive ${drive}`)
    assert.ok(peak(y) <= 0.5 + 1e-6, `peak ${peak(y)} at drive ${drive}`)
    const thd = bin(y, 660) / bin(y, 220)
    assert.ok(thd > prev, `3rd harmonic grows with drive (${thd.toFixed(3)})`)
    prev = thd
  }
  assert.ok(prev > 0.2, 'heavy drive is near square')
  // A darker tone keeps fewer harmonics.
  const dark = run(x, 'distort', { drive: 30, tone: 800, mix: 1 })
  const bright = run(x, 'distort', { drive: 30, tone: 20000, mix: 1 })
  assert.ok(bin(dark, 1100) < bin(bright, 1100) * 0.5)
  // Quiet sounds distort as much as loud ones.
  const q = run(sine(220, 1, 0.05), 'distort', { drive: 24, tone: 20000 })
  near(bin(q, 660) / bin(q, 220), bin(run(x, 'distort', { drive: 24, tone: 20000 }), 660) / bin(run(x, 'distort', { drive: 24, tone: 20000 }), 220), 0.01, 'level-independent')
})

test('bitcrush: fewer bits means fewer levels, downsampling holds samples, never above the input peak', () => {
  const x = sine(330, 0.5, 0.6)
  const clean = run(x, 'bitcrush', { bits: 16, down: 1, mix: 1 })
  assert.ok(peak(Float32Array.from(clean, (v, i) => v - x[i])) <= 0.6 / 32768 + 1e-7)
  const two = run(x, 'bitcrush', { bits: 2, down: 1, mix: 1 })
  const levels = new Set(Array.from(two, (v) => Math.round((v / 0.6) * 1000)))
  assert.deepEqual([...levels].sort((a, b) => a - b), [-1000, -500, 0, 500, 1000])
  const held = run(x, 'bitcrush', { bits: 16, down: 8, mix: 1 })
  for (let i = 0; i < held.length; i++) assert.ok(held[i] === held[i - (i % 8)], `held at ${i}`)
  for (const bits of [1, 3, 8]) for (const down of [1, 5, 32]) {
    const y = run(noise(0.2, bits * 100 + down), 'bitcrush', { bits, down, mix: 1 })
    assert.ok(peak(y) <= 0.5 + 1e-6)
  }
  const one = run(x, 'bitcrush', { bits: 1, down: 1, mix: 1 })
  assert.ok([...new Set(one)].length <= 3)
})

// --- compressor ----------------------------------------------------------------

test('compressor: above the threshold the level is reduced by the ratio, within 1.5 dB', () => {
  const cases = [
    // [input peak dB, threshold, ratio, makeup]
    [-6, -24, 4, 0], [0, -30, 10, 0], [-6, -20, 2, 0], [-3, -40, 20, 0], [-10, -30, 4, 6], [-1, -12, 8, 12],
  ]
  for (const [L, threshold, ratio, makeup] of cases) {
    const x = sine(1000, 1.5, Math.pow(10, L / 20))
    const y = run(x, 'compress', { threshold, ratio, attack: 5, release: 120, makeup })
    const out = db(peak(y, Math.round(1 * SR)))
    const want = threshold + (L - threshold) / ratio + makeup
    near(out, want, 1.5, `in ${L} dB, threshold ${threshold}, ratio ${ratio}, make-up ${makeup}`)
  }
  // Below the threshold only the make-up gain applies.
  const x = sine(1000, 1, Math.pow(10, -30 / 20))
  near(db(peak(run(x, 'compress', { threshold: -18, ratio: 8, makeup: 0 }), SR / 2)), -30, 0.1, 'below threshold')
  near(db(peak(run(x, 'compress', { threshold: -18, ratio: 8, makeup: 6 }), SR / 2)), -24, 0.1, 'below threshold + make-up')
  // A ratio of 1 changes nothing.
  near(db(peak(run(sine(1000, 1, 0.9), 'compress', { threshold: -40, ratio: 1, makeup: 0 }), SR / 2)), db(0.9), 0.05, 'ratio 1')
})

test('compressor: a fast attack catches the start of a hit sooner than a slow one', () => {
  const x = new Float32Array(SR)
  for (let i = Math.round(0.2 * SR); i < SR; i++) x[i] = 0.9 * Math.sin((2 * Math.PI * 1000 * i) / SR)
  const a = Math.round(0.2 * SR)
  const b = a + Math.round(0.01 * SR)
  const fast = run(x, 'compress', { threshold: -30, ratio: 10, attack: 0.5, makeup: 0 })
  const slow = run(x, 'compress', { threshold: -30, ratio: 10, attack: 50, makeup: 0 })
  assert.ok(peak(slow, a, b) > peak(fast, a, b) * 2)
  // Both settle to the same level.
  near(db(peak(slow, Math.round(0.8 * SR))), db(peak(fast, Math.round(0.8 * SR))), 0.5, 'same settled level')
})

// --- robustness, purity, speed ---------------------------------------------------

function extremes(type) {
  const schema = OPS[type].params
  const lo = {}
  const hi = {}
  for (const [k, s] of Object.entries(schema)) {
    if (s.kind === 'bool') { lo[k] = false; hi[k] = true } else if (s.kind === 'choice') { lo[k] = s.options[0][0]; hi[k] = s.options[s.options.length - 1][0] } else { lo[k] = s.min; hi[k] = s.max }
  }
  return [defaults(type), lo, hi]
}

test('every effect: no NaN on silence, DC, noise, full scale, one sample or nothing; silence stays silent; input untouched', () => {
  const inputs = {
    empty: new Float32Array(0),
    one: Float32Array.of(0.7),
    two: Float32Array.of(-0.4, 0.9),
    silence: new Float32Array(2000),
    dc: new Float32Array(SR / 2).fill(0.5),
    negdc: new Float32Array(3000).fill(-1),
    noise: noise(0.5, 11, 1),
    loud: Float32Array.from({ length: 4000 }, (_, i) => (i % 40 < 20 ? 1 : -1) * 3),
  }
  for (const type of Object.keys(MINE)) {
    for (const params of extremes(type)) {
      for (const [name, x] of Object.entries(inputs)) {
        for (const region of [{}, { from: 0.001, to: 0.004 }, { from: 0.002 }]) {
          const copy = Float32Array.from(x)
          const y = run(x, type, params, region)
          assert.ok(y instanceof Float32Array, `${type} ${name}`)
          let bad = -1
          for (let i = 0; i < y.length && bad < 0; i++) if (!Number.isFinite(y[i])) bad = i
          assert.equal(bad, -1, `${type} ${JSON.stringify(params)} ${name}: not a number at ${bad}`)
          assert.deepEqual(x, copy, `${type} must not change its input`)
          if (name === 'empty') assert.equal(y.length, 0, `${type} on nothing gives nothing`)
          if (name === 'silence') assert.ok(peak(y) === 0, `${type} ${JSON.stringify(params)}: silence stays silent`)
          if (OPS[type].region === 'replace' && !region.from) assert.equal(y.length, x.length, `${type} keeps the length`)
          if (OPS[type].region === 'tail') assert.ok(y.length >= x.length, `${type} never shortens`)
        }
      }
    }
  }
})

test('every effect is deterministic', () => {
  const x = noise(0.5, 21)
  for (const type of Object.keys(MINE)) {
    for (const params of extremes(type)) {
      const a = run(x, type, params)
      const b = run(x, type, params)
      assert.deepEqual(a, b, `${type} ${JSON.stringify(params)}`)
    }
  }
})

// The contract's budget is 300 ms per effect on a 10 s sound in Node 24; the test
// allows twice that, so a machine busy with other work does not turn it red.
test('every effect runs a 10 s sound in under 300 ms (600 ms allowed for a busy machine)', () => {
  const r = mulberry32(99)
  const x = Float32Array.from({ length: 10 * SR }, (_, i) => 0.4 * Math.sin((2 * Math.PI * 220 * i) / SR) * (0.5 + 0.5 * Math.sin(i / 9000)) + 0.1 * (r() * 2 - 1))
  const heavy = {
    reverb: { decay: 8, size: 1, predelay: 200, mix: 1 },
    delay: { time: 1500, feedback: 0.95, mix: 1 },
    chorus: { depth: 20, rate: 5 },
    eq3: { low: 18, mid: -18, high: 18 },
    lowpass: { steep: true, q: 12 },
    bandpass: { steep: true },
    compress: { threshold: -60, ratio: 20, attack: 0.1 },
  }
  for (const type of Object.keys(MINE)) {
    const p = heavy[type] || defaults(type)
    run(x, type, p) // warm up
    const t0 = performance.now()
    const y = run(x, type, p)
    const ms = performance.now() - t0
    assert.ok(ms < 600, `${type}: ${ms.toFixed(0)} ms`)
    assert.ok(y.length >= x.length)
  }
})

test('works through applyChain with regions and switched-off steps', () => {
  const x = ping(0.1, 0.6)
  const y = applyChain(x, SR, [
    op('eq3', { low: 6, high: -6 }),
    op('reverb', { decay: 0.8, mix: 0.4 }, { from: 0.05, to: 0.3 }),
    { ...op('distort', { drive: 40 }), on: false },
    op('compress', {}),
  ])
  assert.ok(y.length >= x.length)
  assert.ok(rms(y, Math.round(0.3 * SR), Math.round(0.6 * SR)) > 0, 'reverb rang on')
  // The off step really did nothing: same as the chain without it.
  const z = applyChain(x, SR, [op('eq3', { low: 6, high: -6 }), op('reverb', { decay: 0.8, mix: 0.4 }, { from: 0.05, to: 0.3 }), op('compress', {})])
  assert.deepEqual(y, z)
})

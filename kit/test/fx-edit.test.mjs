// Level, edit, pitch and time effects: kit/fx/edit.js and kit/fx/time.js.
//   node --test kit/test/fx-edit.test.mjs
//
// Most tests run each op the way kit/fx/index.js does (defaults merged in, `run`
// or kit/fx/region.js), through a small local runner, so a broken file in another
// effects lane cannot hide a problem here. One test then checks that the real
// registry gives exactly the same results.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { OPS as EDIT } from '../fx/edit.js'
import { OPS as TIME, findAttacks } from '../fx/time.js'
import { applyRegion, XFADE } from '../fx/region.js'
import { render } from '../render.js'

const SR = 44100
const XF = Math.round(XFADE * SR)
const OURS = { ...EDIT, ...TIME }
const NAMES = ['gain', 'normalize', 'fadeIn', 'fadeOut', 'trim', 'cut', 'silence', 'insertSilence', 'reverse', 'repeat', 'speed', 'pitch', 'stretch']

// --- helpers -------------------------------------------------------------------

function defaultsOf(type) {
  const out = {}
  for (const [k, p] of Object.entries(OURS[type].params)) out[k] = p.default
  return out
}

// What kit/fx/index.js applyOp does, minus its limits (tests pass legal values).
function runOp(x, type, params = {}, from, to) {
  const d = OURS[type]
  const p = { ...defaultsOf(type), ...params }
  return d.run ? d.run(x, SR, p, from, to) : applyRegion(x, SR, d.region, from, to, (seg) => d.apply(seg, SR, p))
}

function sine(f, seconds, amp = 0.5) {
  const x = new Float32Array(Math.round(seconds * SR))
  for (let i = 0; i < x.length; i++) x[i] = amp * Math.sin((2 * Math.PI * f * i) / SR)
  return x
}

function lcg(seed) {
  let s = seed >>> 0
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0
    return (s / 2 ** 32) * 2 - 1
  }
}

function noise(seconds, amp = 1, seed = 5) {
  const r = lcg(seed)
  const x = new Float32Array(Math.round(seconds * SR))
  for (let i = 0; i < x.length; i++) x[i] = amp * r()
  return x
}

// Short noise hits (0.5 ms rise, 15 ms decay) at the given times.
function hits(times, seconds) {
  const x = new Float32Array(Math.round(seconds * SR))
  const r = lcg(7)
  for (const t0 of times) {
    const a = Math.round(t0 * SR)
    for (let i = 0; i < 0.12 * SR && a + i < x.length; i++) {
      const env = Math.min(1, i / (0.0005 * SR)) * Math.exp(-i / (0.015 * SR))
      x[a + i] += 0.8 * env * r()
    }
  }
  return x
}

const panNote = (n = 'Bb4', len = 1.2) => render({ id: 'pan-test', notes: [{ v: 'pan', n, at: 0, len, lv: 1 }] })

const peakOf = (x, a = 0, b = x.length) => {
  let p = 0
  for (let i = a; i < b; i++) p = Math.max(p, Math.abs(x[i]))
  return p
}
const rms = (x, a = 0, b = x.length) => {
  let s = 0
  for (let i = a; i < b; i++) s += x[i] * x[i]
  return Math.sqrt(s / Math.max(1, b - a))
}
const db = (r) => 20 * Math.log10(r)
const maxStep = (x, a = 1, b = x.length) => {
  let m = 0
  for (let i = Math.max(1, a); i < b; i++) m = Math.max(m, Math.abs(x[i] - x[i - 1]))
  return m
}
function sameRange(out, oa, x, xa, len, msg) {
  for (let i = 0; i < len; i++) {
    if (out[oa + i] !== x[xa + i]) assert.fail(`${msg}: sample ${i} differs (${out[oa + i]} vs ${x[xa + i]})`)
  }
}
const close = (a, b, tol, msg) => assert.ok(Math.abs(a - b) <= tol, `${msg}: ${a} vs ${b} (tolerance ${tol})`)

// Pitch by YIN (de Cheveigne and Kawahara 2002), as in engine.test.mjs.
function pitchOf(x, from, size = 4096, lo = 60, hi = 4000) {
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
      return SR / (lag + (a - g) / (2 * (a - 2 * b + g) || 1))
    }
  }
  return NaN
}
const within = (got, want, pct, msg) =>
  assert.ok(Math.abs(got - want) / want <= pct / 100, `${msg}: ${got.toFixed(2)} vs ${want.toFixed(2)} (more than ${pct}% off)`)

// Level of one frequency (Goertzel), as an amplitude.
function toneLevel(x, f, a = 0, b = x.length) {
  const w = (2 * Math.PI * f) / SR
  const c = 2 * Math.cos(w)
  let s1 = 0
  let s2 = 0
  for (let i = a; i < b; i++) {
    const s = x[i] + c * s1 - s2
    s2 = s1
    s1 = s
  }
  const re = s1 - s2 * Math.cos(w)
  const im = s2 * Math.sin(w)
  return (2 * Math.sqrt(re * re + im * im)) / (b - a)
}

// --- the registry entries ----------------------------------------------------------

test('all 13 ops are there with a name, group, plain sentence, region mode and schema', () => {
  assert.deepEqual(Object.keys(OURS).sort(), [...NAMES].sort())
  const groups = { Level: ['gain', 'normalize', 'fadeIn', 'fadeOut'], Edit: ['trim', 'cut', 'silence', 'insertSilence', 'reverse', 'repeat'], 'Pitch & time': ['speed', 'pitch', 'stretch'] }
  for (const [g, names] of Object.entries(groups)) for (const t of names) assert.equal(OURS[t].group, g, t)
  for (const t of NAMES) {
    const d = OURS[t]
    assert.equal(typeof d.name, 'string', t)
    assert.ok(d.name.length >= 3 && d.name.length <= 16, `${t}: name "${d.name}"`)
    assert.match(d.what, /^[A-Z][^.]*\.$/, `${t}: "what" must be one sentence`)
    assert.ok(d.what.length <= 80, `${t}: "what" is long (${d.what.length})`)
    assert.ok(['replace', 'tail', 'keep'].includes(d.region), `${t}: region`)
    assert.ok(typeof d.apply === 'function' || typeof d.run === 'function', `${t}: apply or run`)
    for (const [k, p] of Object.entries(d.params)) {
      assert.equal(typeof p.name, 'string', `${t}.${k}.name`)
      if (p.kind === 'bool') assert.equal(typeof p.default, 'boolean', `${t}.${k}`)
      else if (p.kind === 'choice') assert.ok(p.options.some(([v]) => v === p.default), `${t}.${k} default among options`)
      else {
        assert.ok(p.min < p.max && p.step > 0, `${t}.${k} range`)
        assert.ok(p.default >= p.min && p.default <= p.max, `${t}.${k} default in range`)
      }
    }
  }
  assert.equal(EDIT.trim.region, 'keep')
  // The specified ranges.
  const r = (t, k) => [OURS[t].params[k].min, OURS[t].params[k].max]
  assert.deepEqual(r('gain', 'db'), [-24, 24])
  assert.deepEqual(r('normalize', 'peak'), [-24, 0])
  assert.equal(EDIT.normalize.params.peak.default, -1)
  assert.deepEqual(r('fadeIn', 'length'), [0.005, 5])
  assert.equal(EDIT.fadeOut.params.length.default, 0.05)
  assert.deepEqual(EDIT.fadeIn.params.shape.options.map(([v]) => v), ['linear', 'smooth', 'fast'])
  assert.deepEqual(r('trim', 'threshold'), [-80, -20])
  assert.equal(EDIT.trim.params.threshold.default, -50)
  assert.equal(EDIT.trim.params.pad.default, 0.01)
  assert.deepEqual(r('insertSilence', 'length'), [0.01, 5])
  assert.deepEqual(r('repeat', 'times'), [2, 16])
  assert.deepEqual(r('repeat', 'gap'), [0, 2])
  assert.deepEqual(r('speed', 'rate'), [0.25, 4])
  assert.deepEqual(r('pitch', 'semitones'), [-24, 24])
  assert.equal(TIME.pitch.params.keepLength.default, true)
  assert.deepEqual(r('stretch', 'factor'), [0.25, 4])
})

// --- Level ---------------------------------------------------------------------------

test('gain scales by the dB asked for; on a part, only the part changes', () => {
  const x = sine(440, 1)
  for (const g of [6, -24, 24]) {
    const y = runOp(x, 'gain', { db: g })
    const k = 10 ** (g / 20)
    for (let i = 0; i < x.length; i += 97) close(y[i], x[i] * k, 1e-6 * Math.max(1, k), `gain ${g} at ${i}`)
  }
  const a = Math.round(0.3 * SR)
  const b = Math.round(0.6 * SR)
  const y = runOp(x, 'gain', { db: -12 }, 0.3, 0.6)
  assert.equal(y.length, x.length)
  sameRange(y, 0, x, 0, a, 'before the part')
  sameRange(y, b, x, b, x.length - b, 'after the part')
  for (let i = a + XF; i < b - XF; i += 13) close(y[i], x[i] * 10 ** (-12 / 20), 1e-6, `inside at ${i}`)
})

test('normalize puts the peak on the target; on a part, that part\'s own peak', () => {
  const x = sine(440, 1, 0.3)
  close(peakOf(runOp(x, 'normalize')), 10 ** (-1 / 20), 1e-4, 'default -1 dB')
  close(peakOf(runOp(x, 'normalize', { peak: -12 })), 10 ** (-12 / 20), 1e-4, '-12 dB')
  close(peakOf(runOp(x, 'normalize', { peak: 0 })), 1, 1e-4, '0 dB')
  // Quiet first half, loud second half: lift only the quiet half's own peak.
  const y0 = sine(440, 1, 0.8)
  for (let i = 0; i < SR / 2; i++) y0[i] *= 0.1
  const y = runOp(y0, 'normalize', { peak: -6 }, 0.1, 0.4)
  const a = Math.round(0.1 * SR)
  const b = Math.round(0.4 * SR)
  close(peakOf(y, a + XF, b - XF), 10 ** (-6 / 20), 2e-3, 'the part')
  sameRange(y, 0, y0, 0, a, 'before')
  sameRange(y, b, y0, b, y0.length - b, 'after')
  // Silence stays silence.
  assert.ok(runOp(new Float32Array(1000), 'normalize').every((v) => v === 0))
})

test('fade in: silent at the start, the chosen curve, untouched after', () => {
  const x = sine(220, 1)
  const L = Math.round(0.1 * SR)
  const mids = { linear: 0.5, smooth: 0.5, fast: 0.875 }
  for (const [shape, mid] of Object.entries(mids)) {
    const y = runOp(x, 'fadeIn', { length: 0.1, shape })
    assert.equal(y.length, x.length)
    assert.equal(y[0], 0)
    const i = L / 2 + 25 // a sample near the middle that is not near zero
    close(y[i] / x[i], { linear: (i / L), smooth: 0.5 - 0.5 * Math.cos((Math.PI * i) / L), fast: 1 - (1 - i / L) ** 3 }[shape], 1e-5, shape)
    close({ linear: 0.5, smooth: 0.5, fast: 0.875 }[shape], mid, 0, shape)
    sameRange(y, L, x, L, x.length - L, `${shape}: after the fade`)
  }
  // 'fast' rises sooner than 'smooth', which starts gentler than 'linear'.
  const at = Math.round(L * 0.2)
  const g = (shape) => Math.abs(runOp(x, 'fadeIn', { length: 0.1, shape })[at] / x[at])
  assert.ok(g('fast') > g('linear') && g('linear') > g('smooth'))
})

test('fade in on a part: silent at the part\'s start, full at its end, the rest untouched', () => {
  const x = sine(220, 1)
  const a = Math.round(0.2 * SR)
  const b = Math.round(0.5 * SR)
  const y = runOp(x, 'fadeIn', { length: 0.01, shape: 'linear' }, 0.2, 0.5) // length is ignored with a part
  assert.equal(y[a], 0)
  const m = a + Math.round((b - a) * 0.75) + 7
  close(y[m] / x[m], (m - a) / (b - a), 1e-5, 'ramp spans the part')
  sameRange(y, 0, x, 0, a, 'before')
  sameRange(y, b, x, b, x.length - b, 'after')
  // A part covering the whole sound fades over the whole sound.
  const w = runOp(x, 'fadeIn', { shape: 'linear' }, 0, 1)
  const q = Math.round(0.5 * SR) + 11
  close(w[q] / x[q], q / x.length, 1e-5, 'whole-sound part')
})

test('fade out: silent at the end, the chosen curve, untouched before; and on a part', () => {
  const x = sine(220, 1)
  const n = x.length
  const L = Math.round(0.2 * SR)
  for (const shape of ['linear', 'smooth', 'fast']) {
    const y = runOp(x, 'fadeOut', { length: 0.2, shape })
    assert.equal(Math.abs(y[n - 1]), 0, shape)
    sameRange(y, 0, x, 0, n - L, `${shape}: before the fade`)
  }
  // 'fast' drops sooner than 'linear'.
  const at = n - L + Math.round(L * 0.25)
  const g = (shape) => Math.abs(runOp(x, 'fadeOut', { length: 0.2, shape })[at] / x[at])
  assert.ok(g('fast') < g('linear') && g('linear') < g('smooth'))
  const a = Math.round(0.3 * SR)
  const b = Math.round(0.6 * SR)
  const y = runOp(x, 'fadeOut', { shape: 'linear' }, 0.3, 0.6)
  assert.equal(Math.abs(y[b - 1]), 0)
  const m = a + Math.round((b - a) * 0.25) + 5
  close(y[m] / x[m], 1 - (m - a + 1) / (b - a), 1e-5, 'ramp spans the part')
  sameRange(y, 0, x, 0, a, 'before')
  sameRange(y, b, x, b, n - b, 'after')
})

// --- Edit ----------------------------------------------------------------------------

test('trim with a part keeps exactly that part (2 ms in and 5 ms out against clicks)', () => {
  const x = sine(330, 1)
  const a = Math.round(0.25 * SR)
  const b = Math.round(0.75 * SR)
  const y = runOp(x, 'trim', {}, 0.25, 0.75)
  assert.equal(y.length, b - a)
  sameRange(y, Math.round(0.002 * SR), x, a + Math.round(0.002 * SR), b - a - Math.round(0.002 * SR) - XF, 'kept audio')
  assert.ok(Math.abs(y[0]) < 1e-3 && Math.abs(y[y.length - 1]) < 1e-3, 'ends ramp to silence')
  // From the start: no ramp is needed at the front.
  const s = runOp(x, 'trim', {}, 0, 0.5)
  sameRange(s, 0, x, 0, s.length - XF, 'from the start')
  // A whole-sound part keeps everything; a part under 2 samples leaves it alone.
  assert.deepEqual(runOp(x, 'trim', {}, 0, 1), x)
  assert.deepEqual(runOp(x, 'trim', {}, 0.5, 0.5), x)
})

test('trim without a part cuts the quiet ends, keeping the padding', () => {
  const pre = Math.round(0.2 * SR)
  const tone = sine(440, 0.5)
  const x = new Float32Array(pre + tone.length + Math.round(0.3 * SR))
  x.set(tone, pre)
  // A -60 dB hiss under everything sits below the -50 dB line.
  const r = lcg(9)
  for (let i = 0; i < x.length; i++) x[i] += 0.001 * r()
  const y = runOp(x, 'trim')
  // The tone starts at sin(0) = 0 and ends just under zero: the first and last loud
  // samples sit a sample or so inside it.
  close(y.length, tone.length + 2 * Math.round(0.01 * SR), 6, 'length = tone + 10 ms each side')
  const y2 = runOp(x, 'trim', { pad: 0 })
  close(y2.length, tone.length, 6, 'no padding')
  const y3 = runOp(x, 'trim', { threshold: -80 }) // the hiss now counts as sound
  assert.ok(y3.length > x.length - 10)
  // All quiet: nothing to trim against, unchanged.
  assert.deepEqual(runOp(new Float32Array(500), 'trim'), new Float32Array(500))
})

test('cut removes exactly the part, joins without a click, keeps the next attack', () => {
  const x = sine(440, 1)
  const n = x.length
  assert.deepEqual(runOp(x, 'cut'), x, 'no part: unchanged copy')
  assert.notEqual(runOp(x, 'cut'), x)
  const a = Math.round(0.3 * SR)
  const b = Math.round(0.6 * SR)
  const y = runOp(x, 'cut', {}, 0.3, 0.6)
  assert.equal(y.length, n - (b - a))
  sameRange(y, 0, x, 0, a - XF, 'before the join')
  sameRange(y, a, x, b, n - b, 'after the join (starts exactly as it did)')
  assert.ok(maxStep(y) <= maxStep(x) * 1.6, `no click at the join (${maxStep(y)} vs ${maxStep(x)})`)
  // A hit right after the cut keeps its attack.
  const h = hits([0.5], 1)
  const hc = runOp(h, 'cut', {}, 0.2, 0.5)
  sameRange(hc, Math.round(0.2 * SR), h, Math.round(0.5 * SR), 2000, 'attack after the cut')
  // Cut everything: nothing left. Cut to the end: ends on the old ending.
  assert.equal(runOp(x, 'cut', {}, 0, 1).length, 0)
  assert.equal(runOp(x, 'cut', {}, 0.5, 1).length, Math.round(0.5 * SR))
  assert.equal(runOp(x, 'cut', {}, 0.5).length, Math.round(0.5 * SR), 'from only: to the end')
})

// A 0.5-peak, 20 ms noise click at 0.40-0.42 s in a second of silence.
function clickInSilence() {
  const x = new Float32Array(SR)
  const r = lcg(3)
  for (let i = Math.round(0.4 * SR); i < Math.round(0.42 * SR); i++) x[i] = r()
  const pk = peakOf(x)
  for (let i = 0; i < x.length; i++) x[i] *= 0.5 / pk
  return x
}

test('cut never keeps any of what it removes: a click cut out exactly is gone', () => {
  const x = clickInSilence()
  const a = Math.round(0.4 * SR)
  const b = Math.round(0.42 * SR)
  const y = runOp(x, 'cut', {}, 0.4, 0.42)
  assert.equal(y.length, x.length - (b - a), 'length exact')
  assert.ok(peakOf(y) < 0.001, `left over: peak ${peakOf(y)}`)
  // In running audio too: cutting a click out of a held tone gives exactly what
  // cutting the same part of the tone alone gives, and the join does not click.
  const t = sine(437, 1, 0.55)
  const tc = Float32Array.from(t)
  for (let i = a; i < b; i++) tc[i] += x[i]
  const yt = runOp(tc, 'cut', {}, 0.4, 0.42)
  assert.deepEqual(yt, runOp(t, 'cut', {}, 0.4, 0.42), 'nothing from inside the cut is heard')
  assert.ok(maxStep(yt) <= maxStep(t) * 1.5, `join: ${maxStep(yt)} vs ${maxStep(t)}`)
  sameRange(yt, 0, t, 0, a - XF, 'before the join')
  sameRange(yt, a + XF, t, b + XF, t.length - b - XF, 'after the join')
  // Cutting off the start or the end of a held tone: it starts from, or ends in, silence.
  const head = runOp(t, 'cut', {}, 0, 0.4)
  const tail = runOp(t, 'cut', {}, 0.6, 1)
  assert.ok(Math.abs(head[0]) < 0.01 && Math.abs(tail[tail.length - 1]) < 0.01, 'clean new start and end')
  assert.ok(maxStep(head) <= maxStep(t) * 1.5 && maxStep(tail) <= maxStep(t) * 1.5)
})

test('Mute part: a selected click is fully silent, the audio around it eases out and back in', () => {
  const x = clickInSilence()
  const a = Math.round(0.4 * SR)
  const b = Math.round(0.42 * SR)
  const y = runOp(x, 'silence', {}, 0.4, 0.42)
  assert.equal(y.length, x.length)
  for (let i = a; i < b; i++) assert.equal(y[i], 0, `sample ${i} in the part`)
  assert.ok(peakOf(y) < 0.001, `left over: peak ${peakOf(y)}`)
  // In a held tone cut mid-wave: silent inside, eased outside, no click, the rest untouched.
  const t = sine(437, 1, 0.55)
  const m = runOp(t, 'silence', {}, 0.4, 0.42)
  for (let i = a; i < b; i++) assert.equal(m[i], 0, `tone sample ${i} in the part`)
  assert.ok(maxStep(m) <= maxStep(t) * 1.5, `edges: ${maxStep(m)} vs ${maxStep(t)}`)
  sameRange(m, 0, t, 0, a - XF, 'before')
  sameRange(m, b + XF, t, b + XF, t.length - b - XF, 'after')
})

test('fades on a part in the middle do not click at either edge; whole-sound fades are as they were', () => {
  // 437 Hz, so 0.6 s and 1.1 s are not zero crossings.
  const x = sine(437, 1.5, 0.55)
  const nat = maxStep(x)
  const near = (t) => [Math.round((t - 0.005) * SR), Math.round((t + 0.005) * SR)]
  for (const type of ['fadeIn', 'fadeOut']) {
    for (const shape of ['linear', 'smooth', 'fast']) {
      const y = runOp(x, type, { shape }, 0.6, 1.1)
      for (const t of [0.6, 1.1]) {
        const [a, b] = near(t)
        assert.ok(maxStep(y, a, b) <= 1.5 * nat, `${type} ${shape} at ${t} s: step ${maxStep(y, a, b).toFixed(4)} vs ${nat.toFixed(4)}`)
      }
      // Untouched outside the part and its 5 ms (XF samples) of easing.
      const pa = Math.round(0.6 * SR) - XF
      const pb = Math.round(1.1 * SR) + XF
      sameRange(y, 0, x, 0, pa, `${type} ${shape}: before`)
      sameRange(y, pb, x, pb, x.length - pb, `${type} ${shape}: after`)
    }
  }
  // Without a part: exactly the curve over the first or last `length` seconds.
  const L = Math.round(0.2 * SR)
  const fi = runOp(x, 'fadeIn', { length: 0.2, shape: 'linear' })
  const fo = runOp(x, 'fadeOut', { length: 0.2, shape: 'linear' })
  for (let i = 0; i < L; i++) {
    assert.equal(fi[i], Math.fround(x[i] * (i / L)))
    assert.equal(fo[x.length - L + i], Math.fround(x[x.length - L + i] * (1 - (i + 1) / L)))
  }
  sameRange(fi, L, x, L, x.length - L, 'fade in: after')
  sameRange(fo, 0, x, 0, x.length - L, 'fade out: before')
})

test('silence mutes the part, keeps the length and everything else', () => {
  const x = sine(440, 1)
  const a = Math.round(0.4 * SR)
  const b = Math.round(0.7 * SR)
  const y = runOp(x, 'silence', {}, 0.4, 0.7)
  assert.equal(y.length, x.length)
  for (let i = a + XF; i < b - XF; i++) assert.equal(y[i], 0)
  sameRange(y, 0, x, 0, a, 'before')
  sameRange(y, b, x, b, x.length - b, 'after')
  assert.ok(maxStep(y) <= maxStep(x) * 1.2, 'eases in and out of the silence')
})

test('insert silence adds exactly that much at the part\'s start, nothing else moves', () => {
  const x = sine(440, 1)
  const n = x.length
  const a = Math.round(0.4 * SR)
  const L = Math.round(0.25 * SR)
  const y = runOp(x, 'insertSilence', { length: 0.25 }, 0.4, 0.6)
  assert.equal(y.length, n + L)
  sameRange(y, 0, x, 0, a, 'before')
  sameRange(y, a + L, x, a, n - a, 'after')
  for (let i = a + XF; i < a + L - XF; i++) assert.equal(y[i], 0)
  assert.ok(maxStep(y) <= maxStep(x) * 1.2, 'rings out and leads in without a click')
  // No part: at the start, the sound untouched after it.
  const s = runOp(x, 'insertSilence', { length: 0.1 })
  const L2 = Math.round(0.1 * SR)
  assert.equal(s.length, n + L2)
  for (let i = 0; i < L2; i++) assert.equal(s[i], 0)
  sameRange(s, L2, x, 0, n, 'sound after the pause')
  // A point (from = to) works too.
  assert.equal(runOp(x, 'insertSilence', { length: 0.1 }, 0.5, 0.5).length, n + L2)
})

test('reverse plays it backwards; on a part, only the part', () => {
  const x = noise(0.5, 0.5)
  const n = x.length
  const y = runOp(x, 'reverse')
  for (let i = 0; i < n; i++) if (y[i] !== x[n - 1 - i]) assert.fail(`sample ${i}`)
  const a = Math.round(0.1 * SR)
  const b = Math.round(0.3 * SR)
  const p = runOp(x, 'reverse', {}, 0.1, 0.3)
  sameRange(p, 0, x, 0, a, 'before')
  sameRange(p, b, x, b, n - b, 'after')
  for (let i = XF; i < b - a - XF; i++) if (p[a + i] !== x[b - 1 - i]) assert.fail(`part sample ${i}`)
})

test('repeat: exact copies, exact gaps, exact length; on a part the rest is untouched', () => {
  const x = panNote('Eb5', 0.4)
  const n = x.length
  const G = Math.round(0.1 * SR)
  const y = runOp(x, 'repeat', { times: 3, gap: 0.1 })
  assert.equal(y.length, 3 * n + 2 * G)
  for (let k = 0; k < 3; k++) sameRange(y, k * (n + G), x, 0, n, `copy ${k + 1}`)
  for (let k = 0; k < 2; k++) for (let i = 0; i < G; i++) assert.equal(y[k * (n + G) + n + i], 0)
  // Back to back.
  const z = runOp(x, 'repeat', { times: 4 })
  assert.equal(z.length, 4 * n)
  // A part of a held tone, back to back: every copy starts exactly as the part does,
  // the joins do not click and the audio after the part is unchanged.
  const t = sine(440, 1)
  const a = Math.round(0.2 * SR)
  const b = Math.round(0.4 * SR) + 37
  const L = b - a
  const r = runOp(t, 'repeat', { times: 3 }, 0.2, b / SR)
  assert.equal(r.length, t.length + 2 * L)
  sameRange(r, 0, t, 0, a, 'before the part')
  for (let k = 0; k < 3; k++) sameRange(r, a + k * L, t, a, L - XF, `copy ${k + 1} start`)
  sameRange(r, a + 3 * L, t, b, t.length - b, 'after the part')
  assert.ok(maxStep(r) <= maxStep(t) * 1.6, 'no clicks at the joins')
  // With a gap, the part rings out and leads back in: still no click, rest untouched.
  const g = runOp(t, 'repeat', { times: 2, gap: 0.05 }, 0.2, b / SR)
  assert.equal(g.length, t.length + L + Math.round(0.05 * SR))
  assert.ok(maxStep(g) <= maxStep(t) * 1.2, 'no clicks around the gap')
  sameRange(g, g.length - (t.length - b), t, b, t.length - b, 'after the part')
})

// --- Pitch and time ----------------------------------------------------------------

test('speed: length / rate and pitch x rate, on a sine and a steel pan note', () => {
  const x = sine(440, 1)
  for (const rate of [0.25, 0.5, 1.5, 2, 4]) {
    const y = runOp(x, 'speed', { rate })
    assert.equal(y.length, Math.round(x.length / rate), `length at ${rate}`)
    within(pitchOf(y, Math.floor(y.length / 2) - 2500, 5000, 60, 5000), 440 * rate, 0.2, `pitch at ${rate}`)
  }
  const pan = panNote()
  const want = 466.16
  within(pitchOf(pan, Math.round(0.15 * SR)), want, 0.5, 'the pan note itself')
  for (const rate of [0.5, 1.5]) {
    const y = runOp(pan, 'speed', { rate })
    within(y.length, pan.length / rate, 0.01, 'pan length')
    within(pitchOf(y, Math.round((0.15 / rate) * SR)), want * rate, 1, `pan pitch at ${rate}`)
  }
  assert.deepEqual(runOp(x, 'speed', { rate: 1 }), x)
})

test('speed is band-limited: nothing folds back, no images', () => {
  // 15 kHz played twice as fast would be 30 kHz, above what 44.1 kHz can hold: it must vanish, not alias to 14.1 kHz.
  const hf = sine(15000, 0.5)
  const up = runOp(hf, 'speed', { rate: 2 })
  assert.ok(db(rms(up, 300, up.length - 300) / rms(hf)) < -60, 'no alias when speeding up')
  // Half speed: 15 kHz becomes 7.5 kHz; the mirror image at 14.55 kHz must be gone.
  const down = runOp(hf, 'speed', { rate: 0.5 })
  const want = toneLevel(down, 7500, 2000, 40000)
  const image = toneLevel(down, (SR - 15000) / 2, 2000, 40000)
  within(want, 0.5, 2, 'the wanted 7.5 kHz')
  assert.ok(db(image / want) < -60, `image at ${db(image / want).toFixed(1)} dB`)
  // The pass band is flat to 16 kHz.
  const top = sine(16000, 0.5)
  within(rms(runOp(top, 'speed', { rate: 1.01 }), 500, 20000), rms(top, 500, 20000), 3, '16 kHz passes')
})

test('pitch keeping length: within 1% on a sine and a steel pan note, same length, same level', () => {
  const x = sine(440, 1)
  for (const st of [-24, -12, -5, 7, 12, 24]) {
    const y = runOp(x, 'pitch', { semitones: st })
    assert.equal(y.length, x.length, `length at ${st}`)
    within(pitchOf(y, 20000), 440 * 2 ** (st / 12), 1, `pitch at ${st}`)
    assert.ok(Math.abs(db(rms(y, 4000, 40000) / rms(x, 4000, 40000))) < 1.5, `level at ${st}`)
  }
  const pan = panNote()
  for (const st of [-7, 5, 12]) {
    const y = runOp(pan, 'pitch', { semitones: st })
    assert.equal(y.length, pan.length)
    within(pitchOf(y, Math.round(0.15 * SR)), 466.16 * 2 ** (st / 12), 1, `pan pitch at ${st}`)
  }
  assert.deepEqual(runOp(x, 'pitch', { semitones: 0 }), x)
})

test('pitch without keeping length resamples like speed', () => {
  const x = sine(440, 1)
  for (const st of [-12, 7]) {
    const r = 2 ** (st / 12)
    const y = runOp(x, 'pitch', { semitones: st, keepLength: false })
    assert.equal(y.length, Math.round(x.length / r))
    within(pitchOf(y, Math.floor(y.length / 2) - 2048), 440 * r, 0.5, `pitch at ${st}`)
    assert.deepEqual(y, runOp(x, 'speed', { rate: r }))
  }
})

test('stretch: length x factor, pitch and level kept, on a sine and a steel pan note', () => {
  const x = sine(440, 1)
  for (const factor of [0.25, 0.5, 0.8, 1.5, 2, 4]) {
    const y = runOp(x, 'stretch', { factor })
    assert.equal(y.length, Math.round(x.length * factor), `length at ${factor}`)
    within(pitchOf(y, Math.floor(y.length / 2) - 2048), 440, 1, `pitch at ${factor}`)
    assert.ok(Math.abs(db(rms(y, 3000, y.length - 3000) / rms(x))) < 1, `level at ${factor}`)
  }
  const pan = panNote()
  for (const factor of [0.5, 2, 3]) {
    const y = runOp(pan, 'stretch', { factor })
    within(y.length, pan.length * factor, 0.01, 'pan length')
    within(pitchOf(y, Math.round(0.15 * factor * SR)), 466.16, 1, `pan pitch at ${factor}`)
  }
  assert.deepEqual(runOp(x, 'stretch', { factor: 1 }), x)
})

test('stretch keeps attacks crisp: on time, sharp, once, with nothing ahead of them', () => {
  const on = [0.1, 0.35, 0.6, 0.85]
  const x = hits(on, 1.1)
  // The attack finder sees each hit once, within a millisecond.
  const found = findAttacks(x, SR)
  assert.equal(found.length, 4)
  found.forEach((s, i) => close(s / SR, on[i], 0.001, `attack ${i + 1} found`))
  // With a quiet hum under the hits, measured on the top end (second difference) so the hum drops out.
  const hum = hits(on, 1.1)
  for (let i = 0; i < hum.length; i++) hum[i] += 0.2 * Math.sin((2 * Math.PI * 220 * i) / SR)
  const ms = (k) => Math.round((k * SR) / 1000)
  const top = (s) => {
    const y = new Float32Array(s.length)
    for (let i = 2; i < y.length; i++) y[i] = s[i] - 2 * s[i - 1] + s[i - 2]
    return y
  }
  // Where an attack near o starts (10% of its peak) and how long it takes to reach 90%.
  const rise = (y, o) => {
    const pk = peakOf(y, o - ms(5), o + ms(10))
    let i10 = -1
    for (let i = o - ms(5); i < o + ms(10); i++) {
      if (i10 < 0 && Math.abs(y[i]) > 0.1 * pk) i10 = i
      if (i10 >= 0 && Math.abs(y[i]) >= 0.9 * pk) return { pk, start: i10, rise: i - i10 }
    }
    return { pk, start: i10, rise: Infinity }
  }
  for (const [src, label] of [[x, 'hits'], [hum, 'hits over a hum']]) {
    const inTop = top(src)
    for (const factor of [2, 4, 0.5]) {
      const y0 = runOp(src, 'stretch', { factor })
      const y = top(y0)
      for (const t of on) {
        const o = Math.round(t * factor * SR)
        const got = rise(y, o)
        const was = rise(inTop, Math.round(t * SR))
        // Nothing ahead of the attack: the 40 ms before it stay 40 dB down (a plain phase vocoder smears it there).
        const pre = peakOf(y, o - ms(40), o - ms(3))
        assert.ok(db(pre / got.pk) < -40, `${label} x${factor} at ${t}: ${db(pre / got.pk).toFixed(1)} dB ahead of the attack`)
        // On time, as sharp as it went in, as loud.
        assert.ok(Math.abs(got.start - o) <= ms(3), `${label} x${factor} at ${t}: attack ${((got.start - o) / ms(1)).toFixed(1)} ms off`)
        assert.ok(got.rise <= was.rise + ms(0.25), `${label} x${factor} at ${t}: rise ${got.rise} samples, was ${was.rise}`)
        assert.ok(Math.abs(db(got.pk / was.pk)) < 1, `${label} x${factor} at ${t}: attack level ${db(got.pk / was.pk).toFixed(1)} dB`)
      }
      // Once: the stretched hits are found again, one each.
      if (src === x) assert.equal(findAttacks(y0, SR).length, 4, `x${factor}: one attack per hit`)
    }
  }
  // Most game sounds start on their hit: it comes out untouched.
  const h0 = hits([0], 0.4)
  for (const factor of [0.5, 2, 4]) {
    const y = runOp(h0, 'stretch', { factor })
    for (let i = 0; i < ms(3); i++) close(y[i], h0[i], 1e-4, `hit at 0, x${factor}, sample ${i}`)
  }
  // A hit 30 ms into a hum, stretched: still on time with nothing ahead of it.
  const h30 = hits([0.03], 0.5)
  for (let i = 0; i < h30.length; i++) h30[i] += 0.2 * Math.sin((2 * Math.PI * 220 * i) / SR)
  for (const factor of [2, 4]) {
    const y = top(runOp(h30, 'stretch', { factor }))
    const o = Math.round(0.03 * factor * SR)
    const got = rise(y, o)
    assert.ok(Math.abs(got.start - o) <= ms(3), `30 ms hit x${factor}: ${((got.start - o) / ms(1)).toFixed(1)} ms off`)
    assert.ok(db(peakOf(y, o - ms(40), o - ms(3)) / got.pk) < -40, `30 ms hit x${factor}: something ahead of it`)
  }
})

test('a time effect on a part: the rest is untouched apart from the 5 ms joins', () => {
  const x = sine(440, 1)
  const n = x.length
  const a = Math.round(0.3 * SR)
  const b = Math.round(0.5 * SR)
  for (const [type, params, len] of [
    ['stretch', { factor: 2 }, n + (b - a)],
    ['speed', { rate: 2 }, n - (b - a) / 2],
    ['pitch', { semitones: 5 }, n],
    ['pitch', { semitones: 12, keepLength: false }, n - (b - a) / 2],
  ]) {
    const y = runOp(x, type, params, 0.3, 0.5)
    const joins = y.length === n ? 0 : 2 * XF // region.js overlaps each join by 5 ms when the length changes
    assert.equal(y.length, len - joins, `${type} length`)
    sameRange(y, 0, x, 0, a - XF, `${type}: before the part`)
    const tail = n - b - XF
    sameRange(y, y.length - tail, x, n - tail, tail, `${type}: after the part`)
  }
})

// --- robustness -----------------------------------------------------------------------

test('no NaN, no mutation: silence, DC, full-scale noise, one sample, empty; with and without a part', () => {
  const inputs = {
    silence: new Float32Array(Math.round(0.3 * SR)),
    dc: new Float32Array(Math.round(0.3 * SR)).fill(0.5),
    noise: noise(0.3, 1),
    clipped: noise(0.3, 1).map((v) => (v > 0 ? 1 : -1)),
    one: Float32Array.of(0.7),
    two: Float32Array.of(0.7, -0.7),
    empty: new Float32Array(0),
  }
  const extremes = {
    gain: [{ db: 24 }, { db: -24 }],
    normalize: [{ peak: 0 }, { peak: -24 }],
    fadeIn: [{ length: 5, shape: 'fast' }, { length: 0.005, shape: 'linear' }],
    fadeOut: [{ length: 5, shape: 'fast' }, { length: 0.005, shape: 'smooth' }],
    trim: [{ threshold: -80, pad: 0.5 }, { threshold: -20, pad: 0 }],
    cut: [{}],
    silence: [{}],
    insertSilence: [{ length: 5 }, { length: 0.01 }],
    reverse: [{}],
    repeat: [{ times: 16, gap: 2 }, { times: 2, gap: 0 }],
    speed: [{ rate: 0.25 }, { rate: 4 }],
    pitch: [{ semitones: 24 }, { semitones: -24 }, { semitones: 24, keepLength: false }, { semitones: -24, keepLength: false }],
    stretch: [{ factor: 4 }, { factor: 0.25 }],
  }
  const regions = [[undefined, undefined], [0.05, 0.2], [0, 10], [0.1, undefined], [0.2, 0.2], [5, 6]]
  for (const type of NAMES) {
    for (const [iname, x] of Object.entries(inputs)) {
      for (const params of extremes[type]) {
        for (const [from, to] of regions) {
          const before = Float32Array.from(x)
          const y = runOp(x, type, params, from, to)
          const where = `${type} ${JSON.stringify(params)} on ${iname}, part ${from}..${to}`
          assert.ok(y instanceof Float32Array, `${where}: not audio`)
          assert.notEqual(y, x, `${where}: returned its input`)
          for (let i = 0; i < y.length; i++) if (!Number.isFinite(y[i])) assert.fail(`${where}: ${y[i]} at ${i}`)
          assert.deepEqual(x, before, `${where}: changed its input`)
          if (iname === 'silence') assert.ok(y.every((v) => v === 0), `${where}: silence in, sound out`)
        }
      }
    }
  }
})

test('deterministic: the same input always gives the same samples', () => {
  const x = new Float32Array(Math.round(1.2 * SR))
  const r = lcg(11)
  for (let i = 0; i < x.length; i++) x[i] = 0.3 * Math.sin((2 * Math.PI * 310 * i) / SR) + 0.1 * r()
  x.set(hits([0.4], 0.2), Math.round(0.5 * SR))
  const params = { gain: { db: 5 }, fadeIn: { length: 0.3 }, fadeOut: { length: 0.3 }, insertSilence: { length: 0.2 }, repeat: { times: 3, gap: 0.05 }, speed: { rate: 1.37 }, pitch: { semitones: 7 }, stretch: { factor: 1.7 } }
  for (const type of NAMES) {
    for (const [from, to] of [[undefined, undefined], [0.2, 0.7]]) {
      const a = runOp(x, type, params[type] || {}, from, to)
      runOp(noise(0.2), 'speed', { rate: 3.3 }) // other work in between (kernel caches)
      runOp(noise(0.2), 'stretch', { factor: 0.6 })
      const b = runOp(Float32Array.from(x), type, params[type] || {}, from, to)
      assert.deepEqual(a, b, `${type} ${from}..${to}`)
    }
  }
})

// The contract's budget is 300 ms per op on a 10 s sound (pitch and stretch 800 ms)
// in Node 24; the test allows twice that, so a machine busy with other work (a
// second test run, a build) does not turn it red. The timings are printed.
test('fast enough: a 10 s sound in under 300 ms per op, pitch and stretch under 800 ms (2x allowed when busy)', () => {
  const x = new Float32Array(10 * SR)
  const r = lcg(3)
  for (let i = 0; i < x.length; i++) x[i] = 0.3 * Math.sin((2 * Math.PI * 330 * i) / SR) + 0.05 * r()
  for (let t = 0.2; t < 9.9; t += 0.4) {
    const a = Math.round(t * SR)
    for (let i = 0; i < 4000; i++) x[a + i] += 0.5 * Math.exp(-i / 600) * r()
  }
  const cases = [
    ['gain', { db: 6 }], ['normalize', {}], ['fadeIn', { length: 5 }], ['fadeOut', { length: 5 }], ['trim', {}],
    ['cut', {}, 2, 5], ['silence', {}, 2, 5], ['insertSilence', { length: 5 }, 3, 3], ['reverse', {}],
    ['repeat', { times: 16, gap: 2 }], ['repeat', { times: 16 }, 1, 9],
    ['speed', { rate: 0.25 }], ['speed', { rate: 4 }], ['speed', { rate: 1.37 }],
    ['pitch', { semitones: 24 }], ['pitch', { semitones: -24 }], ['pitch', { semitones: 7 }], ['pitch', { semitones: 5 }, 2, 6],
    ['pitch', { semitones: -24, keepLength: false }], ['pitch', { semitones: 24, keepLength: false }],
    ['stretch', { factor: 4 }], ['stretch', { factor: 0.25 }], ['stretch', { factor: 2 }], ['stretch', { factor: 3 }, 2, 6],
  ]
  const report = []
  for (const [type, params, from, to] of cases) {
    let best = Infinity
    for (let k = 0; k < 2; k++) {
      const t0 = performance.now()
      runOp(x, type, params, from, to)
      best = Math.min(best, performance.now() - t0)
    }
    const limit = type === 'pitch' || type === 'stretch' ? 1600 : 600
    report.push(`${type} ${JSON.stringify(params)} ${best.toFixed(0)} ms`)
    assert.ok(best <= limit, `${type} ${JSON.stringify(params)} took ${best.toFixed(0)} ms (limit ${limit})`)
  }
  console.log(`    10 s sound, best of 2: ${report.join(' · ')}`)
})

// --- the real registry -----------------------------------------------------------

test('kit/fx/index.js runs these ops exactly as above, and describes them', async () => {
  const fx = await import('../fx/index.js')
  for (const t of NAMES) assert.equal(fx.OPS[t], OURS[t], `${t} is in the registry`)
  for (const g of ['Level', 'Edit', 'Pitch & time']) assert.ok(fx.GROUPS.includes(g))
  const x = sine(440, 0.6)
  x.set(hits([0.1], 0.2), Math.round(0.3 * SR))
  const params = { gain: { db: -6 }, insertSilence: { length: 0.1 }, repeat: { times: 3, gap: 0.02 }, speed: { rate: 0.8 }, pitch: { semitones: -3 }, stretch: { factor: 1.6 } }
  for (const t of NAMES) {
    for (const [from, to] of [[undefined, undefined], [0.1, 0.4]]) {
      const op = { id: 'o_1', type: t, on: true, params: params[t] || {} }
      if (from !== undefined) Object.assign(op, { from, to })
      assert.deepEqual(fx.applyOp(x, SR, op), runOp(x, t, params[t] || {}, from, to), `${t} ${from}..${to}`)
    }
  }
  assert.deepEqual(fx.defaults('fadeIn'), { length: 0.05, shape: 'smooth' })
  assert.deepEqual(fx.defaults('pitch'), { semitones: 0, keepLength: true })
  assert.equal(fx.describe({ type: 'gain', params: { db: 6 } }), 'Volume · Change 6 dB')
  assert.equal(fx.describe({ type: 'pitch', params: { semitones: 7 } }), 'Pitch · Semitones 7')
  assert.equal(fx.describe({ type: 'cut', from: 0.2, to: 0.5 }), 'Cut · 0.20–0.50 s')
  // Out-of-range values are held to the schema, never passed through.
  assert.equal(fx.applyOp(x, SR, { type: 'speed', params: { rate: 100 } }).length, Math.round(x.length / 4))
  // A chain: cut a part, fade the end, louder; a step switched off is skipped.
  const chain = [
    { id: 'a', type: 'cut', from: 0.1, to: 0.2, params: {} },
    { id: 'b', type: 'reverse', on: false, params: {} },
    { id: 'c', type: 'fadeOut', params: { length: 0.1 } },
    { id: 'd', type: 'gain', params: { db: 3 } },
  ]
  const out = fx.applyChain(x, SR, chain)
  assert.equal(out.length, x.length - Math.round(0.1 * SR))
  assert.equal(Math.abs(out[out.length - 1]), 0)
})

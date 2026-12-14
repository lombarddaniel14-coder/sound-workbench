// Applying an effect to a selected part of a sound (CONTRACT-2.md, "kit/fx").
//
// Pure: never mutates its input. Times are seconds, samples are mono Float32Array.
// Every join between untouched and processed audio is smoothed, so an edit never
// clicks:
//   * same length (most effects): the part blends from the original into the effect
//     over XFADE at its start and back at its end;
//   * same length with edges 'outside' (muting): the part is the effect's output in
//     full, and the untouched audio on each side eases to silence over XFADE right
//     outside the part, only where it would otherwise jump;
//   * 'tail' (reverb, echo): the effect hears the part with XFADE raised-cosine
//     edges and nothing else; the output is the original with the part faded out
//     under the same edges, plus the effect's output, which rings on over what
//     follows. No hole, no step where the part ends;
//   * different length (cut, speed, stretch...): the pieces overlap by XFADE at
//     each join and crossfade there, so the result is XFADE shorter per join.

export const XFADE = 0.005

// A join is clean when its jump is no bigger than this many times the biggest
// step the audio itself makes there; then nothing is changed.
export const JUMP_TOLERANCE = 1.5

const empty = () => new Float32Array(0)

/** Sample bounds of a region, or null when the region is the whole sound or empty. */
export function regionBounds(length, sampleRate, from, to) {
  if (from == null && to == null) return null
  const a = Math.max(0, Math.min(length, Math.round((Number(from) || 0) * sampleRate)))
  const b = Math.max(a, Math.min(length, to == null ? length : Math.round(Number(to) * sampleRate)))
  if (a === 0 && b === length) return null
  return [a, b]
}

/** Two pieces joined with an overlapping linear crossfade of up to `x` samples. */
export function join(left, right, x) {
  if (!left.length) return Float32Array.from(right)
  if (!right.length) return Float32Array.from(left)
  const o = Math.max(0, Math.min(x, left.length, right.length))
  const out = new Float32Array(left.length + right.length - o)
  out.set(left.subarray(0, left.length - o), 0)
  for (let i = 0; i < o; i++) {
    const t = (i + 0.5) / o
    out[left.length - o + i] = left[left.length - o + i] * (1 - t) + right[i] * t
  }
  out.set(right.subarray(o), left.length)
  return out
}

/** The biggest sample-to-sample step of x[a, b): how much the audio itself moves there. */
export function naturalStep(x, a, b) {
  let m = 0
  for (let i = Math.max(1, a + 1); i < b && i < x.length; i++) {
    const d = Math.abs(x[i] - x[i - 1])
    if (d > m) m = d
  }
  return m
}

const fall = (i, k) => 0.5 + 0.5 * Math.cos((Math.PI * (i + 0.5)) / k) // ~1 -> ~0 over k samples
const rise = (i, k) => 0.5 - 0.5 * Math.cos((Math.PI * (i + 0.5)) / k) // ~0 -> ~1 over k samples

/**
 * In place: the audio in out[end - x, end) eases down to silence (a raised cosine)
 * because silence, or a value near `meet`, follows at `end`. Left alone, bit for
 * bit, when the jump to `meet` is no bigger than `tolerance` times the audio's own
 * steps there. Returns true when it eased.
 */
export function easeOut(out, end, x, meet = 0, tolerance = JUMP_TOLERANCE) {
  const k = Math.min(x, end)
  if (k < 1 || end > out.length) return false
  const jump = Math.abs(out[end - 1] - meet)
  if (jump <= tolerance * naturalStep(out, end - k, end)) return false
  for (let i = 0; i < k; i++) out[end - k + i] *= fall(i, k)
  return true
}

/**
 * In place: the audio in out[start, start + x) eases up from silence because
 * silence, or a value near `meet`, comes before `start`. Left alone when the jump
 * is no bigger than `tolerance` times the audio's own steps there, so an attack
 * that starts from silence keeps its full punch. Returns true when it eased.
 */
export function easeIn(out, start, x, meet = 0, tolerance = JUMP_TOLERANCE) {
  const k = Math.min(x, out.length - start)
  if (k < 1 || start < 0) return false
  const jump = Math.abs(out[start] - meet)
  if (jump <= tolerance * naturalStep(out, start, start + k)) return false
  for (let i = 0; i < k; i++) out[start + i] *= rise(i, k)
  return true
}

/**
 * In place: two stretches of untouched audio meet at `at` in `out` (a cut closed
 * the gap). Nothing from between them is used. When the jump is no bigger than the
 * audio's own steps nothing changes; otherwise each side that is not already near
 * silence at the join eases to silence over up to x samples, so the length stays
 * exact and nothing clicks.
 */
export function smoothJoin(out, at, x) {
  if (at <= 0 || at >= out.length) {
    // A sound that now starts or ends here: it starts from, or ends in, silence.
    if (at <= 0) easeIn(out, 0, x)
    else easeOut(out, out.length, x)
    return
  }
  const kl = Math.min(x, at)
  const kr = Math.min(x, out.length - at)
  const natL = naturalStep(out, at - kl, at)
  const natR = naturalStep(out, at, at + kr)
  if (Math.abs(out[at - 1] - out[at]) <= JUMP_TOLERANCE * Math.max(natL, natR)) return
  // Half the tolerance each side: whatever is left unchanged on both sides together
  // is still no bigger a jump than the clean-join limit.
  easeOut(out, at, x, 0, JUMP_TOLERANCE / 2)
  easeIn(out, at, x, 0, JUMP_TOLERANCE / 2)
}

/**
 * Apply `fn(segment) -> Float32Array` to [from, to) of `samples` (whole sound when
 * both are omitted). `mode` is the op's `region`: 'replace' | 'tail' | 'keep'.
 * Options: edges 'inside' (default: same-length results blend over XFADE inside the
 * part) or 'outside' (the part is the effect's output in full; the audio around it
 * eases to silence right outside the part, where it would otherwise jump: muting).
 */
export function applyRegion(samples, sampleRate, mode, from, to, fn, { edges = 'inside' } = {}) {
  const bounds = regionBounds(samples.length, sampleRate, from, to)
  if (!bounds) return fn(Float32Array.from(samples))
  const [a, b] = bounds
  if (b - a < 2) return Float32Array.from(samples)
  const x = Math.max(1, Math.round(XFADE * sampleRate))
  const segLen = b - a

  if (mode === 'tail') return applyTail(samples, a, b, x, fn)

  const seg = samples.slice(a, b)
  const proc = fn(seg)
  if (mode === 'keep') return proc

  if (proc.length === segLen) {
    const out = Float32Array.from(samples)
    if (edges === 'outside') {
      out.set(proc, a)
      if (a > 0) easeOut(out, a, x, proc[0])
      if (b < samples.length) easeIn(out, b, x, proc[segLen - 1])
    } else {
      blendInPlace(out, a, proc, samples, x)
    }
    return out
  }
  return join(join(samples.subarray(0, a), proc, x), samples.subarray(b), x)
}

// 'tail' mode: the effect hears only the part, faded in and out over up to x samples
// where it meets untouched audio (a raised-cosine mask m), so its input never steps.
// Output = original * (1 - m) + effect(original * m), placed at the part's start; the
// effect's dry share replaces what the mask took out and its ring carries on past
// the part with nothing cut away.
function applyTail(samples, a, b, x, fn) {
  const n = samples.length
  const segLen = b - a
  const f = Math.min(x, Math.floor(segLen / 2))
  const fin = a > 0 ? f : 0
  const fout = b < n ? f : 0
  const mask = new Float32Array(segLen).fill(1)
  for (let i = 0; i < fin; i++) mask[i] = rise(i, fin)
  for (let i = 0; i < fout; i++) mask[segLen - 1 - i] = rise(i, fout)
  const masked = new Float32Array(segLen)
  for (let i = 0; i < segLen; i++) masked[i] = samples[a + i] * mask[i]
  const proc = fn(masked)
  if (proc.length < segLen) {
    // Not a ringing effect after all: join it in like any length-changing one.
    return join(join(samples.subarray(0, a), proc, x), samples.subarray(b), x)
  }
  const out = new Float32Array(Math.max(n, a + proc.length))
  out.set(samples, 0)
  for (let i = 0; i < segLen; i++) out[a + i] = samples[a + i] * (1 - mask[i]) + proc[i]
  for (let i = segLen; i < proc.length; i++) out[a + i] += proc[i]
  return out
}

// Write `proc` over out[a, a + proc.length), fading from the original into it over
// the first x samples and back to the original over the last x.
function blendInPlace(out, a, proc, original, x) {
  const n = proc.length
  const f = Math.min(x, Math.floor(n / 2))
  for (let i = 0; i < n; i++) {
    let t = 1
    if (i < f) t = (i + 0.5) / f
    else if (i >= n - f) t = (n - i - 0.5) / f
    out[a + i] = original[a + i] * (1 - t) + proc[i] * t
  }
}

export { empty }

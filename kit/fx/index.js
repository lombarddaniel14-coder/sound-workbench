// The effect registry (CONTRACT-2.md, "kit/fx"). Owned by the main session.
// Each part file exports `OPS`; this merges them and runs steps. Pure, no DOM,
// no Node built-ins.

import { OPS as EDIT } from './edit.js'
import { OPS as TIME } from './time.js'
import { OPS as TONE } from './tone.js'
import { OPS as SPACE } from './space.js'
import { OPS as COLOR } from './color.js'
import { applyRegion } from './region.js'

export const GROUPS = ['Level', 'Edit', 'Pitch & time', 'Tone', 'Space', 'Colour']
export const OPS = Object.freeze({ ...EDIT, ...TIME, ...TONE, ...SPACE, ...COLOR })

function def(type) {
  const d = OPS[type]
  if (!d) throw new Error(`Unknown effect "${type}".`)
  return d
}

/** The default parameters of an effect. */
export function defaults(type) {
  const out = {}
  for (const [k, p] of Object.entries(def(type).params || {})) out[k] = p.default
  return out
}

/** Parameters merged over the defaults and held inside the schema's limits. */
export function clampParams(type, params = {}) {
  const schema = def(type).params || {}
  const out = defaults(type)
  for (const [k, p] of Object.entries(schema)) {
    if (!(k in params)) continue
    const v = params[k]
    if (p.kind === 'bool') out[k] = Boolean(v)
    else if (p.kind === 'choice') out[k] = p.options.some(([val]) => val === v) ? v : p.default
    else {
      const n = Number(v)
      out[k] = Number.isFinite(n) ? Math.min(p.max, Math.max(p.min, n)) : p.default
    }
  }
  return out
}

/** Run one step. Throws an Error naming the step on bad input or bad output. */
export function applyOp(samples, sampleRate, op) {
  const d = def(op.type)
  const p = clampParams(op.type, op.params)
  let out
  try {
    out = d.run
      ? d.run(samples, sampleRate, p, op.from, op.to)
      : applyRegion(samples, sampleRate, d.region || 'replace', op.from, op.to, (seg) => d.apply(seg, sampleRate, p))
  } catch (e) {
    throw new Error(`${d.name}: ${e.message}`)
  }
  if (!(out instanceof Float32Array)) throw new Error(`${d.name} did not return audio.`)
  for (let i = 0; i < out.length; i++) {
    if (!Number.isFinite(out[i])) throw new Error(`${d.name} produced broken audio (not a number at ${i}).`)
  }
  return out
}

/** Run a chain of steps in order, skipping the ones switched off. */
export function applyChain(samples, sampleRate, ops = []) {
  let cur = samples
  for (const op of ops) {
    if (!op || op.on === false) continue
    cur = applyOp(cur, sampleRate, op)
  }
  return cur === samples ? Float32Array.from(samples) : cur
}

const fmt = (p, v) => {
  if (p.kind === 'bool') return v ? 'on' : 'off'
  if (p.kind === 'choice') return (p.options.find(([val]) => val === v) || [v, String(v)])[1]
  if (p.unit === '%') return `${Math.round(v * 100)}%`
  const r = Math.abs(v) >= 100 ? Math.round(v) : Math.round(v * 100) / 100
  return `${r}${p.unit ? ` ${p.unit}` : ''}`
}

/** A short label for a step: "Reverb · Room size 0.6 · 0.20–0.60 s". */
export function describe(op) {
  const d = OPS[op.type]
  if (!d) return `Unknown effect "${op.type}"`
  const p = clampParams(op.type, op.params)
  const changed = Object.entries(d.params || {}).filter(([k, s]) => p[k] !== s.default).slice(0, 2)
  const bits = [d.name, ...changed.map(([k, s]) => `${s.name} ${fmt(s, p[k])}`)]
  if (op.from != null || op.to != null) {
    const a = Number(op.from) || 0
    bits.push(op.to == null ? `from ${a.toFixed(2)} s` : `${a.toFixed(2)}–${Number(op.to).toFixed(2)} s`)
  }
  return bits.join(' · ')
}

export { applyRegion }

// Playback (CONTRACT-2.md, "App core"). Owned by the main session.
// One sound at a time through: source -> volume -> phone high-pass -> phone low-pass -> out.
// Every start dispatches `sw:play` on window (the demo team logs sound timing from it).

let ctx = null
let master = null
let hp = null
let lp = null
let current = null
let phone = false
let volume = 0.8
const listeners = new Set()

const clamp = (v, a, b) => Math.min(b, Math.max(a, v))

function ensure() {
  if (ctx) return ctx
  const C = window.AudioContext || window.webkitAudioContext
  if (!C) throw new Error('This window cannot play sound.')
  ctx = new C({ latencyHint: 'interactive' })
  master = ctx.createGain()
  master.gain.value = volume
  hp = ctx.createBiquadFilter()
  hp.type = 'highpass'
  lp = ctx.createBiquadFilter()
  lp.type = 'lowpass'
  master.connect(hp)
  hp.connect(lp)
  lp.connect(ctx.destination)
  applyPhone()
  return ctx
}

function applyPhone() {
  if (!ctx) return
  hp.frequency.value = phone ? 320 : 10
  lp.frequency.value = phone ? 6500 : 22000
}

function notify(state) {
  for (const fn of listeners) {
    try { fn(state) } catch (e) { console.error(e) }
  }
}

function stop() {
  if (!current) return
  const me = current
  current = null
  cancelAnimationFrame(me.raf)
  try { me.src.onended = null; me.src.stop() } catch { /* already stopped */ }
  notify({ playing: false, label: me.label, stopped: true })
}

/**
 * Play mono samples. Returns a handle, or null when there is nothing to play.
 * opts: { sampleRate = 44100, from = 0, to, loop = false, label = '', onTick(t), onEnd() }
 * `t` in onTick is seconds into `samples` (the playhead), every animation frame.
 */
function play(samples, opts = {}) {
  const { sampleRate = 44100, from = 0, to, loop = false, label = '', onTick, onEnd } = opts
  stop()
  const c = ensure()
  if (c.state !== 'running') c.resume().catch(() => {})
  if (!samples || !samples.length) { if (onEnd) onEnd(); return null }
  const buf = c.createBuffer(1, samples.length, sampleRate)
  buf.copyToChannel(samples instanceof Float32Array ? samples : Float32Array.from(samples), 0)
  const src = c.createBufferSource()
  src.buffer = buf
  src.connect(master)
  const dur = samples.length / sampleRate
  const a = clamp(Number(from) || 0, 0, dur)
  const b = to == null ? dur : clamp(Number(to), a, dur)
  if (loop && b - a > 0.01) {
    src.loop = true
    src.loopStart = a
    src.loopEnd = b
    src.start(0, a)
  } else {
    src.start(0, a, Math.max(0, b - a))
  }
  const t0 = c.currentTime
  const me = { src, raf: 0, label }
  current = me
  const isLoop = Boolean(loop && b - a > 0.01)
  window.dispatchEvent(new CustomEvent('sw:play', { detail: { label, from: a, to: b, loop: isLoop, duration: isLoop ? null : b - a } }))
  notify({ playing: true, label })
  const tick = () => {
    if (current !== me) return
    const el = c.currentTime - t0
    const t = isLoop ? a + (el % (b - a)) : Math.min(b, a + el)
    if (onTick) onTick(t)
    me.raf = requestAnimationFrame(tick)
  }
  me.raf = requestAnimationFrame(tick)
  src.onended = () => {
    if (current !== me) return
    cancelAnimationFrame(me.raf)
    current = null
    notify({ playing: false, label, ended: true })
    if (onEnd) onEnd()
  }
  return me
}

export const audio = {
  play,
  stop,
  get playing() { return Boolean(current) },
  get label() { return current ? current.label : null },
  unlock() { try { const c = ensure(); if (c.state !== 'running') c.resume().catch(() => {}) } catch { /* no audio */ } },
  setPhone(on) { phone = Boolean(on); applyPhone() },
  get phone() { return phone },
  setVolume(v) { volume = clamp(Number(v) || 0, 0, 1); if (master) master.gain.value = volume },
  get volume() { return volume },
  /** Subscribe to { playing, label, ended?, stopped? }. Returns an unsubscribe function. */
  onState(fn) { listeners.add(fn); return () => listeners.delete(fn) },
}

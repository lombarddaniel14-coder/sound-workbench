// The Outposts side of the workbench: today's shipped files, the 69 drafts, picks, the
// check-in's streak lift, the play-throughs (SEQUENCES) and the busy moment (CONTRACT.md,
// CONTRACT-2.md "UI"). Owner: agent integrator. No DOM except decoding today's MP3s.
//
// Every sound here comes out as mono Float32 at 44.1 kHz, ready for core/audio.js:
//   today(mid)                 today's file at the gain (and, for the check-in, the speed) the game plays it
//   draft(recipe, mid, semis)  a draft rendered and leveled to its moment's tier, with its checks
//   mine(sound, semis)         one of your own sounds, rendered through kit/sound.js (its notes climb
//                              the full streak lift; its files and generators at most a fifth, like today's file)
//   soundFor(mid, mode)        which of those a play-through uses for a moment
//   mixSequence(seq, mode)     a whole play-through mixed into one buffer, with each step's start
//   mixBusy(off)               four sounds at once, in key or pushed off it

import { checksForFile, checksForSound, fromCheck } from './checks.js'

const SR = 44100
export const TODAY_MAX_LIFT = 7 // today's check-in file climbs by playing faster, and stops at a fifth
/** The lift a file or generator layer gets for a notes lift of `semis` (kit item 6: fileSemitones). */
export const fileLift = (semis) => (semis > 0 ? Math.min(TODAY_MAX_LIFT, semis) : semis)
const BUSY = { steps: [['checkin', 0], ['receive', 0.4], ['tap', 0.55], ['reward', 0.8]], shifts: [0, 6, 3, 10], off: 0.35 }
const dbToGain = (db) => 10 ** (db / 20)

export function createOutposts(ctx) {
  const { kit, store } = ctx
  const MOMENTS = (kit.moments && kit.moments.MOMENTS) || []
  const byId = Object.fromEntries(MOMENTS.map((m) => [m.id, m]))
  const CANDS = (kit.candidates && Array.isArray(kit.candidates.CANDIDATES)) ? kit.candidates.CANDIDATES : []
  const families = [...new Set(MOMENTS.map((m) => m.family))]
  const fileCache = new Map()     // file -> Promise<Float32Array mono 44.1k>
  const todayCache = new Map()    // `${mid}|${rate}` -> info
  const draftCache = new Map()    // key -> info
  const mineCache = new Map()     // key -> info

  const streak = () => Math.min(8, Math.max(1, Number(store.get().streak) || 1))
  const stepFor = (s) => (kit.language && typeof kit.language.stepFor === 'function' ? kit.language.stepFor(s) : [0, 2, 4, 5, 7, 9, 11, 12][s - 1])
  /** Semitones a moment is lifted by: only the check-in climbs with the streak. */
  const semisFor = (mid) => (mid === 'checkin' ? stepFor(streak()) : 0)
  const todayRate = (mid) => (mid === 'checkin' ? 2 ** (Math.min(TODAY_MAX_LIFT, semisFor(mid)) / 12) : 1)

  function remember(map, key, value, limit = 200) {
    map.set(key, value)
    if (map.size > limit) map.delete(map.keys().next().value)
    return value
  }

  const candidatesFor = (mid) => CANDS.filter((r) => r && r.moment === mid).sort((a, b) => String(a.id).localeCompare(String(b.id)))
  const findDraft = (id) => CANDS.find((r) => r && r.id === id) || null
  const letterOf = (r) => { const m = /-([a-z])$/.exec((r && r.id) || ''); return m ? m[1].toUpperCase() : '' }

  // ------------------------------------------------------------- today's file ----
  function decodeFile(file) {
    if (!fileCache.has(file)) {
      const p = (async () => {
        const res = await fetch(`/sounds/today/${encodeURIComponent(file)}`)
        if (!res.ok) throw new Error(`Today’s file ${file} isn’t in sounds/today (the server answered ${res.status}).`)
        const data = await res.arrayBuffer()
        const C = window.OfflineAudioContext || window.webkitOfflineAudioContext
        if (!C) throw new Error('This window cannot decode MP3 files.')
        const ac = new C(1, 1, SR)
        const buf = await new Promise((resolve, reject) => {
          const p2 = ac.decodeAudioData(data, resolve, (e) => reject(e || new Error(`Could not decode ${file}.`)))
          if (p2 && typeof p2.catch === 'function') p2.catch(() => {})
        })
        const n = buf.numberOfChannels
        const mono = new Float32Array(buf.length)
        for (let c = 0; c < n; c++) {
          const d = buf.getChannelData(c)
          for (let i = 0; i < d.length; i++) mono[i] += d[i] / n
        }
        return buf.sampleRate === SR ? mono : kit.wav.resample(mono, buf.sampleRate, SR)
      })()
      p.catch(() => fileCache.delete(file))
      fileCache.set(file, p)
    }
    return fileCache.get(file)
  }

  /** Today's file for a moment as the player hears it: its gain, its speed, its checks. */
  async function today(mid) {
    const m = byId[mid]
    if (!m) throw new Error(`“${mid}” isn’t one of the moments.`)
    const rate = todayRate(mid)
    const key = `${mid}|${rate}`
    if (todayCache.has(key)) return todayCache.get(key)
    const mono = await decodeFile(m.today)
    const g = dbToGain(m.todayDb || 0)
    let heard = new Float32Array(mono.length)
    for (let i = 0; i < mono.length; i++) heard[i] = mono[i] * g
    // playing faster is the same as reading the file at a higher rate
    if (rate !== 1) heard = kit.wav.resample(heard, SR * rate, SR)
    const info = { ok: true, kind: 'today', samples: heard, duration: heard.length / SR, lengthS: heard.length / SR, checks: checksForFile(kit, m, heard) }
    try { info.lengthS = kit.checks.measure(heard, SR).lengthMs / 1000 } catch { /* keep the buffer length */ }
    return remember(todayCache, key, info, 60)
  }

  // ------------------------------------------------------------------- drafts ----
  /** A draft rendered for its moment, leveled to the moment's tier, with its checks. Never throws. */
  function draft(recipe, mid = recipe && recipe.moment, extraSemis = 0) {
    const m = byId[mid]
    if (!m) return { ok: false, error: new Error(`“${mid}” isn’t one of the moments.`) }
    const semis = semisFor(mid) + extraSemis
    let key
    try { key = `${m.tier}|${mid}|${semis}|${JSON.stringify(recipe.notes)}` } catch (e) { return { ok: false, error: e } }
    if (draftCache.has(key)) return draftCache.get(key)
    let out
    try {
      const full = { ...recipe, moment: mid }
      const raw = kit.render.render(full, { semitones: semis })
      if (!raw || !raw.length) throw new Error('The engine gave back no sound for this draft.')
      const samples = kit.checks.normalize(raw, m.tier)
      let checks = []
      try { checks = fromCheck(kit.checks.check(full, samples, SR)) } catch { /* shown without badges */ }
      const len = checks.find((c) => c.id === 'length')
      const lengthS = len && Number.isFinite(len.value) ? len.value / 1000 : samples.length / SR
      out = { ok: true, kind: 'draft', samples, duration: samples.length / SR, lengthS, checks }
    } catch (e) {
      out = { ok: false, error: e }
    }
    return remember(draftCache, key, out)
  }

  // ------------------------------------------------------------- his sounds ----
  /**
   * One of his own sounds (a v2 document): rendered with its audio, lifted for the check-in.
   * The open sound uses its working copy, so what plays is what he is editing.
   */
  async function mine(sound, extraSemis = 0) {
    const st = store.get()
    const working = st.sound && st.sound.id === sound.id ? st.sound : null
    const doc = working || sound
    const lift = semisFor(doc.slot)
    const semis = lift + extraSemis
    const fileSemis = fileLift(lift) + extraSemis
    const key = working ? null : `${doc.id}|${doc.updated || ''}|${semis}|${fileSemis}`
    if (key && mineCache.has(key)) return mineCache.get(key)
    let out
    try {
      await store.ensureAudio(doc)
      let mix
      if (working && !semis) {
        const r = store.render()
        if (r.error && !(r.mix && r.mix.length)) throw new Error(r.error)
        mix = r.mix
      } else {
        mix = kit.sound.renderSound(doc, { audio: (f) => store.getAudio(doc.project, f), semitones: semis, fileSemitones: fileSemis }).mix
      }
      const c = checksForSound(kit, st.project, doc, mix)
      let lengthS = mix.length / SR
      try { lengthS = kit.checks.measure(mix, SR).lengthMs / 1000 } catch { /* keep the buffer length */ }
      out = { ok: true, kind: 'mine', samples: mix, duration: mix.length / SR, lengthS, checks: c.list, note: c.note, silent: Boolean(c.silent), edited: Boolean(working && st.dirty) }
    } catch (e) {
      out = { ok: false, error: e }
    }
    if (key) remember(mineCache, key, out, 80)
    return out
  }

  // -------------------------------------------------------------------- picks ----
  const picks = () => store.get().picks || {}
  /** What a moment's pick points at: { state: 'none'|'picked'|'missing', kind, value, label }. */
  function pickState(mid) {
    const p = picks()[mid]
    if (!p) return { state: 'none', text: 'Not picked yet' }
    if (p === 'today') return { state: 'picked', kind: 'today', value: p, text: 'Keeping today’s', label: 'today’s sound' }
    const d = findDraft(p)
    if (d && d.moment === mid) return { state: 'picked', kind: 'draft', value: p, recipe: d, text: `Draft ${letterOf(d)}: ${d.label || d.id}`, label: d.label || d.id }
    const sounds = store.get().sounds || []
    const s = sounds.find((x) => x.id === p) || sounds.find((x) => x.from === p && x.slot === mid)
    if (s) return { state: 'picked', kind: 'mine', value: p, sound: s, text: s.name, label: s.name }
    return { state: 'missing', value: p, text: 'Pick is gone, pick again' }
  }

  // ------------------------------------------------------- play-throughs ----
  /** Which sound a play-through uses for a moment. The sound open in the editor wins for its moment. */
  function soundFor(mid, mode) {
    if (!byId[mid]) return null
    if (mode === 'today') return { kind: 'today', mid, from: 'today' }
    const st = store.get()
    if (st.sound && st.sound.slot === mid && st.project && st.project.kind === 'outposts') return { kind: 'mine', mid, sound: st.sound, from: 'editing' }
    const p = pickState(mid)
    if (p.state === 'picked') {
      if (p.kind === 'today') return { kind: 'today', mid, from: 'your pick' }
      if (p.kind === 'draft') return { kind: 'draft', mid, recipe: p.recipe, from: 'your pick' }
      return { kind: 'mine', mid, sound: p.sound, from: 'your pick' }
    }
    return { kind: 'today', mid, from: 'today' }
  }

  async function samplesOf(s, extraSemis = 0) {
    if (s.kind === 'draft') {
      const r = draft(s.recipe, s.mid, extraSemis)
      if (r.ok) return r.samples
    } else if (s.kind === 'mine') {
      const r = await mine(s.sound, extraSemis)
      if (r.ok && r.samples.length) return r.samples
    }
    const t = await today(s.mid)
    if (!extraSemis) return t.samples
    return kit.wav.resample(t.samples, SR * 2 ** (extraSemis / 12), SR)
  }

  /** Lay sounds on one timeline. steps: [{ at (s), samples }]. Pulled down if it would clip. */
  function mixDown(steps) {
    let n = 0
    for (const s of steps) n = Math.max(n, Math.round(s.at * SR) + s.samples.length)
    const out = new Float32Array(n)
    for (const s of steps) {
      const o = Math.round(s.at * SR)
      for (let i = 0; i < s.samples.length; i++) out[o + i] += s.samples[i]
    }
    let peak = 0
    for (let i = 0; i < n; i++) { const a = Math.abs(out[i]); if (a > peak) peak = a }
    if (peak > 0.97) { const g = 0.97 / peak; for (let i = 0; i < n; i++) out[i] *= g }
    return out
  }

  /** A whole play-through as one buffer: { samples, steps: [{ mid, at, dur, kind, from }] }. */
  async function mixSequence(seq, mode = 'picks') {
    const plan = seq.steps.map(([mid, at]) => ({ mid, at, s: soundFor(mid, mode) })).filter((x) => x.s)
    const parts = await Promise.all(plan.map((x) => samplesOf(x.s).catch(() => null)))
    const steps = []
    plan.forEach((x, i) => { if (parts[i]) steps.push({ mid: x.mid, at: x.at, samples: parts[i], kind: x.s.kind, from: x.s.from }) })
    return { samples: mixDown(steps), steps: steps.map((s) => ({ mid: s.mid, at: s.at, dur: s.samples.length / SR, kind: s.kind, from: s.from })) }
  }

  /** Four sounds at once. off = each pushed off the key by a different amount. */
  async function mixBusy(off) {
    const plan = BUSY.steps.filter(([mid]) => byId[mid]).map(([mid, at], i) => {
      const s = soundFor(mid, 'picks')
      // a recipe wherever one exists, so "in key" really is in key
      const use = s && s.kind !== 'today' ? s : (candidatesFor(mid)[0] ? { kind: 'draft', mid, recipe: candidatesFor(mid)[0] } : s)
      return { mid, at, shift: off ? BUSY.shifts[i] + BUSY.off : 0, s: use }
    })
    const parts = await Promise.all(plan.map((x) => samplesOf(x.s, x.shift).catch(() => null)))
    const steps = []
    plan.forEach((x, i) => { if (parts[i]) steps.push({ at: x.at, samples: parts[i] }) })
    return { samples: mixDown(steps), moments: plan.map((x) => x.mid) }
  }

  function clearCaches() { draftCache.clear(); mineCache.clear() }

  return {
    MOMENTS, byId, families, CANDS, SEQUENCES: (kit.moments && kit.moments.SEQUENCES) || [],
    streak, semisFor, stepFor, fileLift, candidatesFor, findDraft, letterOf,
    today, draft, mine, pickState, soundFor, mixSequence, mixBusy, decodeFile, clearCaches,
  }
}

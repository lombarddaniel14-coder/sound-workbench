// The app's state, history and render cache (CONTRACT-2.md, "App core").
// Owned by the main session. No DOM: runs in Node for tests.
//
// The open sound only ever changes through store.edit(label, draft => ...), which
// clones it, lets the caller change the clone, validates it and pushes the old one
// on the undo stack. Every other key is UI state, changed with store.set(patch).

const MAX_HISTORY = 200

const clone = (v) => (v == null ? v : structuredClone(v))

export function createStore({ api, kit }) {
  let state = {
    projects: [],
    project: null,
    sounds: [],
    sound: null,
    soundId: null,
    dirty: false,
    layerId: null,
    opId: null,
    selection: null,
    playhead: 0,
    view: { pxPerSec: 400, scroll: 0, spectrogram: false },
    tool: 'select',
    detailTab: 'effects',   // 'notes' | 'generate' | 'effects'
    fxTarget: 'master',     // 'master' or a layer id: whose effect chain the Effects tab shows
    fxRegion: null,         // { from, to } a new effect is limited to (set by the waveform's '+ Effect on this part')
    error: null,
  }
  const listeners = new Set()
  let past = []
  let future = []
  let mergeKey = null
  const audioCache = new Map()
  let audioVersion = 0
  let cache = null
  let cacheFor = { sound: null, v: -1 }
  let lastGood = null

  function emit(keys) {
    for (const fn of listeners) {
      try { fn(keys) } catch (e) { console.error(e) }
    }
  }

  function set(patch) {
    const keys = new Set()
    for (const k of Object.keys(patch)) if (state[k] !== patch[k]) keys.add(k)
    if (!keys.size) return
    state = { ...state, ...patch }
    emit(keys)
  }

  function on(event, fn) {
    if (event !== 'change') throw new Error(`Unknown store event "${event}".`)
    listeners.add(fn)
    return () => listeners.delete(fn)
  }

  function openSound(sound) {
    past = []
    future = []
    mergeKey = null
    // A new sound never falls back to the previous sound's mix when its first render fails.
    lastGood = null
    const s = clone(sound)
    set({
      sound: s, soundId: s ? s.id : null, dirty: false,
      layerId: s && s.layers && s.layers[0] ? s.layers[0].id : null,
      opId: null, selection: null, playhead: 0, error: null,
    })
  }

  // opts.merge: edits with the same key in a row (a slider drag) make ONE undo step.
  // Call endMerge() when the gesture ends (pointerup), so the next drag starts a new step.
  function edit(label, fn, opts = {}) {
    if (!state.sound) return false
    const draft = clone(state.sound)
    const ret = fn(draft)
    const next = ret && typeof ret === 'object' ? ret : draft
    const problems = kit.sound.validateSound(next)
    if (problems.length) { set({ error: problems[0] }); return false }
    const merging = opts.merge && opts.merge === mergeKey && !future.length && past.length
    if (!merging) {
      past.push({ label, sound: state.sound })
      if (past.length > MAX_HISTORY) past.shift()
    }
    future = []
    mergeKey = opts.merge || null
    const patch = { sound: next, dirty: true, error: null }
    if (state.layerId && !next.layers.some((l) => l.id === state.layerId)) patch.layerId = next.layers[0] ? next.layers[0].id : null
    set(patch)
    return true
  }

  function endMerge() { mergeKey = null }

  // No open sound, no history: a step from a closed (or trashed) sound must never reopen it.
  function undo() {
    mergeKey = null
    if (!state.soundId) return false
    const e = past.pop()
    if (!e) return false
    future.push({ label: e.label, sound: state.sound })
    set({ sound: e.sound, dirty: true, error: null })
    return true
  }

  function redo() {
    mergeKey = null
    if (!state.soundId) return false
    const e = future.pop()
    if (!e) return false
    past.push({ label: e.label, sound: state.sound })
    set({ sound: e.sound, dirty: true, error: null })
    return true
  }

  function history() {
    return { past: past.map((e) => e.label), future: future.map((e) => e.label).reverse() }
  }

  const key = (pid, file) => `${pid}/${file}`

  /** { mix, layers, duration, error }. Cached until the sound or the loaded audio changes. */
  function render() {
    const s = state.sound
    if (!s) return null
    if (!(cache && cacheFor.sound === s && cacheFor.v === audioVersion)) {
      try {
        const r = kit.sound.renderSound(s, { audio: (file) => audioCache.get(key(s.project, file)) })
        cache = { ...r, error: null }
        lastGood = cache
      } catch (e) {
        cache = lastGood
          ? { ...lastGood, error: e.message }
          : { mix: new Float32Array(0), layers: {}, duration: 0, error: e.message }
      }
      cacheFor = { sound: s, v: audioVersion, missing: missingAudio(s).length > 0 }
    }
    // An audio layer rendered as silence because its file is not loaded (the server was down
    // when the sound opened): try again in the background, and the next render has it.
    if (cacheFor.missing) autoLoad()
    return cache
  }

  /** Put decoded samples in the cache (after an upload) and re-render. */
  function addAudio(pid, file, samples) {
    audioCache.set(key(pid, file), samples)
    audioVersion++
    emit(new Set(['audio']))
  }

  function getAudio(pid, file) { return audioCache.get(key(pid, file)) }

  /** The audio files of `sound` that are not in the cache yet (each once). */
  function missingAudio(sound) {
    const out = []
    if (!sound) return out
    for (const l of sound.layers || []) {
      if (l.kind !== 'audio' || !l.audio || !l.audio.file) continue
      if (!audioCache.has(key(sound.project, l.audio.file)) && !out.includes(l.audio.file)) out.push(l.audio.file)
    }
    return out
  }

  // One fetch per file at a time, shared by every caller. Only a success is cached, so a
  // file that failed (server down, file missing) is fetched again on the next try.
  const loading = new Map()
  let lastFail = -Infinity
  function loadOne(pid, file) {
    const k = key(pid, file)
    let p = loading.get(k)
    if (!p) {
      p = Promise.resolve()
        .then(() => api.loadAudio(pid, file, kit.wav))
        .then((samples) => {
          audioCache.set(k, samples)
          audioVersion++
          emit(new Set(['audio']))
          return samples
        }, (e) => {
          lastFail = Date.now()
          throw e
        })
        .finally(() => { loading.delete(k) })
      loading.set(k, p)
    }
    return p
  }

  /**
   * Load every audio layer's file of `sound` that is not cached yet. Each file that arrives
   * emits 'audio'. Rejects with the first failure, after every file has been tried.
   */
  async function ensureAudio(sound = state.sound) {
    if (!sound) return
    const files = missingAudio(sound)
    if (!files.length) return
    const results = await Promise.allSettled(files.map((f) => loadOne(sound.project, f)))
    const failed = results.find((r) => r.status === 'rejected')
    if (failed) throw failed.reason
  }

  // Background retry for the open sound: at most one in flight, and at most one try every
  // RETRY_MS after a failure. A render inside that window (or during a try that then fails)
  // books one try at the window's end; with no renders, nothing is fetched.
  const RETRY_MS = 3000
  let autoRun = null
  let autoAgain = false
  let autoTimer = null
  function autoLoad() {
    if (autoRun) { autoAgain = true; return }
    const s = state.sound
    if (!s || !missingAudio(s).length) return
    const wait = lastFail + RETRY_MS - Date.now()
    if (wait > 0) {
      if (!autoTimer) autoTimer = setTimeout(() => { autoTimer = null; autoLoad() }, wait)
      return
    }
    autoAgain = false
    autoRun = ensureAudio(s)
      .catch(() => { /* not cached; tried again after RETRY_MS if wanted */ })
      .finally(() => {
        autoRun = null
        if (autoAgain) { autoAgain = false; autoLoad() }
      })
  }

  async function loadProjects() {
    set({ projects: await api.listProjects() })
    return state.projects
  }

  async function openProject(pid) {
    const [project, sounds] = await Promise.all([api.getProject(pid), api.listSounds(pid)])
    past = []
    future = []
    mergeKey = null
    set({ project, sounds, sound: null, soundId: null, dirty: false, layerId: null, opId: null, selection: null, playhead: 0, error: null })
    return project
  }

  /** Save the open sound. The server stamps created/updated; the audio is unchanged. */
  async function save() {
    const s = state.sound
    if (!s) return null
    const saved = await api.saveSound(s)
    s.created = saved.created
    s.updated = saved.updated
    const sounds = [saved, ...state.sounds.filter((x) => x.id !== saved.id)]
    set({ sounds, dirty: false })
    return saved
  }

  /** Move a saved sound to the project's trash and drop it from the list. */
  async function trash(sid) {
    const pid = state.project ? state.project.id : state.sound && state.sound.project
    await api.trashSound(pid, sid)
    const patch = { sounds: state.sounds.filter((x) => x.id !== sid) }
    if (state.soundId === sid) {
      // Closing it drops its history too, or Undo would bring the trashed sound back unsaved.
      past = []
      future = []
      mergeKey = null
      Object.assign(patch, { sound: null, soundId: null, dirty: false, layerId: null, opId: null, selection: null, playhead: 0, error: null })
    }
    set(patch)
  }

  return {
    get: () => state,
    set, on, openSound, edit, endMerge, undo, redo, history, render,
    addAudio, getAudio, ensureAudio, loadProjects, openProject, save, trash,
    get canUndo() { return Boolean(state.soundId) && past.length > 0 },
    get canRedo() { return Boolean(state.soundId) && future.length > 0 },
  }
}

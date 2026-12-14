// The generator panel: the Generate tab, "create sounds from scratch" (CONTRACT-2.md, "UI").
// Owner: agent fx-ui.
//
//   import { mount } from './editor/gen-panel.js'
//   const gen = mount(el, { store, audio, api, kit })   // -> { destroy, play, randomize, mutate }
//
// Works on the selected layer (store.get().layerId) when it is a 'gen' layer; otherwise it
// shows an empty state that adds one (or turns an empty notes layer into one). Twelve
// category tiles (each click = a new random sound of that kind, like sfxr), the category's
// friendly sliders, Randomize (a new seed + kit.gen.randomize), Mutate (kit.gen.mutate with
// a "How different" slider), 'Snap to key' when the project has a key (the pitch slider then
// steps through the key's notes), an Advanced disclosure with every synth setting
// (kit.gen.PARAMS; editing one switches the layer to the full synth, 'Back to simple
// sliders' returns), a live preview of the layer's waveform, and 'Play on change'.
// Every change goes through store.edit; slider drags merge into one undo step
// ({ merge: 'gen-<layer>-<param>' }, store.endMerge() on release). Each edit's render is timed
// (renderClock): over 150 ms, sliders read out live and edit once, on release.
// 'Play on change' always plays the new version from the start (stopping the old one); only
// the Play key and the preview toggle between play and stop. No LLM, no network.

import { icon, button, toggle, slider, paramControl, tooltip, toast, ensureStyles, renderClock, guessEditMs } from './controls.js'

const RELEVANT = ['sound', 'soundId', 'layerId', 'project', 'audio']
const SR = 44100

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c])
const reduced = () => typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches
const clone = (v) => (v == null ? v : JSON.parse(JSON.stringify(v)))
const randSeed = () => 1 + Math.floor(Math.random() * 99998)

function h(tag, cls, attrs = {}, html) {
  const e = document.createElement(tag)
  if (cls) e.className = cls
  for (const [k, v] of Object.entries(attrs)) if (v != null && v !== false) e.setAttribute(k, v === true ? '' : v)
  if (html != null) e.innerHTML = html
  return e
}

function pref(key, fallback) {
  try { const v = localStorage.getItem(`sw.gen.${key}`); return v == null ? fallback : JSON.parse(v) } catch { return fallback }
}
function savePref(key, v) { try { localStorage.setItem(`sw.gen.${key}`, JSON.stringify(v)) } catch { /* private mode */ } }

// ---- the twelve tiles' pictures: clay colours, dark outline, 32x32
const O = 'stroke="#2e1a0c" stroke-width="2.3" stroke-linecap="round" stroke-linejoin="round"'
const line = (d, color, w = 2.8) => `<path d="${d}" fill="none" stroke="#2e1a0c" stroke-width="${w + 2.6}" stroke-linecap="round" stroke-linejoin="round"/><path d="${d}" fill="none" stroke="${color}" stroke-width="${w}" stroke-linecap="round" stroke-linejoin="round"/>`
const spark = (x, y, r, fill = '#fffaf0') => `<path d="M${x} ${y - r}l${r * 0.28} ${r * 0.72} ${r * 0.72} ${r * 0.28}-${r * 0.72} ${r * 0.28}-${r * 0.28} ${r * 0.72}-${r * 0.28}-${r * 0.72}-${r * 0.72}-${r * 0.28} ${r * 0.72}-${r * 0.28}z" fill="${fill}" stroke="#2e1a0c" stroke-width="1.6" stroke-linejoin="round"/>`
const TILE_ART = {
  coin: `<ellipse cx="15" cy="17" rx="9.5" ry="10.5" fill="#ffc93c" ${O}/><ellipse cx="15" cy="17" rx="5.6" ry="6.6" fill="#ffdb96" ${O}/><path d="M15 13.6v6.8" ${O}/>${spark(25.5, 6.5, 4.2)}`,
  jump: `<path d="M6 28h20" ${O}/><path d="M11 27.5l10-2.2-10-2.2 10-2.2" fill="none" stroke="#2e1a0c" stroke-width="2.3" stroke-linecap="round" stroke-linejoin="round"/><rect x="10.5" y="3.5" width="11" height="10" rx="3" fill="#9ee85f" ${O}/><circle cx="14" cy="8" r="1.2" fill="#2e1a0c"/><circle cx="18" cy="8" r="1.2" fill="#2e1a0c"/><path d="M13 16.4v1.8M19 16.4v1.8" ${O}/>`,
  laser: `${line('M4 21.5L21 12', '#f59ac0', 4.2)}<path d="M22.5 11.2l3.6-5.2M23.6 13.4l6-.6M22.4 15.6l4.2 4.4" ${O}/><circle cx="22" cy="12" r="2.6" fill="#fffaf0" ${O}/>`,
  explosion: `<path d="M16 2.5l2.8 6.4 6.4-3-1.8 6.8 6.6 1.6-5.6 4.2 4 5.6-6.8-.6-.4 7-4.6-5.2-5 4.8.2-7-6.8.2 4.4-5.4-5.4-4 6.8-1.2-1.4-6.8 6.2 3.4z" fill="#f29a2e" ${O}/><path d="M16 10.4l1.6 3.4 3.6-.8-1.8 3.2 2.8 2.4-3.8.4.2 3.8-2.6-2.8-2.8 2.6.4-3.8-3.8-.6 3-2.2-1.6-3.4 3.6 1z" fill="#ffc93c" stroke="#2e1a0c" stroke-width="1.6" stroke-linejoin="round"/>`,
  powerup: `<circle cx="16" cy="16" r="12" fill="#9ee85f" ${O}/><path d="M17.8 6.2l-7.4 11h5.2l-2 8.6 7.8-11.6h-5.4z" fill="#ffc93c" ${O}/>`,
  hit: `<path d="M16 4.5l2.6 5.4 5.8-2.2-1.6 5.8 5.4 2.6-5.2 2.8 2 5.8-5.8-1.8-2.8 5.2-2.6-5.4-5.8 2.2 1.6-5.8-5.4-2.6 5.2-2.8-2-5.8 5.8 1.8z" fill="#ef7455" ${O}/><path d="M16 11.2v6" stroke="#fffaf0" stroke-width="3" stroke-linecap="round"/><circle cx="16" cy="21.2" r="1.7" fill="#fffaf0"/>`,
  blip: `<rect x="3.5" y="7" width="25" height="18" rx="4.5" fill="#c6dff2" ${O}/><path d="M7.5 19.5h4v-7h4.5v7h4.5v-7h4" fill="none" stroke="#2e1a0c" stroke-width="2.3" stroke-linecap="round" stroke-linejoin="round"/>`,
  click: `<path d="M12.5 8.5l13 11.2-6 .8 3.6 6.6-3.2 1.7-3.6-6.6-4.4 4.2z" fill="#fffaf0" ${O}/><path d="M8.6 9.4l-3.2-1.6M10.4 6.4l-.8-3.6M7.6 13l-3.6.6" ${O}/>`,
  whoosh: `${line('M3.5 11.5h15a4.2 4.2 0 1 0-4.2-4.2', '#77c8e8', 3)}${line('M3.5 18h20a4.2 4.2 0 1 1-4.2 4.2', '#77c8e8', 3)}${line('M3.5 24.5h8', '#77c8e8', 3)}`,
  magic: `${line('M5 27.5L18.5 14', '#b79cf0', 3.6)}<path d="M20.6 2.6l1.8 4.6 4.6 1.8-4.6 1.8-1.8 4.6-1.8-4.6-4.6-1.8 4.6-1.8z" fill="#ffc93c" stroke="#2e1a0c" stroke-width="2" stroke-linejoin="round"/>${spark(27.5, 18.5, 3.4)}${spark(9.5, 6.5, 3)}`,
  alarm: `<path d="M8.5 23V16a7.5 7.5 0 0 1 15 0v7z" fill="#ef7455" ${O}/><rect x="5.5" y="23" width="21" height="5" rx="2" fill="#ffc93c" ${O}/><path d="M13 16.5a3 3 0 0 1 3-3" stroke="#fffaf0" stroke-width="2.3" stroke-linecap="round" fill="none"/><path d="M16 2.8v3M5.2 7.2l2.2 2M26.8 7.2l-2.2 2M2.8 15.5h2.6M26.6 15.5h2.6" ${O}/>`,
  bubble: `<circle cx="13" cy="18" r="8.5" fill="#77c8e8" ${O}/><circle cx="23.5" cy="9.5" r="5" fill="#c6dff2" ${O}/><circle cx="24.5" cy="22.5" r="3" fill="#c6dff2" ${O}/><path d="M9 15.5a4.5 4.5 0 0 1 3.5-3" stroke="#fffaf0" stroke-width="2.3" stroke-linecap="round" fill="none"/>`,
}
const SYNTH_ART = `<rect x="3.5" y="5" width="25" height="22" rx="4.5" fill="#c6dff2" ${O}/><circle cx="10.5" cy="12.5" r="3.2" fill="#fffaf0" ${O}/><circle cx="21.5" cy="12.5" r="3.2" fill="#fffaf0" ${O}/><path d="M7.5 21.5h17" ${O}/>`
const tileSvg = (type) => `<svg viewBox="0 0 32 32" aria-hidden="true" focusable="false">${TILE_ART[type] || SYNTH_ART}</svg>`

const EMPTY_ART = `<svg viewBox="0 0 150 70" class="gp-empty-art" aria-hidden="true">
  <path d="M6 40h14l6-16 8 30 7-38 7 38 6-22 5 8h12" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round" opacity=".5"/>
  <path d="M84 60l30-30" fill="none" stroke="#2e1a0c" stroke-width="9" stroke-linecap="round"/><path d="M84 60l30-30" fill="none" stroke="#b79cf0" stroke-width="5" stroke-linecap="round"/>
  <path d="M120 10l3 7.6 7.6 3-7.6 3-3 7.6-3-7.6-7.6-3 7.6-3z" fill="#ffc93c" stroke="#2e1a0c" stroke-width="2.4" stroke-linejoin="round"/>
  <path d="M140 38l1.8 4.4 4.4 1.8-4.4 1.8-1.8 4.4-1.8-4.4-4.4-1.8 4.4-1.8z" fill="#fffaf0" stroke="#2e1a0c" stroke-width="1.8" stroke-linejoin="round"/>
  <path d="M100 8l1.4 3.4 3.4 1.4-3.4 1.4-1.4 3.4-1.4-3.4-3.4-1.4 3.4-1.4z" fill="#fffaf0" stroke="#2e1a0c" stroke-width="1.6" stroke-linejoin="round"/>
</svg>`

const PC_NAME = (p) => String(p).replace(/b$/, '♭').replace(/#$/, '♯')

export function mount(el, ctx = {}) {
  const { store, audio, kit } = ctx
  ensureStyles()
  const G = () => (kit && kit.gen) || null
  const S = () => store.get()

  // ------------------------------------------------------------- prefs ----
  let autoplay = pref('autoplay', true)
  let snapPref = pref('snap', true)
  let amount = pref('amount', 0.15)
  let advOpen = pref('adv', false)

  // ---------------------------------------------------------------- DOM ----
  const root = h('section', 'gp', { 'aria-label': 'Make a sound from scratch' })
  const head = h('div', 'gp-head')
  const title = h('h3', 'gp-h', {}, `<span class="gp-h-ic">${icon('wand')}</span><span>Make a sound</span>`)
  const desc = h('span', 'gp-desc', { hidden: true, 'aria-live': 'polite' })
  const hsp = h('span', 'gp-sp')
  const auto = toggle({ label: 'Play on change', value: autoplay, size: 'sm', title: 'Play on change\nHear the sound every time you change it.', onChange: (v) => { autoplay = v; savePref('autoplay', v) } })
  const playBtn = button({ label: 'Play', icon: 'play', kind: 'gold', cls: 'gp-play' })
  head.append(title, desc, hsp, auto.el, playBtn)
  const scroll = h('div', 'gp-scroll')
  root.append(head, scroll)
  el.append(root)

  // the editor (built once, shown when a gen layer is selected)
  const grid = h('div', 'gp-grid', { hidden: true })
  const main = h('div', 'gp-main')
  const side = h('div', 'gp-side')
  grid.append(main, side)

  const tilesSec = h('section', 'gp-sec')
  tilesSec.innerHTML = '<h4 class="gp-sec-h">Kind of sound <small>Click one for a new random sound of that kind</small></h4>'
  const tiles = h('div', 'gp-tiles', { role: 'group', 'aria-label': 'Kind of sound' })
  tilesSec.append(tiles)
  const tileEls = new Map()

  const shapeSec = h('section', 'gp-sec')
  const shapeH = h('h4', 'gp-sec-h')
  const note = h('div', 'gp-note', { hidden: true })
  const params = h('div', 'gp-params')
  shapeSec.append(shapeH, note, params)

  const adv = h('section', 'gp-adv', { 'data-open': String(advOpen) })
  const advBtn = h('button', 'gp-adv-btn', { type: 'button', 'aria-expanded': String(advOpen) },
    `${icon('sliders')}<span><b>Advanced</b><br><small>Every setting of the synth: wave, envelope, slide, vibrato, filters…</small></span>${icon('chevron', { cls: 'gp-chev' })}`)
  const advBody = h('div', 'gp-adv-body')
  const advIn = h('div', 'gp-adv-in')
  const advPad = h('div', 'gp-adv-pad')
  advIn.append(advPad)
  advBody.append(advIn)
  adv.append(advBtn, advBody)
  main.append(tilesSec, shapeSec, adv)

  // side: preview + randomize, then mutate + key
  const card1 = h('div', 'gp-card')
  const prev = h('div', 'gp-prev', { role: 'button', tabindex: '0', 'aria-label': 'Play this sound', 'data-playing': 'false' })
  const canvas = h('canvas')
  const ph = h('div', 'gp-prev-ph')
  const lenTag = h('span', 'gp-prev-len')
  prev.append(canvas, ph, lenTag)
  tooltip(prev, 'Click to play this layer')
  const rollBtn = button({ label: 'New random sound', icon: 'dice', kind: 'gold', cls: 'gp-roll' })
  tooltip(rollBtn, 'Randomize\nA brand-new sound of the same kind.')
  const row1 = h('div', 'gp-row')
  row1.append(rollBtn)
  card1.append(prev, row1)

  const card2 = h('div', 'gp-card')
  const mutBtn = button({ label: 'Vary it', icon: 'sparkle', kind: 'blue', cls: 'gp-mut' })
  tooltip(mutBtn, 'Mutate\nA close variation of this sound. Press again for another.')
  const amt = slider({
    label: 'How different', min: 0.02, max: 0.6, step: 0.01, value: amount, default: 0.15, unit: '%',
    what: 'How far each setting may move when you press Vary it.',
    onInput: (v) => { amount = v }, onCommit: (v) => { amount = v; savePref('amount', v) },
  })
  const mrow = h('div', 'gp-mutate')
  mrow.append(mutBtn, amt.el)
  const opts = h('div', 'gp-opts')
  const snapTog = toggle({ label: 'Snap to key', value: snapPref, size: 'sm', title: 'Snap to key\nKeeps the pitch on the notes of this game\'s key, so every sound fits together.', onChange: (v) => setSnap(v) })
  const keyNotes = h('span', 'gp-keynotes')
  snapTog.el.append(keyNotes)
  opts.append(snapTog.el)
  card2.append(mrow, opts)
  side.append(card1, card2)

  const emptyBox = h('div', 'gp-empty', { hidden: true })
  scroll.append(grid, emptyBox)

  // ------------------------------------------------------------- state ----
  let lastKey = ''          // type + mode the friendly controls were built for
  let lastAdvKey = ''
  const ctrls = new Map()   // friendly
  const advCtrls = new Map()
  const memo = new Map()    // layer id -> friendly { type, params } before Advanced took over
  let lastDesc = ''
  let lastWaveKey = ''
  let previewRaf = 0
  let playing = null
  let destroyed = false
  let lastSoundId = null
  const clock = renderClock(store)

  // ------------------------------------------------------------ helpers ----
  const layerOf = (sound, id) => (sound && Array.isArray(sound.layers) ? sound.layers.find((l) => l.id === id) : null)
  function current() {
    const s = S()
    const l = layerOf(s.sound, s.layerId)
    return l && l.kind === 'gen' && l.gen ? l : null
  }
  const projectKey = () => {
    const k = S().project && S().project.key
    return Array.isArray(k) && k.length ? k : null
  }
  const snapOn = () => Boolean(snapPref && projectKey())
  const isFull = (gen) => Boolean(gen) && (gen.type === G().SYNTH || (gen.params && typeof gen.params === 'object' && 'wave' in gen.params))
  const catOf = (type) => (G() && G().GENERATORS[type]) || null
  const nameOf = (type) => (type === G().SYNTH ? 'Synth' : catOf(type)?.name || 'Generator')
  const defaultNames = () => new Set(['', 'Synth', 'Generated', 'Generator', ...Object.values(G().GENERATORS).map((c) => c.name)])

  function simpleParams(gen) {
    try { return G().clampParams(gen.type, gen.params) } catch { return { ...(gen.params || {}) } }
  }
  function fullParams(gen) {
    try { return isFull(gen) ? G().clampParams(G().SYNTH, gen.params) : G().toSynth(gen).params } catch { return {} }
  }
  function snapped(p) {
    if (!snapOn()) return p
    try { return G().snapToKey(p, projectKey()) } catch { return p }
  }
  function editLayer(label, fn, opts) {
    const id = S().layerId
    // timed with its render (the preview and the waveform need it this frame anyway)
    return clock.edit(() => store.edit(label, (d) => { const l = layerOf(d, id); if (l && l.kind === 'gen' && l.gen) fn(l, d) }, opts), `gen-${id}`)
  }
  // a slider's defer(): live while a change to this layer renders fast, else one edit on release
  const deferFor = (id) => clock.deferFor(`gen-${id}`, () => guessEditMs(store, id, null))
  function fail() {
    const e = S().error
    if (e) toast(e, { kind: 'error' })
  }

  // ----------------------------------------------------------- actions ----
  function newOfType(type, label) {
    const l = current()
    if (!l || !G()) return
    const seed = randSeed()
    let p
    try { p = snapped(G().randomize(type, seed)) } catch (e) { toast(e.message, { kind: 'error' }); return }
    const names = defaultNames()
    const ok = editLayer(label || `New ${nameOf(type)} sound`, (layer) => {
      const rename = names.has(String(layer.name || '').trim()) || layer.name === nameOf(layer.gen.type)
      layer.gen = { type, params: p, seed }
      if (rename) layer.name = nameOf(type)
    })
    if (!ok) { fail(); return }
    memo.delete(l.id)
    afterChange(true)
  }
  function randomize() {
    const l = current()
    if (!l) return
    spin(rollBtn)
    const type = l.gen.type === G().SYNTH ? G().SYNTH : l.gen.type
    newOfType(type, `New random ${nameOf(type)}`)
  }
  function mutate() {
    const l = current()
    if (!l || !G()) return
    spin(mutBtn)
    const full = isFull(l.gen)
    const base = full ? fullParams(l.gen) : simpleParams(l.gen)
    let p
    try { p = snapped(G().mutate(base, randSeed(), amount, full ? G().SYNTH : l.gen.type)) } catch (e) { toast(e.message, { kind: 'error' }); return }
    const ok = editLayer(`Vary ${l.name || nameOf(l.gen.type)}`, (layer) => { layer.gen.params = p })
    if (!ok) { fail(); return }
    afterChange(true)
  }
  function setSnap(v) {
    snapPref = v
    savePref('snap', v)
    const l = current()
    if (!v || !l || !projectKey()) return
    const p = isFull(l.gen) ? fullParams(l.gen) : simpleParams(l.gen)
    const q = snapped(p)
    if (JSON.stringify(q) === JSON.stringify(p)) return
    if (editLayer('Snap to key', (layer) => { layer.gen.params = q })) afterChange(true)
  }
  function backToSimple() {
    const l = current()
    if (!l || l.gen.type === G().SYNTH) return
    const m = memo.get(l.id)
    let p
    try { p = m && m.type === l.gen.type ? m.params : G().randomize(l.gen.type, l.gen.seed ?? 1) } catch { return }
    if (editLayer('Back to simple sliders', (layer) => { layer.gen.params = snapped(clone(p)) })) {
      memo.delete(l.id)
      afterChange(true)
    }
  }
  function addGenLayer() {
    const s = S()
    if (!s.sound || !G() || !kit.sound) return
    const type = 'coin'
    const seed = randSeed()
    let params
    try { params = snapped(G().randomize(type, seed)) } catch (e) { toast(e.message, { kind: 'error' }); return }
    const sel = layerOf(s.sound, s.layerId)
    const reuse = sel && sel.kind === 'notes' && !(sel.notes || []).length && !(sel.fx || []).length
    let layer
    try {
      layer = kit.sound.newLayer('gen', { gen: { type, params, seed }, ...(reuse ? { id: sel.id, start: sel.start, gainDb: sel.gainDb } : {}) })
    } catch (e) { toast(e.message, { kind: 'error' }); return }
    const ok = clock.edit(() => store.edit(reuse ? 'Start with a Generator' : 'Add a Generator layer', (d) => {
      if (reuse) {
        const i = d.layers.findIndex((x) => x.id === sel.id)
        if (i >= 0) { d.layers[i] = layer; return }
      }
      d.layers.push(layer)
    }))
    if (!ok) { fail(); return }
    store.set({ layerId: layer.id })
    afterChange(true)
  }

  function spin(btn) {
    if (reduced()) return
    btn.classList.remove('gp-spin')
    void btn.offsetWidth
    btn.classList.add('gp-spin')
  }

  // play the layer as it sounds (its effects and volume included)
  function samplesOf(l) {
    let x = null
    try { const r = store.render(); x = r && r.layers ? r.layers[l.id] : null } catch { x = null }
    if (!x || !x.length) { try { x = G().generate(l.gen) } catch { x = null } }
    return x
  }
  // The Play key and the preview: play the layer, or stop it when it is the one playing.
  function play() {
    const l = current()
    if (!l || !audio) return
    if (playing && audio.playing && audio.label === playing) { audio.stop(); return }
    start()
  }
  // Play the layer as it is now from the start, whatever is playing (Play on change: a new
  // version under the same name must replace the old one, never stop it).
  function start() {
    const l = current()
    if (!l || !audio) return
    const x = samplesOf(l)
    if (!x || !x.length) return
    const label = `Generator · ${l.name || nameOf(l.gen.type)}`
    const dur = x.length / SR
    // stop first, so the old version's 'stopped' cannot clear the marker of the new one
    if (audio.playing) audio.stop()
    playing = label
    prev.dataset.playing = 'true'
    paintPlay(true)
    audio.play(x, {
      label,
      onTick: (t) => {
        const w = prev.clientWidth
        ph.style.transform = `translateX(${Math.round((t / dur) * w)}px)`
      },
      onEnd: () => { if (playing === label) stopped() },
    })
  }
  function stopped() {
    playing = null
    prev.dataset.playing = 'false'
    paintPlay(false)
  }
  function paintPlay(on) {
    playBtn.innerHTML = `${icon(on ? 'stop' : 'play')}<span>${on ? 'Stop' : 'Play'}</span>`
  }
  const offAudio = audio && typeof audio.onState === 'function'
    ? audio.onState((st) => { if (!st.playing && playing && st.label === playing) stopped(); else if (st.playing && st.label !== playing && playing) stopped() })
    : () => {}

  function afterChange(withPlay) {
    if (withPlay && autoplay) start()
  }
  // a slider gesture ended: one undo step, say once if the sound refused it, put the
  // sliders back on what the sound really holds, play
  function committed() {
    store.endMerge()
    fail()
    render(new Set(['sound']))
    afterChange(true)
  }

  // ------------------------------------------------------------ building ----
  function buildTiles() {
    tiles.replaceChildren()
    tileEls.clear()
    for (const [type, c] of Object.entries(G().GENERATORS)) {
      const b = h('button', 'gp-tile', { type: 'button', 'aria-pressed': 'false', 'data-type': type }, `${tileSvg(type)}<span>${esc(c.name)}</span>`)
      tooltip(b, `${c.name}\n${c.what}`)
      b.addEventListener('click', () => {
        if (!reduced()) { b.classList.remove('gp-bump'); void b.offsetWidth; b.classList.add('gp-bump') }
        newOfType(type)
      })
      tiles.append(b)
      tileEls.set(type, b)
    }
  }

  function fmt(spec, v) {
    try { return G().formatParam(spec, v) } catch { return String(v) }
  }

  function buildFriendly(l) {
    for (const c of ctrls.values()) c.destroy()
    ctrls.clear()
    params.replaceChildren()
    const full = isFull(l.gen)
    const cat = catOf(l.gen.type)
    if (full || !cat) return
    const p = simpleParams(l.gen)
    for (const [key, spec] of Object.entries(cat.params)) {
      const c = paramControl(key, spec, p[key], {
        format: fmt,
        quantize: (v) => {
          if (!snapOn()) return v
          const cur = current()
          if (!cur || isFull(cur.gen)) return v
          try { return G().snapToKey({ ...simpleParams(cur.gen), [key]: v }, projectKey())[key] } catch { return v }
        },
        onInput: (v) => {
          editLayer(`${cat.name}: ${spec.name || key}`, (layer) => {
            layer.gen.params = snapped({ ...simpleParams(layer.gen), [key]: v })
          }, { merge: `gen-${l.id}-${key}` })
        },
        onCommit: () => committed(),
        defer: deferFor(l.id),
      })
      ctrls.set(key, c)
      params.append(c.el)
    }
  }

  function buildAdvanced(l) {
    for (const c of advCtrls.values()) c.destroy()
    advCtrls.clear()
    advPad.replaceChildren()
    const P = G().PARAMS
    const groups = [...(G().PARAM_GROUPS || [])]
    for (const s of Object.values(P)) if (s.group && !groups.includes(s.group)) groups.push(s.group)
    const p = fullParams(l.gen)
    for (const g of groups) {
      const entries = Object.entries(P).filter(([, s]) => (s.group || '') === g)
      if (!entries.length) continue
      const box = h('div', 'gp-group')
      box.innerHTML = `<h4>${esc(g)}</h4>`
      const grid2 = h('div', 'gp-params')
      for (const [key, spec] of entries) {
        const c = paramControl(key, spec, p[key], {
          format: fmt,
          quantize: (v) => {
            if (!snapOn()) return v
            const cur = current()
            if (!cur) return v
            try { return G().snapToKey({ ...fullParams(cur.gen), [key]: v }, projectKey())[key] } catch { return v }
          },
          onInput: (v) => {
            const cur = current()
            if (!cur) return
            if (!isFull(cur.gen) && cur.gen.type !== G().SYNTH) memo.set(cur.id, { type: cur.gen.type, params: clone(simpleParams(cur.gen)) })
            editLayer(`${nameOf(cur.gen.type)} (advanced): ${spec.name || key}`, (layer) => {
              layer.gen.params = snapped({ ...fullParams(layer.gen), [key]: v })
            }, { merge: `gen-${cur.id}-adv-${key}` })
          },
          onCommit: () => committed(),
          defer: deferFor(l.id),
        })
        advCtrls.set(key, c)
        grid2.append(c.el)
      }
      box.append(grid2)
      advPad.append(box)
    }
  }

  function setAdv(open) {
    advOpen = open
    savePref('adv', open)
    adv.dataset.open = String(open)
    advBtn.setAttribute('aria-expanded', String(open))
    const l = current()
    if (open && l) {
      if (!advCtrls.size) { buildAdvanced(l); lastAdvKey = l.id }
      setTimeout(() => adv.isConnected && adv.scrollIntoView({ block: 'nearest', behavior: reduced() ? 'auto' : 'smooth' }), 280)
    }
  }

  // ------------------------------------------------------------ preview ----
  // Custom properties hold light-dark() values, which getPropertyValue returns unresolved;
  // a hidden probe resolves them to the colour the current scheme uses.
  const probe = h('span', '', { 'aria-hidden': 'true' })
  probe.style.cssText = 'position:absolute;width:0;height:0;overflow:hidden;pointer-events:none'
  root.append(probe)
  function colorOf(prop, fallback) {
    probe.style.color = fallback
    probe.style.color = `var(${prop}, ${fallback})`
    return getComputedStyle(probe).color || fallback
  }
  if (typeof matchMedia === 'function') {
    const mq = matchMedia('(prefers-color-scheme: dark)')
    const onScheme = () => queuePreview(false)
    if (mq.addEventListener) mq.addEventListener('change', onScheme)
  }
  function drawPreview() {
    previewRaf = 0
    const l = current()
    if (!l || grid.hidden) return
    const x = samplesOf(l) || new Float32Array(0)
    const dpr = window.devicePixelRatio || 1
    const w = Math.max(1, prev.clientWidth)
    const hh = Math.max(1, prev.clientHeight)
    if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(hh * dpr)) {
      canvas.width = Math.round(w * dpr)
      canvas.height = Math.round(hh * dpr)
    }
    const g = canvas.getContext('2d')
    if (!g) return
    const waveC = colorOf('--gp-wave', '#a9620a')
    const peakC = colorOf('--gp-peak', '#eebd5c')
    const centerC = colorOf('--gp-center', 'rgba(94,52,19,.25)')
    g.setTransform(dpr, 0, 0, dpr, 0, 0)
    g.clearRect(0, 0, w, hh)
    const mid = hh / 2
    g.fillStyle = centerC
    g.fillRect(0, Math.round(mid) - 0.5, w, 1)
    const n = x.length
    let peak = 0
    for (let i = 0; i < n; i++) { const a = Math.abs(x[i]); if (a > peak) peak = a }
    const scale = (mid - 4) / Math.max(0.25, peak)
    // peaks (min/max) soft, loudness (RMS) strong: the same reading as the big waveform
    const cols = Math.max(1, Math.floor(w))
    const rms = new Float32Array(cols)
    g.fillStyle = peakC
    for (let c = 0; c < cols; c++) {
      const a = Math.floor((c / cols) * n)
      const b = Math.max(a + 1, Math.floor(((c + 1) / cols) * n))
      let lo = 0
      let hi = 0
      let sq = 0
      let k = 0
      for (let i = a; i < b && i < n; i++) { const v = x[i]; if (v < lo) lo = v; if (v > hi) hi = v; sq += v * v; k++ }
      rms[c] = k ? Math.sqrt(sq / k) : 0
      const y1 = mid - hi * scale
      const y2 = mid - lo * scale
      g.fillRect(c, y1, 1, Math.max(1, y2 - y1))
    }
    g.fillStyle = waveC
    for (let c = 0; c < cols; c++) {
      const r = rms[c] * scale
      if (r > 0.25) g.fillRect(c, mid - r, 1, r * 2)
    }
    const sec = n / SR
    lenTag.textContent = sec < 1 ? `${Math.round(sec * 1000)} ms` : `${sec.toFixed(2)} s`
  }
  function queuePreview(fresh) {
    if (fresh && !reduced()) { prev.classList.remove('gp-fresh'); void prev.offsetWidth; prev.classList.add('gp-fresh') }
    if (!previewRaf) previewRaf = requestAnimationFrame(drawPreview)
  }
  const ro = typeof ResizeObserver === 'function' ? new ResizeObserver(() => queuePreview(false)) : null
  if (ro) ro.observe(prev)

  // ------------------------------------------------------------- render ----
  function showEmpty(kind) {
    grid.hidden = true
    emptyBox.hidden = false
    // the card says it all: no title above it repeating it, no Play key with nothing to play
    head.hidden = true
    desc.hidden = true
    playBtn.disabled = true
    auto.el.hidden = true
    const s = S()
    if (kind === 'nogen') {
      emptyBox.innerHTML = `${EMPTY_ART}<h3>Generators are not loaded</h3><p>The generator engine (kit/gen) did not load. Close the app and open it again.</p>`
      return
    }
    if (kind === 'nosound') {
      emptyBox.innerHTML = `${EMPTY_ART}<h3>No sound open</h3><p>Open a sound, or make a new one, to create a sound from scratch in it.</p>`
      return
    }
    const sel = layerOf(s.sound, s.layerId)
    const reuse = sel && sel.kind === 'notes' && !(sel.notes || []).length && !(sel.fx || []).length
    emptyBox.innerHTML = `${EMPTY_ART}<h3>Make a sound from scratch</h3><p>A Generator layer builds one for you: coins, jumps, lasers, explosions, power-ups and more. Pick a kind, then shape it with sliders.</p>`
    const add = button({ label: reuse ? 'Start with a Generator' : 'Add a Generator layer', icon: 'wand', kind: 'gold' })
    add.addEventListener('click', addGenLayer)
    emptyBox.append(add)
    const gens = (s.sound.layers || []).filter((l) => l.kind === 'gen')
    if (gens.length) {
      const p = h('p', '', {}, 'Or edit a Generator layer this sound already has:')
      p.style.margin = '10px 0 0'
      const row = h('div', 'gp-empty-list')
      for (const l of gens) {
        const b = button({ label: l.name || nameOf(l.gen && l.gen.type), icon: 'wand', size: 'sm' })
        b.addEventListener('click', () => store.set({ layerId: l.id }))
        row.append(b)
      }
      emptyBox.append(p, row)
    }
  }

  function render(keys) {
    if (destroyed) return
    if (keys && ![...keys].some((k) => RELEVANT.includes(k))) return
    const s = S()
    if (!G()) { showEmpty('nogen'); return }
    if (!s.sound) { showEmpty('nosound'); return }
    const l = current()
    if (!l) { showEmpty('nolayer'); return }

    if (!tileEls.size) buildTiles()
    if (s.soundId !== lastSoundId) { lastSoundId = s.soundId; clock.reset() }
    emptyBox.hidden = true
    head.hidden = false
    grid.hidden = false
    auto.el.hidden = false
    playBtn.disabled = false
    if (!playing) paintPlay(false)

    const gen = l.gen
    const full = isFull(gen)
    const cat = catOf(gen.type)

    // description
    let d = ''
    try { d = G().describe(gen) } catch { d = nameOf(gen.type) }
    desc.hidden = false
    desc.textContent = d
    if (d !== lastDesc && lastDesc && !reduced()) { desc.classList.remove('gp-pop'); void desc.offsetWidth; desc.classList.add('gp-pop') }
    lastDesc = d

    // tiles
    for (const [type, b] of tileEls) b.setAttribute('aria-pressed', String(type === gen.type))

    // friendly sliders
    const key = `${l.id}|${gen.type}|${full ? 'full' : 'simple'}`
    if (key !== lastKey) { buildFriendly(l); lastKey = key }
    else {
      const p = simpleParams(gen)
      for (const [k, c] of ctrls) if (!c.busy) c.set(p[k])
    }
    if (full || !cat) {
      shapeH.innerHTML = `Shape it <small>${gen.type === G().SYNTH ? 'A raw synth sound' : 'Using the advanced settings'}</small>`
      note.hidden = false
      note.innerHTML = gen.type === G().SYNTH
        ? `${icon('info')}<p>This is a raw synth sound: every setting is under <b>Advanced</b>. Pick a kind above to start from friendly sliders instead.</p>`
        : `${icon('info')}<p>This ${esc(cat ? cat.name : '')} sound now uses the advanced settings below, so the simple sliders are put away.</p>`
      if (gen.type !== G().SYNTH) {
        const back = button({ label: 'Back to simple sliders', icon: 'undo', size: 'sm' })
        back.addEventListener('click', backToSimple)
        note.append(back)
      }
      if (!advOpen) setAdv(true)
    } else {
      shapeH.innerHTML = `Shape it <small>${esc(cat.what)}</small>`
      note.hidden = true
      note.replaceChildren()
    }

    // advanced
    if (advOpen || advCtrls.size) {
      if (lastAdvKey !== l.id || !advCtrls.size) { buildAdvanced(l); lastAdvKey = l.id }
      else {
        const p = fullParams(gen)
        for (const [k, c] of advCtrls) if (!c.busy) c.set(p[k])
      }
    }

    // key
    const pk = projectKey()
    snapTog.el.hidden = !pk
    if (pk) {
      keyNotes.textContent = pk.map(PC_NAME).join(' ')
      snapTog.set(snapPref)
    }

    // preview
    const waveKey = JSON.stringify([l.id, gen, l.fx || [], l.gainDb])
    if (waveKey !== lastWaveKey) { queuePreview(Boolean(lastWaveKey) && !ctrlsBusy()); lastWaveKey = waveKey }
  }
  const ctrlsBusy = () => [...ctrls.values(), ...advCtrls.values()].some((c) => c.busy)

  // ------------------------------------------------------------- wiring ----
  playBtn.addEventListener('click', play)
  prev.addEventListener('click', play)
  prev.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); e.stopPropagation(); play() } })
  rollBtn.addEventListener('click', randomize)
  mutBtn.addEventListener('click', mutate)
  advBtn.addEventListener('click', () => setAdv(!advOpen))
  const off = store.on('change', render)
  render(null)

  return {
    play,
    randomize,
    mutate,
    destroy() {
      destroyed = true
      off()
      offAudio()
      if (ro) ro.disconnect()
      cancelAnimationFrame(previewRaf)
      root.remove()
    },
  }
}

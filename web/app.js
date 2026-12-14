// Sound Workbench 2: the app shell (CONTRACT-2.md, "UI"). Owner: agent integrator.
//
// A sound editor for game developers, with no LLM inside: upload sounds, edit parts of them,
// or make them from scratch. Outposts is the built-in first project (its 23 moments, today's
// files, the 69 drafts, picks, play-throughs, the streak); any other game is a project with
// its own slots.
//
// This file loads the kit and every module, mounts them on one store, and builds what no module
// owns: the wood top bar, the rail's tabs, the sound header (name, slot, loudness, check badges,
// Save, Export), the editor's empty state, the detail tabs, the transport, the keyboard, drops,
// and the unsaved-changes guard. The Slots tab and the slot view are web/views/slots.js.
//
// window.SW = { store, audio, kit, api, ctx, lib, mods, slots, outposts, shell } for the tests and
// the demo recording. core/audio.js dispatches `sw:play` on every play.

const SR = 44100
const $ = (sel, root = document) => root.querySelector(sel)
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c])
const reduced = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches
const clamp = (x, a, b) => Math.min(b, Math.max(a, x))
const TABS = ['notes', 'generate', 'effects']
const TAB_PANEL = { notes: 'tabNotes', generate: 'tabGenerate', effects: 'tabEffects' }
const TIERS = ['big', 'small', 'notice', 'tap']
const TIER_WHAT = {
  big: 'The loudest: wins, level-ups, big rewards.',
  small: 'Pickups, jumps, everyday actions.',
  notice: 'Warnings and refusals: heard, never loud.',
  tap: 'The quietest: buttons, taps, menus.',
  none: 'Left at its own loudness.',
}
const PREFS_KEY = 'sw.shell'
const SEQ_LABEL = 'Play in context'
// The four ways to start a sound: the top bar's New sound key and the empty editor offer the same.
const NEW_WAYS = [
  { value: 'gen', label: 'Generate', icon: 'wand', face: '#b79cf0', what: 'Coin, laser, jump, explosion: pick a kind and roll the dice.' },
  { value: 'notes', label: 'Compose with notes', icon: 'note', face: '#ffc93c', what: 'Draw notes on a grid with nine instruments.' },
  { value: 'upload', label: 'Upload a file', icon: 'upload', face: '#77c8e8', what: 'WAV, MP3, OGG and more. Then cut, fade and add effects.' },
  { value: 'empty', label: 'Empty sound', icon: 'layers', face: '#ffdb96', what: 'Start blank, then add notes, a generator or a file as layers.' },
]
// a left arrow in the controls' icon style (controls.js has none)
const BACK_ICON = '<svg class="swc-ic" viewBox="0 0 20 20" aria-hidden="true" focusable="false"><path d="M15.4 10H4.6M9 5.6L4.6 10 9 14.4" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/></svg>'

function fmtClock(s) {
  if (!Number.isFinite(s) || s < 0) s = 0
  const m = Math.floor(s / 60)
  const r = s - m * 60
  return `${m}:${r.toFixed(2).padStart(5, '0')}`
}

function fatal(title, err) {
  const f = $('#fatal')
  const detail = err && err.message ? err.message : String(err || '')
  f.innerHTML = `<div><h2>${esc(title)}</h2><p>Close Sound Workbench and open it again. If it happens again, this is what went wrong:</p><p><code>${esc(detail)}</code></p></div>`
  f.hidden = false
  $('#app').hidden = true
  $('#boot').hidden = true
  console.error(err)
}

function loadPrefs() {
  try { return JSON.parse(localStorage.getItem(PREFS_KEY) || '{}') || {} } catch { return {} }
}

// ======================================================================= boot ====
async function boot() {
  const imp = (path) => import(path).catch((e) => { throw new Error(`${path} did not load: ${e.message}`) })
  const [coreStore, coreAudio, api, C, waveM, tracksM, rollM, chainM, genM, lib, slotsM, outpostsM, checksM] = await Promise.all([
    imp('/web/core/store.js'), imp('/web/core/audio.js'), imp('/web/core/api.js'), imp('/web/editor/controls.js'),
    imp('/web/editor/wave.js'), imp('/web/editor/tracks.js'), imp('/web/editor/roll.js'), imp('/web/editor/chain.js'),
    imp('/web/editor/gen-panel.js'), imp('/web/library.js'), imp('/web/views/slots.js'), imp('/web/views/outposts.js'),
    imp('/web/views/checks.js'),
  ])
  const names = ['render', 'checks', 'moments', 'candidates', 'language', 'notes', 'gen', 'sound', 'wav']
  const loaded = await Promise.all([...names.map((n) => imp(`/kit/${n}.js`)), imp('/kit/fx/index.js')])
  const kit = {}
  names.forEach((n, i) => { kit[n] = loaded[i] })
  kit.fx = loaded[names.length]

  const { audio } = coreAudio
  const TIER_UI = checksM.TIER_UI
  const store = coreStore.createStore({ api, kit })
  const ctx = { store, audio, api, kit }
  const prefs = loadPrefs()
  // what was open when the window last closed (read now: the views below overwrite prefs as they start)
  const startView = prefs.mainView
  const startSounds = { ...(prefs.lastSound || {}) }
  const st = () => store.get()
  const say = (msg, opts) => C.toast(msg, opts)
  const savePrefs = (patch) => { Object.assign(prefs, patch); try { localStorage.setItem(PREFS_KEY, JSON.stringify(prefs)) } catch { /* private mode */ } }

  store.set({
    railTab: prefs.railTab === 'library' ? 'library' : 'slots',
    streak: clamp(Number(prefs.streak) || 1, 1, 8),
    mainView: 'slot',
    slotId: null,
    picks: {},
  })
  audio.setPhone(Boolean(prefs.phone))
  const vol0 = Number.isFinite(prefs.volume) ? clamp(prefs.volume, 0, 1) : 0.8
  audio.setVolume(vol0 * vol0)

  const outposts = outpostsM.createOutposts(ctx)
  const mods = {}

  // ------------------------------------------------------------------ top bar --
  const top = $('#topControls')
  const phone = C.toggle({
    label: 'Hear on a phone', value: Boolean(prefs.phone), cls: 'top-phone',
    title: 'Hear on a phone\nPlay everything the way a phone speaker does: no deep bass, no sparkle on top.',
    onChange: (v) => { audio.unlock(); audio.setPhone(v); savePrefs({ phone: v }) },
  })
  const vol = C.slider({
    label: 'Volume', min: 0, max: 1, step: 0.01, value: vol0, default: 0.8, unit: '%', cls: 'top-vol', compact: true,
    onInput: (v) => { audio.setVolume(v * v); savePrefs({ volume: v }) },
  })
  const volWrap = document.createElement('div')
  volWrap.className = 'top-volume'
  volWrap.innerHTML = C.icon('louder')
  volWrap.append(vol.el)
  top.append(phone.el, volWrap)

  // + New sound: always there, in every project and both views
  const newBtn = C.button({ label: 'New sound', icon: 'plus', kind: 'gold', cls: 'top-new-btn', title: 'New sound\nGenerate one, compose with notes, upload a file, or start empty.' })
  newBtn.setAttribute('aria-haspopup', 'menu')
  newBtn.addEventListener('click', (e) => {
    if (!st().project) { say('Open a game first.', { kind: 'error' }); return }
    const byMouse = e.detail > 0
    C.menu(newBtn, NEW_WAYS.map(({ value, label, icon, what }) => ({ value, label, icon, what })), {
      minWidth: 300,
      // the menu hands focus back to this key; after a mouse pick, Space should play, not press it
      onPick: (v) => { if (byMouse) newBtn.blur(); newSound(v) },
    })
  })
  $('#topNew').append(newBtn)
  /** Start a new sound one of the four ways (the same code for the top bar and the empty editor). */
  function newSound(way) {
    if (way === 'gen') return lib.openNewSound(ctx, 'gen')
    if (way === 'upload') return lib.openNewSound(ctx, 'upload')
    // Compose and Empty make the same blank sound; Compose opens on the note grid, Empty on its layers.
    return lib.openNewSound(ctx, 'empty').then((saved) => {
      if (saved && way === 'empty' && st().soundId === saved.id) store.set({ detailTab: 'effects' })
      return saved
    })
  }

  // --------------------------------------------------------------- rail tabs --
  const railSeg = C.segmented({
    ariaLabel: 'Left panel', options: [['slots', 'Slots', 'layers'], ['library', 'Library', 'folder']],
    value: st().railTab, onChange: (v) => store.set({ railTab: v }),
  })
  $('#railTabs').append(railSeg.el)
  function showRail() {
    const t = st().railTab
    $('#railSlots').hidden = t !== 'slots'
    $('#railLibrary').hidden = t !== 'library'
    railSeg.set(t)
    savePrefs({ railTab: t })
  }

  // ------------------------------------------------------------- detail tabs --
  const dtSeg = C.segmented({
    ariaLabel: 'Edit with', options: [['notes', 'Notes', 'note'], ['generate', 'Generate', 'wand'], ['effects', 'Effects', 'sliders']],
    value: st().detailTab, onChange: (v) => { tabByBar = true; store.set({ detailTab: v }) },
  })
  $('#dtTabs').append(dtSeg.el)
  let tabByBar = false
  let openedAt = -1e9
  const lastDown = { el: null, t: 0 }
  const noteDown = (e) => { lastDown.el = e.target instanceof Element ? e.target : null; lastDown.t = performance.now() }
  window.addEventListener('pointerdown', noteDown, true)
  window.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') noteDown(e) }, true)
  function showTab() {
    const t = TABS.includes(st().detailTab) ? st().detailTab : 'effects'
    for (const x of TABS) $(`#${TAB_PANEL[x]}`).hidden = x !== t
    dtSeg.set(t)
    paintHint()
    if (!tabByBar) maybeReveal()
    tabByBar = false
  }
  function paintHint() {
    const s = st().sound
    const t = st().detailTab
    const hint = $('#dtHint')
    if (!s) { hint.textContent = ''; return }
    const layer = s.layers.find((l) => l.id === st().layerId)
    if (t === 'effects') {
      const target = st().fxTarget && st().fxTarget !== 'master' ? s.layers.find((l) => l.id === st().fxTarget) : null
      hint.innerHTML = target ? `Effects on one layer: <b>${esc(target.name)}</b>` : 'Effects on <b>the whole sound</b>'
    } else if (t === 'notes') {
      hint.innerHTML = layer && layer.kind === 'notes' ? `Editing the layer <b>${esc(layer.name)}</b>` : 'Pick a notes layer above, or add one'
    } else {
      // with no generator layer picked, the Generate panel shows its own empty state
      hint.innerHTML = layer && layer.kind === 'gen' ? `Editing the layer <b>${esc(layer.name)}</b>` : ''
    }
  }
  /**
   * Scroll the panel into view only when he asked for it: the waveform's '+ Effect', a layer's
   * effects badge, or a layer he just added. Selecting or muting a lane leaves the page where it is.
   */
  function maybeReveal() {
    const asked = lastDown.el && performance.now() - lastDown.t < 1500 && lastDown.el.closest('.wv-act[data-act="effect"], .tr-fx, .tr-mi, .tr-addbtn')
    if (asked && performance.now() - openedAt > 900) revealDetail()
  }
  /** Bring the detail panel into view when it is mostly hidden. */
  function revealDetail() {
    if (st().mainView !== 'editor' || !st().sound) return
    const main = $('#main')
    const det = $('#detail')
    const mr = main.getBoundingClientRect()
    const dr = det.getBoundingClientRect()
    const visible = Math.min(dr.bottom, mr.bottom) - Math.max(dr.top, mr.top)
    if (visible > 170) return
    const head = $('#soundHead').offsetHeight || 0
    const top = main.scrollTop + (dr.top - mr.top) - head - 10
    main.scrollTo({ top: Math.max(0, top), behavior: reduced() ? 'auto' : 'smooth' })
  }

  // --------------------------------------------------------- the main views ----
  const scrollOf = { slot: 0, editor: 0 }
  let shownView = null
  function showView() {
    const v = st().mainView === 'editor' ? 'editor' : 'slot'
    if (v === shownView) return
    const main = $('#main')
    if (shownView) scrollOf[shownView] = main.scrollTop
    $('#slotView').hidden = v !== 'slot'
    $('#editor').hidden = v !== 'editor'
    main.dataset.view = v
    shownView = v
    main.scrollTop = scrollOf[v] || 0
    savePrefs({ mainView: v })
    if (!reduced()) {
      const el = v === 'slot' ? $('#slotView') : $('#editor')
      el.classList.remove('view-in')
      void el.offsetWidth
      el.classList.add('view-in')
    }
  }
  function showEditorBody() {
    const has = Boolean(st().sound)
    $('#edWork').hidden = !has
    $('#edEmpty').hidden = has
    $('#editor').classList.toggle('is-empty', !has)
  }

  // Registered before the modules mount, so the panels are visible when they hear the change.
  store.on('change', (keys) => {
    if (keys.has('railTab')) showRail()
    if (keys.has('soundId') && st().soundId) {
      // a different sound: start at the top of the editor
      openedAt = performance.now()
      scrollOf.editor = 0
      if (shownView === 'editor') $('#main').scrollTop = 0
    }
    if (keys.has('detailTab')) showTab()
    else if ((keys.has('fxRegion') && st().fxRegion) || keys.has('fxTarget') || keys.has('layerId')) maybeReveal()
    if (keys.has('slotId')) { scrollOf.slot = 0; if (shownView === 'slot') $('#main').scrollTop = 0 }
    if (keys.has('soundId') && st().soundId) store.set({ mainView: 'editor' })
    if (keys.has('mainView')) showView()
    if (keys.has('sound') || keys.has('soundId')) showEditorBody()
    if (keys.has('layerId') || keys.has('fxTarget') || keys.has('sound')) paintHint()
  })
  showRail()
  showTab()
  showView()
  showEditorBody()

  // ------------------------------------------------------------ the modules ----
  mods.switcher = lib.mountProjectSwitcher($('#psw'), ctx)
  mods.library = lib.mountLibrary($('#railLibrary'), ctx)
  mods.tracks = tracksM.mount($('#tracks'), ctx)
  mods.wave = waveM.mount($('#wave'), ctx)
  mods.roll = rollM.mount($('#tabNotes'), ctx)
  mods.gen = genM.mount($('#tabGenerate'), ctx)
  mods.chain = chainM.mount($('#tabEffects'), ctx)
  const slots = slotsM.mountSlots(ctx, { rail: $('#railSlots'), view: $('#slotView'), outposts, playSequence: (id, mode) => playSequence(id, mode) })

  // A click on the library row of the sound that is already open goes back to the editor.
  $('#railLibrary').addEventListener('click', (e) => {
    const row = e.target.closest('.lib-row.is-open')
    if (row && e.target.closest('.lib-open')) store.set({ mainView: 'editor' })
  })

  // ====================================================== editor empty state ====
  const empty = $('#edEmpty')
  empty.innerHTML = `
    <div class="ee">
      <svg class="ee-art" viewBox="0 0 220 84" aria-hidden="true">
        <path d="M8 46h22l8-22 11 40 10-52 10 52 8-30 7 12h16" fill="none" stroke="currentColor" stroke-width="4" stroke-linecap="round" stroke-linejoin="round" opacity=".5"/>
        <rect x="108" y="16" width="44" height="52" rx="10" fill="#ffc93c" stroke="#2e1a0c" stroke-width="3.5"/>
        <circle cx="130" cy="36" r="9" fill="#fffaf0" stroke="#2e1a0c" stroke-width="3"/><path d="M130 36l4-6" stroke="#2e1a0c" stroke-width="3" stroke-linecap="round"/>
        <rect x="118" y="52" width="24" height="7" rx="3.5" fill="#9ee85f" stroke="#2e1a0c" stroke-width="2.5"/>
        <path d="M152 42h10l6-14 8 28 6-20 6 8h18" fill="none" stroke="#a9620a" stroke-width="4" stroke-linecap="round" stroke-linejoin="round"/>
        <path d="M196 10l2.6 6.6 6.6 2.6-6.6 2.6-2.6 6.6-2.6-6.6-6.6-2.6 6.6-2.6z" fill="#ffc93c" stroke="#2e1a0c" stroke-width="2.2" stroke-linejoin="round"/>
      </svg>
      <h2>Make a sound</h2>
      <p class="ee-sub">Three ways in. Every change is a step you can undo, and the original file is never touched.</p>
      <div class="ee-ways">
        ${NEW_WAYS.filter((w) => w.value !== 'empty').map((w) => `<button type="button" class="ee-way" data-way="${w.value}" style="--face:${w.face}">${C.icon(w.icon)}<b>${esc(w.label)}</b><small>${esc(w.what)}</small></button>`).join('')}
      </div>
      <p class="ee-or"><button type="button" class="ee-blank" data-way="empty">Start with an empty sound</button>, or open one from the Library or a slot on the left. You can also drop files anywhere.</p>
    </div>`
  empty.addEventListener('click', (e) => {
    const b = e.target.closest('[data-way]')
    if (b) newSound(b.dataset.way)
  })

  // ============================================================ sound header ====
  const head = $('#soundHead')
  let saving = null       // the save on its way (doSave)
  let saveAgain = false   // Save was asked for again while it was on its way
  let fixes = {}          // check id -> its one-step cure, for the pills on show
  head.innerHTML = `
    <div class="sh-row">
      <span class="sh-back"></span>
      <label class="sh-namebox"><span class="sr-only">Sound name</span><input class="sh-name" id="shName" type="text" maxlength="120" spellcheck="false" autocomplete="off"></label>
      <i class="sh-dirty" aria-hidden="true" title="Not saved yet"></i>
      <span class="sh-slot"></span>
      <span class="sh-tier"></span>
      <span class="sh-grow"></span>
      <span class="sh-acts"></span>
    </div>
    <div class="sh-checks" role="list" aria-label="Checks"></div>`
  const nameIn = $('#shName')
  const saveBtn = C.button({ label: 'Save', icon: 'check', kind: 'gold', cls: 'sh-save', title: 'Save\nCtrl+S', onClick: () => doSave() })
  const exportBtn = C.button({ label: 'Export', icon: 'download', cls: 'sh-export' })
  exportBtn.insertAdjacentHTML('beforeend', `<span class="sh-chev">${C.icon('chevron')}</span>`)
  exportBtn.setAttribute('aria-haspopup', 'menu')
  exportBtn.addEventListener('click', () => {
    const n = (st().sounds || []).length
    C.menu(exportBtn, [
      { value: 'one', label: 'Export this sound', icon: 'download', what: 'WAV, MP3 or OGG, exactly as you hear it now.' },
      { value: 'all', label: `Export all ${n} sound${n === 1 ? '' : 's'}`, icon: 'folder', what: `Every saved sound in ${st().project ? st().project.name : 'this project'}, in one go.`, disabled: !n },
    ], {
      placement: 'bottom-end', minWidth: 270,
      onPick: (v) => { if (v === 'one') lib.openExport(ctx); else lib.exportAll(ctx, st().sounds) },
    })
  })
  head.querySelector('.sh-acts').append(saveBtn, exportBtn)

  let slotDD = null
  let tierDD = null
  let slotKey = ''
  function buildSlotDD() {
    const p = st().project
    const slotsList = p ? (p.kind === 'outposts' ? outposts.MOMENTS.map((m) => ({ id: m.id, name: m.name, what: m.what })) : p.slots || []) : []
    const key = JSON.stringify([p && p.id, slotsList.map((s) => [s.id, s.name])])
    if (key === slotKey && slotDD) return
    slotKey = key
    const opts = [['', 'No slot', 'Not used by the game yet.'], ...slotsList.map((s) => [s.id, s.name, s.what || ''])]
    const cur = st().sound ? st().sound.slot || '' : ''
    const dd = C.dropdown({
      label: p && p.kind === 'outposts' ? 'Moment' : 'Slot', options: opts, value: cur, size: 'sm', cls: 'sh-dd',
      title: 'Where the game plays it\nIts loudness follows the slot.',
      onChange: async (v) => {
        const s = st().sound
        if (!s) return
        try { await lib.assignSlot(ctx, s.id, v || null) } catch (e) { say(e.message, { kind: 'error' }); paintHead() }
      },
    })
    const box = head.querySelector('.sh-slot')
    box.replaceChildren(dd.el)
    slotDD = dd
  }
  function buildTierDD() {
    const opts = [...TIERS, 'none'].map((t) => {
      const ti = t !== 'none' && kit.language ? kit.language.TIERS[t] : null
      return [t, TIER_UI[t], ti ? `${TIER_WHAT[t]} Leveled to ${ti.db} dB.` : TIER_WHAT[t]]
    })
    tierDD = C.dropdown({
      label: 'Loudness', options: opts, value: 'none', size: 'sm', cls: 'sh-dd',
      title: 'Loudness\nEvery sound of the same weight plays at the same level, so nothing jumps out.',
      onChange: (v) => {
        store.edit(`Loudness: ${TIER_UI[v]}`, (d) => { d.tier = v === 'none' ? null : v })
      },
    })
    head.querySelector('.sh-tier').replaceChildren(tierDD.el)
  }
  buildTierDD()

  function paintHead() {
    const s = st().sound
    const p0 = st().project
    document.title = s ? `${st().dirty ? '• ' : ''}${s.name} · ${p0 ? p0.name : ''} — Sound Workbench` : p0 ? `${p0.name} — Sound Workbench` : 'Sound Workbench'
    head.hidden = !s
    if (!s) return
    if (document.activeElement !== nameIn) nameIn.value = s.name
    head.classList.toggle('is-dirty', Boolean(st().dirty))
    buildSlotDD()
    slotDD.set(s.slot || '')
    tierDD.set(s.tier || 'none')
    saveBtn.disabled = !st().dirty || Boolean(saving)
    saveBtn.classList.toggle('swc-gold', Boolean(st().dirty) || Boolean(saving))
    saveBtn.classList.toggle('is-busy', Boolean(saving))
    saveBtn.querySelector('span').textContent = saving ? 'Saving' : st().dirty ? 'Save' : 'Saved'
    // back to its slot: a ← key (the slot's name is already in the dropdown beside it)
    const back = head.querySelector('.sh-back')
    const p = st().project
    const slot = s.slot && p ? (p.kind === 'outposts' ? outposts.byId[s.slot] : (p.slots || []).find((x) => x.id === s.slot)) : null
    if (slot) {
      const key = `${slot.id}|${slot.name}`
      if (back.dataset.slot !== key) {
        const b = C.button({ label: `Back to ${slot.name}`, iconOnly: true, size: 'sm', kind: 'ghost', cls: 'sh-backbtn', title: `Back to ${slot.name}\nHear it beside the other sounds for this ${p.kind === 'outposts' ? 'moment' : 'slot'}, and pick one.`, onClick: () => slots.selectSlot(slot.id) })
        b.innerHTML = BACK_ICON
        back.replaceChildren(b)
        back.dataset.slot = key
      }
    } else if (back.dataset.slot) { back.replaceChildren(); delete back.dataset.slot }
  }

  nameIn.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { e.preventDefault(); nameIn.blur() }
    else if (e.key === 'Escape') { e.preventDefault(); nameIn.value = st().sound ? st().sound.name : ''; nameIn.blur() }
  })
  nameIn.addEventListener('blur', async () => {
    const s = st().sound
    const v = nameIn.value.trim()
    if (!s) return
    if (!v) { nameIn.value = s.name; return }
    if (v === s.name) return
    try { await lib.renameSound(ctx, s.id, v) } catch (e) { say(`Could not rename it: ${e.message}`, { kind: 'error' }); nameIn.value = s.name }
  })

  // ---- check badges (debounced: they measure the whole mix)
  let checkTimer = 0
  function scheduleChecks() {
    clearTimeout(checkTimer)
    checkTimer = setTimeout(paintChecks, 240)
  }
  function paintChecks() {
    const s = st().sound
    const box = head.querySelector('.sh-checks')
    if (!s) { box.innerHTML = ''; return }
    const r = store.render()
    const { list, note, silent } = checksM.checksForSound(kit, st().project, s, r ? r.mix : null)
    fixes = {}
    for (const c of list) {
      if (c.state !== 'bad') continue
      const f = checksM.fixFor(kit, c.id, r ? r.mix : null)
      if (f) fixes[c.id] = f
    }
    let html = silent ? checksM.silentHtml({ compact: true }) : checksM.pillsHtml(list, { compact: true, fixes })
    const len = r && r.mix ? r.mix.length / SR : 0
    html = `<span class="sh-len" title="Length">${C.icon('wave')}<b>${esc(checksM.fmtLen(len))}</b></span>${html}`
    if (note) html += `<span class="sh-note" tabindex="0" data-swc-tip="${esc(`Why only these checks\n${note}`)}">${C.icon('info')}<span>${esc(note)}</span></span>`
    if (r && r.error) html += `<span class="sh-err">${C.icon('warn')}<span>${esc(r.error)}</span></span>`
    box.innerHTML = html
  }
  // A failing pill's Fix key: one ordinary, undoable step at the end of the master chain.
  head.querySelector('.sh-checks').addEventListener('click', (e) => {
    const b = e.target.closest('.pill-fix')
    if (!b || b.disabled) return
    const f = fixes[b.dataset.fix]
    if (!f || !st().sound) return
    b.disabled = true
    const ok = store.edit(f.undo, (d) => { d.fx = [...(d.fx || []), { id: kit.sound.newId('o'), ...structuredClone(f.step) }] })
    if (ok) say(`${f.label}. Ctrl+Z takes it back.`, { kind: 'ok', duration: 2600 })
  })

  // One save at a time: while one is on its way, Save (the key, Ctrl+S) waits for it and asks for
  // at most one more, made only if the sound changed in the meantime. One toast per run.
  function doSave() {
    if (!st().sound) return Promise.resolve(null)
    if (document.activeElement === nameIn) nameIn.blur()
    if (saving) { saveAgain = true; return saving }
    saving = (async () => {
      let last = null
      try {
        for (;;) {
          const before = st().sound
          if (!before) break
          saveAgain = false
          last = (await store.save()) || last
          const now = st().sound
          const changed = Boolean(now && now !== before && now.id === before.id)
          // store.save() marks it clean, but an edit made while it was on its way is not saved yet
          if (changed && !st().dirty) store.set({ dirty: true })
          if (!(changed && saveAgain)) break
        }
        if (last) say(`Saved “${last.name}”`, { kind: 'ok', duration: 2200 })
      } catch (e) {
        say(`Could not save: ${e.message}`, { kind: 'error' })
      } finally {
        saving = null
        saveAgain = false
        paintHead()
      }
      return last
    })()
    paintHead()
    return saving
  }

  // =============================================================== transport ====
  const tp = $('#transport')
  tp.innerHTML = `
    <div class="tp-main"></div>
    <p class="tp-hint" aria-hidden="true"><kbd>1</kbd>–<kbd>5</kbd> play a sound · <kbd>Space</kbd> plays it again</p>
    <span class="tp-grow"></span>
    <div class="tp-ctx" hidden></div>`
  const tpMain = tp.querySelector('.tp-main')
  const playBtn = C.button({ label: 'Play', icon: 'play', kind: 'gold', iconOnly: true, cls: 'tp-play', title: 'Play\nSpace. Starts at the playhead.' })
  const loopBtn = C.button({ label: 'Loop', icon: 'loop', iconOnly: true, cls: 'tp-loop', pressed: Boolean(prefs.loop), title: 'Loop\nPlays it over and over; with a part selected, just that part.' })
  const timeEl = document.createElement('div')
  timeEl.className = 'tp-time'
  timeEl.innerHTML = '<b class="tp-now">0:00.00</b><span class="tp-of">/</span><span class="tp-len">0:00.00</span>'
  const undoBtn = C.button({ label: 'Undo', icon: 'undo', iconOnly: true, cls: 'tp-undo' })
  const redoBtn = C.button({ label: 'Redo', icon: 'redo', iconOnly: true, cls: 'tp-redo' })
  const liftEl = document.createElement('span')
  liftEl.className = 'tp-lift'
  liftEl.hidden = true
  liftEl.tabIndex = 0
  const sep = document.createElement('span')
  sep.className = 'tp-sep'
  tpMain.append(playBtn, loopBtn, timeEl, sep, undoBtn, redoBtn, liftEl)
  let loop = Boolean(prefs.loop)
  loopBtn.addEventListener('click', () => {
    loop = !loop
    loopBtn.setAttribute('aria-pressed', String(loop))
    savePrefs({ loop })
    if (tActive) { transportStop(); transportPlay() }
  })
  playBtn.addEventListener('click', () => transportToggle())
  undoBtn.addEventListener('click', () => store.undo())
  redoBtn.addEventListener('click', () => store.redo())

  let tActive = false     // the transport (not a card or a play-through) is what is playing
  let tStarting = false
  let tSound = null       // the id of the sound the transport is playing
  let tStartAt = 0        // where that play started: the playhead goes back there when it ends
  audio.onState(() => { if (!tStarting) { tActive = false; paintPlay() } })

  /** Semitones the streak lifts the notes of this sound by (only an Outposts check-in climbs). */
  function liftSemis(sound = st().sound) {
    const p = st().project
    if (!sound || !p || p.kind !== 'outposts' || sound.slot !== 'checkin') return 0
    return outposts.semisFor('checkin')
  }
  /** The largest lift any layer you hear really gets: notes the full step, files and generators at most a fifth. */
  function liftApplied(sound = st().sound) {
    const n = liftSemis(sound)
    if (!n || !sound) return 0
    const solo = sound.layers.some((l) => l.solo)
    const heard = sound.layers.filter((l) => (solo ? l.solo : !l.mute))
    let best = 0
    for (const l of heard) best = Math.max(best, l.kind === 'notes' ? n : outpostsM.fileLift(n))
    return best
  }
  function heardMix() {
    const s = st().sound
    const r = store.render()
    if (!s || !r) return null
    const semis = liftSemis(s)
    if (!semis) return r.mix
    try {
      return kit.sound.renderSound(s, { audio: (f) => store.getAudio(s.project, f), semitones: semis, fileSemitones: outpostsM.fileLift(semis) }).mix
    } catch { return r.mix }
  }
  /**
   * Play the open sound from the playhead (or loop the selected part). `restart`: the sound
   * changed while it played, so carry on from where it was with the new mix, quietly.
   */
  function transportPlay({ restart = false } = {}) {
    audio.unlock()
    const s = st().sound
    if (!s) return false
    const mix = heardMix()
    if (!mix || !mix.length) {
      if (restart) transportStop()
      else say('Nothing to hear yet. Add a layer, or some notes.')
      return false
    }
    const dur = mix.length / SR
    const sel = st().selection
    let from = 0
    let to
    if (loop && sel && sel.to > sel.from) { from = Math.min(sel.from, dur); to = Math.min(sel.to, dur) }
    else {
      const ph = Number(st().playhead) || 0
      if (restart && ph >= dur - 0.02 && !loop) { transportStop(); store.set({ playhead: 0 }); return false }
      from = ph > 0.005 && ph < dur - 0.02 ? ph : 0
    }
    if (!restart) tStartAt = from
    const startAt = Math.min(tStartAt, dur)
    const id = s.id
    tStarting = true
    tSound = id
    audio.play(mix, {
      from, to, loop, label: s.name,
      // a tick or the end of a sound that is no longer open must never move the new one's playhead
      onTick: (t) => { if (st().soundId === id && tSound === id) store.set({ playhead: Math.round(t * 10000) / 10000 }) },
      onEnd: () => { if (st().soundId === id && tSound === id) store.set({ playhead: startAt }) },
    })
    tStarting = false
    tActive = true
    paintPlay()
    return true
  }
  function transportStop() { clearTimeout(restartTimer); restartTimer = 0; if (tActive) audio.stop(); tActive = false; tSound = null; paintPlay() }
  function transportToggle() { if (tActive && audio.playing) transportStop(); else transportPlay() }
  // An edit while it plays: hear the new mix from the same spot (at most ~12 times a second during a drag).
  let restartTimer = 0
  function restartSoon() {
    if (restartTimer) return
    restartTimer = setTimeout(() => {
      restartTimer = 0
      if (tActive && audio.playing && tSound && st().soundId === tSound) transportPlay({ restart: true })
    }, 80)
  }
  function paintPlay() {
    const on = tActive && audio.playing
    playBtn.innerHTML = C.icon(on ? 'stop' : 'play')
    playBtn.setAttribute('aria-label', on ? 'Stop' : 'Play')
    C.tooltip(playBtn, on ? 'Stop\nSpace' : 'Play\nSpace. Starts at the playhead.')
    playBtn.classList.toggle('is-on', on)
    playBtn.disabled = !st().sound
  }
  function paintTime() {
    const r = st().sound ? store.render() : null
    const len = r && r.mix ? r.mix.length / SR : 0
    timeEl.querySelector('.tp-now').textContent = fmtClock(Number(st().playhead) || 0)
    timeEl.querySelector('.tp-len').textContent = fmtClock(len)
  }
  function paintHistory() {
    const h = store.history()
    const u = h.past[h.past.length - 1]
    const r = h.future[0]
    undoBtn.disabled = !u
    redoBtn.disabled = !r
    C.tooltip(undoBtn, u ? `Undo: ${u}\nCtrl+Z` : 'Nothing to undo')
    C.tooltip(redoBtn, r ? `Redo: ${r}\nCtrl+Y` : 'Nothing to redo')
  }
  function paintLift() {
    const n = liftApplied()
    const full = liftSemis()
    liftEl.hidden = !n
    if (n) {
      liftEl.innerHTML = `${C.icon('up')}<span>+${n} st</span>`
      // notes climb the whole step; files and generated sounds play faster and stop at a fifth
      const capped = outpostsM.fileLift(full) < full && st().sound.layers.some((l) => l.kind !== 'notes')
      const files = capped ? ` Files and generated sounds stop at a fifth (+${outpostsM.fileLift(full)}).` : ''
      C.tooltip(liftEl, `Streak day ${outposts.streak()}\nThe check-in climbs with the streak: Play lifts it ${n} semitone${n === 1 ? '' : 's'}.${files} The waveform shows day 1.`)
    }
    fitSteps()
  }
  // In the slot view the keys above play the hidden editor sound, so only the slot's own help shows.
  function paintTransportView() {
    const slotView = st().mainView !== 'editor'
    tp.classList.toggle('is-slot', slotView)
    fitSteps()
  }

  // ---- Outposts: streak, play-throughs
  const ctxBox = tp.querySelector('.tp-ctx')
  const streakOpts = Array.from({ length: 8 }, (_, i) => [i + 1, String(i + 1)])
  const streakSeg = C.segmented({ label: 'Streak', options: streakOpts, value: st().streak, size: 'sm', cls: 'tp-streak-seg', onChange: (v) => setStreak(v) })
  const streakDD = C.dropdown({ options: streakOpts.map(([v]) => [v, `Day ${v}`, v === 1 ? 'Day one: the check-in at its own pitch.' : `The check-in ${outposts.stepFor(v)} semitones up.`]), value: st().streak, size: 'sm', cls: 'tp-streak-dd', title: 'Check-in streak\nThe check-in climbs one step with each day of the streak.', onChange: (v) => setStreak(v) })
  C.tooltip(streakSeg.el.querySelector('.swc-seg-label') || streakSeg.el, 'Check-in streak\nThe check-in climbs one step with each day of the streak.')
  const seqs = outposts.SEQUENCES
  let seqId = seqs.some((s) => s.id === prefs.seqId) ? prefs.seqId : seqs[0] ? seqs[0].id : null
  let seqMode = prefs.seqMode === 'today' ? 'today' : 'picks'
  const seqDD = C.dropdown({
    options: seqs.map((s) => [s.id, s.name, s.steps.map(([m]) => outposts.byId[m] ? outposts.byId[m].name : m).join(' → ')]), value: seqId, size: 'sm', cls: 'tp-seq',
    title: 'Play in context\nA short stretch of real play, so you hear a sound beside the ones around it.',
    onChange: (v) => { seqId = v; savePrefs({ seqId: v }); paintSteps() },
  })
  const modeSeg = C.segmented({ ariaLabel: 'Which sounds', options: [['today', 'Today'], ['picks', 'Picks']], value: seqMode, size: 'sm', cls: 'tp-mode', title: 'Which sounds\nToday: what the game ships now. Picks: your picks, and the sound open in the editor for its moment.', onChange: (v) => { seqMode = v; savePrefs({ seqMode: v }); paintSteps() } })
  // Play in context is a toggle: while a play-through runs it reads Stop. Both words sit in one
  // grid cell, so the key keeps the width of the longer one and nothing beside it moves.
  const ctxPlay = C.button({ label: SEQ_LABEL, kind: 'gold', cls: 'tp-ctxplay', onClick: () => { if (seqPlaying()) audio.stop(); else playSequence() } })
  ctxPlay.innerHTML = `<span class="cp-lab"><span class="cp-a">${C.icon('play')}<span>${SEQ_LABEL}</span></span><span class="cp-b">${C.icon('stop')}<span>Stop</span></span></span>`
  const stepsEl = document.createElement('ol')
  stepsEl.className = 'tp-steps'
  stepsEl.setAttribute('aria-label', 'What plays')
  ctxBox.append(streakSeg.el, streakDD.el, seqDD.el, modeSeg.el, ctxPlay, stepsEl)

  function setStreak(v) {
    const n = clamp(Number(v) || 1, 1, 8)
    store.set({ streak: n })
    savePrefs({ streak: n })
    streakSeg.set(n)
    streakDD.set(n)
    paintLift()
  }
  const seqPlaying = () => audio.playing && String(audio.label || '').startsWith(SEQ_LABEL)
  let seqTimers = []
  let seqToken = 0
  function stepWhat(s) {
    if (!s) return 'nothing to play'
    return s.from === 'editing' ? 'the sound open in the editor' : s.from === 'your pick' ? 'your pick' : 'today’s sound'
  }
  function paintSteps() {
    const seq = seqs.find((s) => s.id === seqId)
    if (!seq) { stepsEl.innerHTML = ''; C.tooltip(ctxPlay, ''); return }
    const lines = []
    const html = seq.steps.map(([mid, at], i) => {
      const s = outposts.soundFor(mid, seqMode)
      const name = outposts.byId[mid] ? outposts.byId[mid].name : mid
      const cls = s && s.from === 'your pick' ? 'pk' : s && s.from === 'editing' ? 'cur' : ''
      lines.push(`${name} at ${Number(at).toFixed(2)} s: ${stepWhat(s)}`)
      return `<li data-i="${i}" class="${cls}">${cls === 'pk' ? C.icon('check') : cls === 'cur' ? '<span class="dot"></span>' : ''}${esc(name)}</li>`
    }).join('')
    C.tooltip(ctxPlay, `${seqPlaying() ? 'Stop' : SEQ_LABEL} · ${seq.name}\n${lines.join('\n')}`)
    if (stepsEl.dataset.html === html) return
    // keep the lit chip lit through a repaint during a play-through
    const lit = [...stepsEl.querySelectorAll('li.on')].map((li) => li.dataset.i)
    stepsEl.innerHTML = html
    stepsEl.dataset.html = html
    for (const i of lit) stepsEl.querySelector(`li[data-i="${i}"]`)?.classList.add('on')
    fitSteps()
  }
  function clearSeqLights() {
    seqTimers.forEach(clearTimeout)
    seqTimers = []
    for (const li of stepsEl.querySelectorAll('li.on')) li.classList.remove('on')
  }
  async function playSequence(id = seqId, mode = seqMode) {
    const seq = seqs.find((s) => s.id === id)
    if (!seq) return false
    audio.unlock()
    clearSeqLights()
    const token = ++seqToken
    ctxPlay.classList.add('is-busy')
    let r
    try { r = await outposts.mixSequence(seq, mode) } finally { ctxPlay.classList.remove('is-busy') }
    if (token !== seqToken) return false
    if (!r.samples.length) { say('Nothing to play in that stretch.'); return false }
    if (id !== seqId) { seqId = id; seqDD.set(id); savePrefs({ seqId: id }) }
    if (mode !== seqMode) { seqMode = mode; modeSeg.set(mode); savePrefs({ seqMode: mode }) }
    paintSteps()
    audio.play(r.samples, { label: `${SEQ_LABEL} · ${seq.name}` })
    slots.played({ type: 'seq', id, mode })
    r.steps.forEach((s, i) => {
      let k = seq.steps.findIndex(([m, at]) => m === s.mid && at === s.at)
      if (k < 0) k = i
      // look the chip up when the timer fires: a repaint may have replaced it
      const chip = () => stepsEl.querySelector(`li[data-i="${k}"]`)
      seqTimers.push(setTimeout(() => chip()?.classList.add('on'), s.at * 1000 + 20))
      seqTimers.push(setTimeout(() => chip()?.classList.remove('on'), s.at * 1000 + 20 + Math.max(260, s.dur * 1000)))
    })
    paintCtxPlay()
    return true
  }
  function paintCtxPlay() {
    const on = seqPlaying()
    ctxPlay.classList.toggle('is-on', on)
    ctxPlay.setAttribute('aria-label', on ? 'Stop the play-through' : SEQ_LABEL)
    tp.classList.toggle('seq-running', on)
    if (!on) clearSeqLights()
    const seq = seqs.find((s) => s.id === seqId)
    if (seq && ctxPlay.dataset.swcTip) ctxPlay.dataset.swcTip = ctxPlay.dataset.swcTip.replace(/^[^\n]*/, `${on ? 'Stop' : SEQ_LABEL} · ${seq.name}`)
  }
  audio.onState(() => paintCtxPlay())
  /**
   * The step chips sit in the bar when they fit; when they don't, they ride in a slim strip
   * above the bar while a play-through runs. Measured, so it holds at any width and with the
   * lift chip or not.
   */
  function fitSteps() {
    if (ctxBox.hidden) return
    stepsEl.classList.remove('is-float')
    const over = window.innerWidth < 1240 || stepsEl.scrollWidth > stepsEl.clientWidth + 1 || tp.scrollWidth > tp.clientWidth + 1
    stepsEl.classList.toggle('is-float', over)
  }
  /** The context bar: Outposts only, in the slot view or for a sound in one of its moments. */
  function paintCtx() {
    const p = st().project
    const s = st().sound
    const on = Boolean(p && p.kind === 'outposts' && (st().mainView !== 'editor' || (s && s.slot && outposts.byId[s.slot])))
    const was = !ctxBox.hidden
    ctxBox.hidden = !on
    tp.classList.toggle('has-ctx', on)
    if (on) paintSteps()
    if (on && !was) fitSteps()
  }

  // keep --swc-toast-bottom just above the transport
  const tpRO = new ResizeObserver(() => {
    document.documentElement.style.setProperty('--swc-toast-bottom', `${Math.round(tp.offsetHeight + 12)}px`)
  })
  tpRO.observe(tp)
  // the step chips fit the bar or float above it: measured again when the window changes size
  let fitFrame = 0
  window.addEventListener('resize', () => { if (!fitFrame) fitFrame = requestAnimationFrame(() => { fitFrame = 0; fitSteps() }) })

  // ================================================================== store ====
  let lastPid = null
  let opening = Promise.resolve()
  store.on('change', (keys) => {
    const s = st()
    // Another sound or project: what the transport was playing belongs to the old one. A new
    // project also ends a play-through (and anything else) still sounding from the old one.
    if (keys.has('soundId') || keys.has('project')) transportStop()
    if (keys.has('project')) { seqToken++; if (audio.playing) audio.stop(); clearSeqLights() }
    else if (keys.has('sound') && tActive && audio.playing) restartSoon()
    if (keys.has('project') || keys.has('mainView') || keys.has('soundId')) { paintCtx(); paintTransportView() }
    if (keys.has('project')) {
      buildSlotDD()
      if (s.project && s.project.id !== lastPid) { lastPid = s.project.id; opening = onProjectOpened() }
    }
    // Paint once per frame: a slider drag edits the sound many times a frame, and the modules
    // coalesce their own redraws, so the shell never forces an extra render in between.
    for (const k of keys) pending.add(k)
    if (!paintFrame) paintFrame = requestAnimationFrame(paintPending)
    if (keys.has('soundId')) rememberSound()
    if (keys.has('error') && s.error) say(s.error, { kind: 'error' })
  })

  const pending = new Set()
  let paintFrame = 0
  function paintPending() {
    paintFrame = 0
    const has = (...ks) => ks.some((k) => pending.has(k))
    if (has('sound', 'soundId', 'dirty', 'project')) paintHead()
    if (has('sound', 'soundId', 'audio', 'project')) scheduleChecks()
    if (has('sound', 'soundId', 'audio', 'project', 'playhead')) paintTime()
    if (has('sound', 'soundId')) { paintHistory(); paintPlay(); paintLift() }
    if (has('streak')) paintLift()
    if (has('sound')) paintCtx()   // its moment may have changed
    else if (has('picks', 'sounds') && !ctxBox.hidden) paintSteps()
    pending.clear()
  }

  async function onProjectOpened() {
    const p = st().project
    await slots.loadPicks()
    let sid = slots.lastSlot()
    if (!slots.hasSlot(sid)) sid = p.kind === 'outposts' ? 'checkin' : slots.firstSlot()
    store.set({ slotId: sid, mainView: 'slot' })
    paintSteps()
  }
  function rememberSound() {
    const s = st()
    if (!s.project || !s.soundId) return
    const all = { ...(prefs.lastSound || {}) }
    all[s.project.id] = s.soundId
    savePrefs({ lastSound: all })
  }

  // ================================================================ keyboard ====
  window.addEventListener('keydown', (e) => {
    if (e.defaultPrevented) return
    const t = e.target instanceof Element ? e.target : null
    const mod = e.ctrlKey || e.metaKey
    const k = e.key.length === 1 ? e.key.toLowerCase() : e.key
    const inDialog = t && t.closest('dialog[open], .lib-dlg, .swc-pop')
    const inField = t && t.closest('input, textarea, select, [contenteditable="true"]')
    if (mod && !e.altKey && k === 's') {
      if (inDialog) return
      e.preventDefault()
      doSave()
      return
    }
    if (inDialog || inField) return
    const onButton = t && t.closest('button, [role="button"], [role="switch"], [role="radio"], [role="menuitem"]')
    if (mod && !e.altKey && (k === 'z' || k === 'y')) {
      // undo belongs to the editor: in the slot view its sound is out of sight (and so are its keys)
      if (st().mainView !== 'editor') return
      e.preventDefault()
      if (k === 'y' || e.shiftKey) store.redo()
      else store.undo()
      return
    }
    if (mod || e.altKey) return
    if (e.key === 'Escape') {
      if (st().selection) store.set({ selection: null })
      else if (audio.playing) audio.stop()
      return
    }
    // a slot row in the rail is a button, but Space and 1-5 there play (as in v1), and arrows move
    if (onButton && !t.closest('#railSlots .sl-open')) return
    if (e.key === ' ' || e.code === 'Space') {
      e.preventDefault()
      if (seqPlaying()) audio.stop()                   // Space stops a play-through, in either view
      else if (st().mainView === 'slot') slots.replay()
      else transportToggle()
      return
    }
    if (st().mainView === 'slot') { slots.handleKey(e); return }
    if (!st().sound) return
    if (e.key === 'Delete' || e.key === 'Backspace') {
      if (st().selection) { e.preventDefault(); mods.wave.act('cut') }
    } else if (e.key === '+' || e.key === '=') { e.preventDefault(); mods.wave.zoomIn() }
    else if (e.key === '-' || e.key === '_') { e.preventDefault(); mods.wave.zoomOut() }
  })

  // After a mouse click on one of the shell's own keys, hand focus back to the page so Space
  // plays instead of pressing that key again. Keyboard presses keep their focus.
  document.addEventListener('click', (e) => {
    // composedPath, not e.target: a key that repaints itself on click (a card's Play icon, Pick)
    // has already dropped the svg that was clicked, and a detached node finds no button.
    const b = e.composedPath().find((n) => n instanceof Element && n.matches('button'))
    if (!b || e.detail === 0) return
    if (!b.closest('#transport, #soundHead, #slotView, .top-controls, #topNew, #edEmpty')) return
    setTimeout(() => { if (document.activeElement === b) b.blur() }, 0)
  })

  const unlock = () => audio.unlock()
  window.addEventListener('pointerdown', unlock, { once: true, capture: true })
  window.addEventListener('keydown', unlock, { once: true, capture: true })

  // =================================================================== drops ====
  const hasFiles = (e) => Boolean(e.dataTransfer && [...(e.dataTransfer.types || [])].includes('Files'))
  window.addEventListener('dragover', (e) => {
    if (e.defaultPrevented || !hasFiles(e)) return
    e.preventDefault()
    e.dataTransfer.dropEffect = 'copy'
  })
  window.addEventListener('drop', (e) => {
    if (e.defaultPrevented || !hasFiles(e)) return
    e.preventDefault()
    const files = [...(e.dataTransfer.files || [])]
    if (!files.length) return
    if (st().mainView === 'editor' && st().sound && e.target.closest && e.target.closest('#editor')) {
      mods.tracks.addFiles(files, 0)
    } else {
      store.set({ railTab: 'library' })
      lib.uploadFiles(ctx, files)
    }
  })
  $('#rail').addEventListener('drop', (e) => { if (hasFiles(e)) store.set({ railTab: 'library' }) }, true)

  // ============================================================ before close ====
  window.addEventListener('beforeunload', (e) => {
    if (!st().dirty) return
    e.preventDefault()
    e.returnValue = ''
    setTimeout(() => lib.confirmLeave(ctx), 0)
  })

  // ==================================================================== start ====
  window.SW = {
    store, audio, kit, api, ctx, lib, mods, slots, outposts,
    shell: { play: transportPlay, stop: transportStop, toggle: transportToggle, playSequence, setStreak, save: doSave, showSlot: (id) => slots.selectSlot(id) },
  }
  paintCtx()
  paintHead()
  paintHistory()
  paintPlay()
  paintTime()

  try {
    await store.loadProjects()
  } catch (e) {
    return fatal('The workbench server is not answering', e)
  }
  let pid = lib.lastProject() || 'outposts'
  if (!(st().projects || []).some((p) => p.id === pid)) pid = 'outposts'
  try {
    await store.openProject(pid)
  } catch (e) {
    if (pid === 'outposts') return fatal('The Outposts project did not open', e)
    await store.openProject('outposts')
  }
  // onProjectOpened runs from the change event; wait for its picks and slot
  await opening
  // reopen the sound he had open last time
  const last = startView === 'editor' ? startSounds[st().project.id] : null
  const again = last ? (st().sounds || []).find((s) => s.id === last) : null
  if (again) {
    const k = again.layers && again.layers[0] ? again.layers[0].kind : 'notes'
    await lib.openSound(ctx, again, { tab: k === 'gen' ? 'generate' : k === 'audio' ? 'effects' : 'notes' })
  }
  fetch('/api/status').then((r) => r.json()).then((s) => {
    if (s && s.ffmpeg === false) say('ffmpeg is not installed, so uploads and MP3 or OGG export are off. WAV export and everything else work.', { kind: 'error', duration: 12000 })
  }).catch(() => {})
  $('#app').removeAttribute('aria-busy')
  document.body.classList.add('is-ready')
  fitSteps()
  if (document.fonts && document.fonts.ready) document.fonts.ready.then(() => fitSteps()).catch(() => {})
  window.__ready = true
}

boot().catch((e) => fatal('Sound Workbench could not start', e))

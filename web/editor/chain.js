// The effect chain panel: the Effects tab (CONTRACT-2.md, "UI"). Owner: agent fx-ui.
//
//   import { mount } from './editor/chain.js'
//   const chain = mount(el, { store, audio, api, kit })   // -> { destroy, openAdd }
//
// Shows the chain of store.get().fxTarget ('master' -> sound.fx, a layer id -> that layer's fx).
// Each step is a card: drag handle (and Up/Down keys, Alt+Arrow), on/off switch, name and a
// short summary (kit.fx.describe), a chip for the part it changes (click -> the waveform selects
// that part), a body with its sliders (from the op's param schema; Hz on a log slider), and
// remove with an Undo toast. 'Add effect' lists kit.fx.OPS grouped by kit.fx.GROUPS; a new step
// takes store.get().fxRegion (set by the waveform's '+ Effect on this part'), which is then
// cleared, and opens expanded. 'Bypass all' turns the whole chain off and back on (A/B).
// Every change goes through store.edit; slider drags merge into one undo step
// ({ merge: 'op-<id>-<param>' }, store.endMerge() on release). Each edit's render is timed
// (renderClock): when the sound takes over 150 ms to render (a minute of audio through a pitch
// shift), sliders move and read out live but edit once, on release. Steps that only make sense
// on a part (Mute part, Cut, Insert silence) take the waveform's selection, and show switched
// off in the menu while nothing is selected. No LLM, no network.

import { icon, button, toggle, menu, paramControl, toast, tooltip, closePopovers, ensureStyles, renderClock, guessEditMs } from './controls.js'

// Steps that only make sense on a part of the sound: with no part they would act on all of
// it (Mute part) or do nothing (Cut), so the menu offers them only once a part is selected.
// (Trim stays: with no part it cuts the silence off both ends.)
const PART_ONLY = new Set(['silence', 'cut', 'insertSilence'])
const PART_WHY = 'Select a part on the waveform first'

// Same colours as the waveform's bands (web/editor/wave.js), so a step and its band match.
const GROUP_COLOR = {
  Level: '#ffc93c', Edit: '#ef7455', 'Pitch & time': '#b79cf0', Tone: '#9ee85f', Space: '#77c8e8', Colour: '#f59ac0',
}
const KIND_ICON = { notes: 'note', audio: 'wave', gen: 'wand' }
const KIND_NAME = { notes: 'Notes', audio: 'Audio', gen: 'Generator' }
const RELEVANT = ['sound', 'soundId', 'fxTarget', 'fxRegion', 'opId', 'selection', 'project', 'error']

const round4 = (v) => Math.round(v * 10000) / 10000
const reduced = () => typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c])
const fmtT = (t) => (Number(t) || 0).toFixed(2)
const clone = (v) => (v == null ? v : JSON.parse(JSON.stringify(v)))

function h(tag, cls, attrs = {}, html) {
  const e = document.createElement(tag)
  if (cls) e.className = cls
  for (const [k, v] of Object.entries(attrs)) if (v != null && v !== false) e.setAttribute(k, v === true ? '' : v)
  if (html != null) e.innerHTML = html
  return e
}

const EMPTY_ART = `<svg viewBox="0 0 128 60" class="fxc-empty-art" aria-hidden="true">
  <path d="M4 30h12l5-12 7 24 6-30 6 30 5-12h11" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round" opacity=".55"/>
  <rect x="58" y="12" width="30" height="36" rx="7" fill="#c6dff2" stroke="#2e1a0c" stroke-width="3"/>
  <circle cx="73" cy="25" r="6" fill="#fffaf0" stroke="#2e1a0c" stroke-width="2.5"/><path d="M73 25l3-4" stroke="#2e1a0c" stroke-width="2.5" stroke-linecap="round"/>
  <rect x="66" y="36" width="14" height="5" rx="2.5" fill="#ffc93c" stroke="#2e1a0c" stroke-width="2"/>
  <path d="M88 30h6l4-9 5 18 4-14 4 5h9" fill="none" stroke="#a9620a" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"/>
  <path d="M110 8l1.6 4.2 4.2 1.6-4.2 1.6-1.6 4.2-1.6-4.2-4.2-1.6 4.2-1.6z" fill="#ffc93c" stroke="#2e1a0c" stroke-width="1.6" stroke-linejoin="round"/>
</svg>`

export function mount(el, ctx = {}) {
  const { store, kit } = ctx
  ensureStyles()
  const fx = () => (kit && kit.fx) || null
  const S = () => store.get()

  // ---------------------------------------------------------------- DOM ----
  const root = h('section', 'fxc', { 'aria-label': 'Effects' })
  const head = h('div', 'fxc-head')
  const title = h('h3', 'fxc-h', {}, `<span class="fxc-h-ic">${icon('sliders')}</span><span>Effects on</span>`)
  const targetBtn = h('button', 'fxc-target', { type: 'button', 'aria-haspopup': 'menu', 'aria-expanded': 'false' })
  tooltip(targetBtn, 'Whose effects\nThe whole sound, or one of its layers.')
  const count = h('span', 'fxc-count')
  const sp = h('span', 'fxc-sp')
  const abBtn = button({ label: 'Bypass all', icon: 'ab', cls: 'fxc-ab', pressed: false })
  const addBtn = button({ label: 'Add effect', icon: 'plus', kind: 'gold', cls: 'fxc-add' })
  addBtn.setAttribute('aria-haspopup', 'menu')
  head.append(title, targetBtn, count, sp, abBtn, addBtn)

  const pending = h('div', 'fxc-pending', { hidden: true, role: 'status' })
  const errBox = h('p', 'fxc-err', { hidden: true, role: 'alert' })
  const scroll = h('div', 'fxc-scroll')
  const list = h('ol', 'fxc-list', { 'aria-label': 'Effect steps, in the order the sound goes through them' })
  const flow = h('p', 'fxc-flow', { hidden: true }, `${icon('down')}<span>The sound goes through these steps from top to bottom.</span>`)
  const empty = h('div', 'fxc-empty', { hidden: true })
  scroll.append(list, flow, empty)
  root.append(head, pending, errBox, scroll)
  el.append(root)

  // ------------------------------------------------------------- state ----
  const cards = new Map()        // op id -> card
  const expanded = new Set()     // op ids whose sliders are open
  const abMemory = new Map()     // target -> ids that were on before 'Bypass all'
  let lastTarget = null
  let lastSoundId = null
  let errRaf = 0
  let lastIds = []
  let lastOpId = null
  let lastRegion = null
  let flashId = null
  let suppressFlip = false
  let drag = null
  let needsRender = false
  let addMenu = null
  let targetMenu = null
  let destroyed = false
  const clock = renderClock(store)

  // ------------------------------------------------------------ helpers ----
  const layerOf = (sound, id) => (sound && Array.isArray(sound.layers) ? sound.layers.find((l) => l.id === id) : null)
  function target() {
    const s = S()
    const t = s.fxTarget || 'master'
    if (t !== 'master' && !layerOf(s.sound, t)) return 'master'
    return t
  }
  function chainOf(sound, t = target()) {
    if (!sound) return []
    if (t === 'master') return Array.isArray(sound.fx) ? sound.fx : []
    const l = layerOf(sound, t)
    return l && Array.isArray(l.fx) ? l.fx : []
  }
  function draftChain(d, t) {
    if (t === 'master') { if (!Array.isArray(d.fx)) d.fx = []; return d.fx }
    const l = layerOf(d, t)
    if (!l) return null
    if (!Array.isArray(l.fx)) l.fx = []
    return l.fx
  }
  function editChain(label, fn, opts, key) {
    const t = target()
    // timed with its render (the waveform renders it this frame anyway): a slow sound makes
    // the sliders wait for the release
    return clock.edit(() => store.edit(label, (d) => { const c = draftChain(d, t); if (c) fn(c, d) }, opts), key)
  }
  function editOp(id, label, fn, opts) {
    return editChain(label, (c) => { const op = c.find((o) => o.id === id); if (op) fn(op) }, opts, `op-${id}`)
  }
  const defOf = (type) => (fx() && fx().OPS[type]) || { name: type, what: 'An effect this app does not know.', params: {}, group: '' }
  const limit = () => (kit && kit.sound && kit.sound.SOUND_LIMITS && kit.sound.SOUND_LIMITS.steps) || 32
  const offsetOf = (t = target()) => (t === 'master' ? 0 : Number(layerOf(S().sound, t)?.start) || 0)

  function newOpId(sound) {
    const taken = new Set((sound.fx || []).map((o) => o.id))
    for (const l of sound.layers || []) for (const o of l.fx || []) taken.add(o.id)
    let id
    do id = kit && kit.sound && kit.sound.newId ? kit.sound.newId('o') : `o_${Math.random().toString(36).slice(2, 8)}`
    while (taken.has(id))
    return id
  }
  function summaryOf(op) {
    const d = defOf(op.type)
    let bits = []
    try { bits = fx().describe(op).split(' · ').slice(1) } catch { bits = [] }
    if (op.from != null || op.to != null) bits = bits.slice(0, -1)
    return { text: bits.length ? bits.join(' · ') : d.what || '', changed: bits.length > 0 }
  }
  function regionText(op) {
    if (op.from == null && op.to == null) return ''
    return op.to == null ? `from ${fmtT(op.from)} s` : `${fmtT(op.from ?? 0)}–${fmtT(op.to)} s`
  }
  /** The part of the MIX timeline a step covers (a layer step is offset by the layer's start). */
  function mixRegion(op) {
    const off = offsetOf()
    const from = round4((Number(op.from) || 0) + off)
    let to = op.to
    if (to == null) { const r = store.render(); to = r ? r.duration : from + 0.1 } else to = Number(to) + off
    return { from, to: round4(Math.max(from + 0.001, to)) }
  }
  function selectionForStep() {
    const sel = S().selection
    if (!sel || !(sel.to > sel.from)) return null
    const off = offsetOf()
    const from = round4(Math.max(0, sel.from - off))
    const to = round4(Math.max(0, sel.to - off))
    return to > from ? { from, to } : null
  }
  /**
   * The part a new step of chain `t` gets: the waveform's '+ Effect on this part' region, else
   * (for a part-only step) the selection. In the chain's own time (a layer's start taken off).
   */
  function partForStep(t, { selection = false } = {}) {
    const s = S()
    let reg = s.fxRegion && Number(s.fxRegion.to) > Number(s.fxRegion.from) ? s.fxRegion : null
    if (!reg && selection && s.selection && Number(s.selection.to) > Number(s.selection.from)) reg = s.selection
    if (!reg) return null
    const off = offsetOf(t)
    const from = round4(Math.max(0, Number(reg.from) - off))
    const to = round4(Math.max(0, Number(reg.to) - off))
    return to > from ? { from, to } : null
  }
  /** "0.20–0.60 s", or "0.20 s to the end" for an open-ended part. */
  function partWords(op) {
    return op.to == null ? `${fmtT(op.from)} s to the end` : `${fmtT(op.from ?? 0)}–${fmtT(op.to)} s`
  }

  // ------------------------------------------------------------- header ----
  function paintHeader(sound, t, ops) {
    const l = t === 'master' ? null : layerOf(sound, t)
    const html = `${icon(l ? KIND_ICON[l.kind] || 'layers' : 'layers')}<span>${esc(l ? l.name || KIND_NAME[l.kind] || 'Layer' : 'Whole sound')}</span>${icon('chevron', { cls: 'fxc-chev' })}`
    if (targetBtn.dataset.html !== html) { targetBtn.innerHTML = html; targetBtn.dataset.html = html }
    targetBtn.disabled = !sound
    const n = ops.length
    count.textContent = n ? `${n} step${n === 1 ? '' : 's'}` : ''
    const mem = abMemory.get(t)
    const allOff = n > 0 && ops.every((o) => o.on === false)
    if (mem && !allOff) abMemory.delete(t)
    const pressed = Boolean(abMemory.get(t)) && allOff
    abBtn.setAttribute('aria-pressed', String(pressed))
    abBtn.querySelector('span').textContent = pressed ? 'Effects off' : 'Bypass all'
    abBtn.disabled = !n
    tooltip(abBtn, pressed ? 'Effects off\nClick to switch them back on.' : 'A/B: hear it without effects\nSwitches every step here off; click again to bring back the ones that were on.')
    addBtn.disabled = !sound || n >= limit()
    tooltip(addBtn, n >= limit() ? `A chain holds at most ${limit()} steps.` : 'Add an effect\nEcho, reverb, pitch, filters, fades and more.')
  }

  function paintPending(region, t) {
    if (!region || !S().sound) { pending.hidden = true; pending.replaceChildren(); return }
    pending.hidden = false
    const whose = t === 'master' ? 'the sound' : 'this layer'
    pending.innerHTML = `${icon('region')}<p>The next effect changes only <b>${fmtT(region.from)}–${fmtT(region.to)} s</b> of ${whose}.</p>`
    const pick = button({ label: 'Choose effect', icon: 'plus', kind: 'gold', size: 'sm' })
    pick.addEventListener('click', () => openAdd(pick))
    const x = button({ label: 'Use the whole sound instead', icon: 'close', kind: 'ghost', size: 'sm', iconOnly: true, title: 'Forget the part\nThe next effect changes the whole sound.' })
    x.addEventListener('click', () => store.set({ fxRegion: null }))
    pending.append(pick, x)
  }

  // ------------------------------------------------------------- cards ----
  function makeCard(op) {
    const id = op.id
    const d = defOf(op.type)
    const li = h('li', 'fxc-card', { 'data-id': id })
    li.style.setProperty('--accent', GROUP_COLOR[d.group] || '#e7cfa6')
    const num = h('span', 'fxc-num', { 'aria-hidden': 'true' })
    const row = h('div', 'fxc-row')
    const grip = h('button', 'fxc-grip', { type: 'button', 'aria-label': `Drag to move ${d.name}` }, icon('grip'))
    tooltip(grip, 'Drag to change the order\nOr use the arrows, or Alt+Up / Alt+Down.')
    const tog = toggle({ label: `${d.name} on`, hideLabel: true, size: 'sm', value: op.on !== false, onChange: (v) => setOn(id, v) })
    const main = h('button', 'fxc-main', { type: 'button', 'aria-expanded': 'false' })
    const name = h('span', 'fxc-name')
    name.textContent = d.name
    const sum = h('span', 'fxc-sum')
    main.append(name, sum)
    const chip = h('button', 'fxc-chip', { type: 'button', hidden: true })
    tooltip(chip, 'Only this part\nClick to select it on the waveform.')
    const tools = h('span', 'fxc-tools')
    const up = h('button', 'fxc-ib fxc-move', { type: 'button', 'aria-label': `Move ${d.name} up` }, icon('up'))
    const down = h('button', 'fxc-ib fxc-move', { type: 'button', 'aria-label': `Move ${d.name} down` }, icon('down'))
    const del = h('button', 'fxc-ib fxc-del', { type: 'button', 'aria-label': `Remove ${d.name}` }, icon('trash'))
    const exp = h('button', 'fxc-ib fxc-exp', { type: 'button', 'aria-label': `Settings for ${d.name}`, 'aria-expanded': 'false' }, icon('chevron'))
    tooltip(del, 'Remove this step')
    tools.append(up, down, del, exp)
    row.append(grip, tog.el, main, chip, tools)
    const body = h('div', 'fxc-body')
    const bodyIn = h('div', 'fxc-body-in')
    body.append(bodyIn)
    li.append(num, row, body)

    const card = { id, type: op.type, li, num, tog, main, sum, chip, up, down, del, exp, body, bodyIn, ctrls: new Map(), built: false, foot: null }
    main.addEventListener('click', () => toggleOpen(id))
    exp.addEventListener('click', () => toggleOpen(id))
    chip.addEventListener('click', () => {
      const cur = chainOf(S().sound).find((o) => o.id === id)
      if (cur) store.set({ selection: mixRegion(cur), opId: id })
    })
    up.addEventListener('click', () => move(id, -1))
    down.addEventListener('click', () => move(id, 1))
    del.addEventListener('click', () => remove(id))
    grip.addEventListener('pointerdown', (e) => startDrag(e, id))
    grip.addEventListener('keydown', (e) => {
      if (e.key === 'ArrowUp' || e.key === 'ArrowDown') { e.preventDefault(); e.stopPropagation(); move(id, e.key === 'ArrowUp' ? -1 : 1) }
    })
    li.addEventListener('keydown', (e) => {
      if (e.altKey && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) { e.preventDefault(); e.stopPropagation(); move(id, e.key === 'ArrowUp' ? -1 : 1) }
    })
    li.addEventListener('animationend', () => li.classList.remove('fxc-enter', 'fxc-flash'))
    return card
  }

  function buildBody(card, op) {
    const d = defOf(op.type)
    const pad = h('div', 'fxc-body-pad')
    const what = h('p', 'fxc-what')
    what.innerHTML = `<span>${esc(d.what || '')}</span>`
    const params = h('div', 'fxc-params')
    const p = paramsOf(op)
    const schema = d.params || {}
    for (const [key, spec] of Object.entries(schema)) {
      const c = paramControl(key, spec, p[key], {
        onInput: (v) => editOp(card.id, `${d.name}: ${spec.name || key}`, (o) => { o.params = { ...(o.params || {}), [key]: v } }, { merge: `op-${card.id}-${key}` }),
        onCommit: () => { store.endMerge(); render(new Set(['sound'])) },
        // live while a change renders fast; on a slow sound, one edit on release
        defer: clock.deferFor(`op-${card.id}`, () => guessEditMs(store, target(), card.id)),
      })
      card.ctrls.set(key, c)
      params.append(c.el)
    }
    if (!Object.keys(schema).length) params.append(h('p', 'fxc-noparams', {}, 'Nothing to adjust: it just does its job.'))
    const foot = h('div', 'fxc-foot')
    const onlySel = button({ label: 'Only the selected part', icon: 'region', size: 'sm' })
    onlySel.addEventListener('click', () => {
      const r = selectionForStep()
      if (r) editOp(card.id, `${d.name}: only a part`, (o) => { o.from = r.from; o.to = r.to })
    })
    // an action, not a state: it takes the step off its part (label and tooltip set in updateCard)
    const whole = button({ label: 'Use on the whole sound', icon: 'layers', size: 'sm' })
    whole.addEventListener('click', () => editOp(card.id, `${d.name}: whole ${target() === 'master' ? 'sound' : 'layer'}`, (o) => { delete o.from; delete o.to }))
    const fsp = h('span', 'fxc-sp')
    const reset = button({ label: 'Reset', icon: 'reset', size: 'sm', kind: 'ghost', title: 'Reset\nPut every slider of this step back to where it started.' })
    reset.addEventListener('click', () => editOp(card.id, `Reset ${d.name}`, (o) => { o.params = fx().defaults(o.type) }))
    foot.append(onlySel, whole, fsp, reset)
    pad.append(what, params, foot)
    card.bodyIn.replaceChildren(pad)
    card.foot = { onlySel, whole, reset }
    card.built = true
  }

  function paramsOf(op) {
    try { return fx().clampParams(op.type, op.params || {}) } catch { return { ...(op.params || {}) } }
  }

  function updateCard(card, op, i, n, s) {
    const off = op.on === false
    card.num.textContent = String(i + 1)
    card.li.classList.toggle('fxc-off', off)
    card.tog.set(!off)
    const sm = summaryOf(op)
    card.sum.textContent = off ? 'Off: the sound skips this step' : sm.text
    card.sum.classList.toggle('fxc-changed', sm.changed && !off)
    const rt = regionText(op)
    card.chip.hidden = !rt
    if (rt) card.chip.innerHTML = `${icon('region')}<span>${esc(rt)}</span>`
    card.up.disabled = i === 0
    card.down.disabled = i === n - 1
    const open = expanded.has(op.id)
    // open, the body says what it does; the line under the name would only repeat it
    card.sum.hidden = open && !sm.changed && !off
    if (open && !card.built) buildBody(card, op)
    card.li.classList.toggle('fxc-open', open)
    card.main.setAttribute('aria-expanded', String(open))
    card.exp.setAttribute('aria-expanded', String(open))
    card.li.classList.toggle('fxc-sel', s.opId === op.id)
    if (card.built) {
      const p = paramsOf(op)
      for (const [k, c] of card.ctrls) if (!c.busy) c.set(p[k])
      const r = selectionForStep()
      const same = r && op.from != null && Math.abs(op.from - r.from) < 1e-4 && Math.abs((op.to ?? -1) - r.to) < 1e-4
      card.foot.onlySel.hidden = !r || same
      if (r) card.foot.onlySel.querySelector('span').textContent = `Only ${fmtT(r.from)}–${fmtT(r.to)} s`
      const onPart = op.from != null || op.to != null
      card.foot.whole.hidden = !onPart
      if (onPart) {
        const what = target() === 'master' ? 'sound' : 'layer'
        const label = `Use on the whole ${what}`
        const lab = card.foot.whole.querySelector('span')
        if (lab && lab.textContent !== label) lab.textContent = label
        const tip = `Apply this step to the whole ${what} instead of ${partWords(op)}`
        if (card.foot.whole.dataset.swcTip !== tip) tooltip(card.foot.whole, tip)
      }
      let atDefault = true
      try { const dd = fx().defaults(op.type); atDefault = Object.keys(dd).every((k) => p[k] === dd[k]) } catch { /* unknown op */ }
      card.foot.reset.disabled = atDefault
    }
  }

  function toggleOpen(id) {
    if (expanded.has(id)) expanded.delete(id)
    else expanded.add(id)
    if (S().opId !== id) store.set({ opId: id })
    else render(new Set(['opId']))
    const c = cards.get(id)
    if (c && expanded.has(id)) setTimeout(() => c.li.isConnected && c.li.scrollIntoView({ block: 'nearest', behavior: reduced() ? 'auto' : 'smooth' }), 260)
  }

  // ------------------------------------------------------------- edits ----
  function setOn(id, v) {
    const op = chainOf(S().sound).find((o) => o.id === id)
    if (!op) return
    const name = defOf(op.type).name
    editOp(id, `${v ? 'Turn on' : 'Turn off'} ${name}`, (o) => { o.on = v })
  }

  function move(id, dir) {
    const ops = chainOf(S().sound)
    const i = ops.findIndex((o) => o.id === id)
    const j = i + dir
    if (i < 0 || j < 0 || j >= ops.length) return
    const name = defOf(ops[i].type).name
    editChain(`Move ${name} ${dir < 0 ? 'up' : 'down'}`, (c) => {
      const a = c.findIndex((o) => o.id === id)
      const b = a + dir
      if (a < 0 || b < 0 || b >= c.length) return
      ;[c[a], c[b]] = [c[b], c[a]]
    })
  }

  function remove(id) {
    const t = target()
    const ops = chainOf(S().sound, t)
    const idx = ops.findIndex((o) => o.id === id)
    if (idx < 0) return
    const saved = clone(ops[idx])
    const name = defOf(saved.type).name
    const card = cards.get(id)
    const go = () => {
      if (destroyed) return
      const ok = clock.edit(() => store.edit(`Remove ${name}`, (d) => {
        const c = draftChain(d, t)
        const k = c ? c.findIndex((o) => o.id === id) : -1
        if (k >= 0) c.splice(k, 1)
      }))
      if (!ok) { if (card) card.li.classList.remove('fxc-leave'); return }
      expanded.delete(id)
      const after = S().sound
      toast(`Removed ${name}`, {
        action: 'Undo',
        icon: 'trash',
        onAction: () => {
          if (S().sound === after && store.canUndo) { expanded.add(id); store.undo(); return }
          store.edit(`Put back ${name}`, (d) => {
            const c = draftChain(d, t)
            if (!c) return
            const copy = clone(saved)
            if ((d.fx || []).some((o) => o.id === copy.id) || (d.layers || []).some((l) => (l.fx || []).some((o) => o.id === copy.id))) copy.id = newOpId(d)
            c.splice(Math.min(idx, c.length), 0, copy)
          })
          if (target() !== t) store.set({ fxTarget: t })
        },
      })
    }
    if (card && !reduced()) {
      card.li.classList.add('fxc-leave')
      setTimeout(go, 150)
    } else go()
  }

  function addOp(type) {
    const s = S()
    if (!s.sound || !fx() || !fx().OPS[type]) return
    const t = target()
    const d = defOf(type)
    const step = { id: newOpId(s.sound), type, on: true, params: fx().defaults(type) }
    const partOnly = PART_ONLY.has(type)
    const part = partForStep(t, { selection: partOnly })
    if (part) { step.from = part.from; step.to = part.to }
    else if (partOnly) {
      // the menu shows these switched off without a part; a part outside this layer lands here
      toast(t === 'master' ? `${PART_WHY}.` : `${PART_WHY}, over this layer.`, { kind: 'error' })
      return
    }
    const before = s.error
    const ok = editChain(`Add ${d.name}`, (c) => { c.push(step) })
    if (!ok) {
      // A refused step is already in store.error, which the shell says and the banner here
      // shows. Only the same refusal twice (no change to store.error) needs saying again.
      const e = S().error
      if (e && e === before) toast(e, { kind: 'error' })
      return
    }
    expanded.add(step.id)
    flashId = step.id
    lastRegion = null
    store.set({ fxRegion: null, opId: step.id })
  }

  function openAdd(anchor = addBtn) {
    const s = S()
    if (!s.sound || !fx()) return
    if (chainOf(s.sound).length >= limit()) { toast(`A chain holds at most ${limit()} steps. Remove one first.`, { kind: 'error' }); return }
    if (addMenu) { addMenu.close(); return }
    const OPS = fx().OPS
    const groups = [...(fx().GROUPS || [])]
    for (const d of Object.values(OPS)) if (d.group && !groups.includes(d.group)) groups.push(d.group)
    // part-only steps wait for a part: the pending region, or a selection on the waveform
    const hasPart = Boolean(partForStep(target(), { selection: true }))
    const items = []
    for (const g of groups) {
      const entries = Object.entries(OPS).filter(([, d]) => d.group === g)
      if (!entries.length) continue
      items.push({ group: g, color: GROUP_COLOR[g] })
      for (const [type, d] of entries) {
        const off = PART_ONLY.has(type) && !hasPart
        items.push({ value: type, label: d.name, what: d.what, color: GROUP_COLOR[g], disabled: off, why: off ? PART_WHY : undefined })
      }
    }
    const other = Object.entries(OPS).filter(([, d]) => !d.group)
    if (other.length) {
      items.push({ group: 'Other' })
      for (const [type, d] of other) items.push({ value: type, label: d.name, what: d.what })
    }
    addMenu = menu(anchor, items, {
      search: true,
      placeholder: 'Find an effect: echo, muffle, pitch…',
      placement: 'bottom-end',
      cls: 'fxc-addmenu',
      onPick: (type) => addOp(type),
      onClose: () => { addMenu = null },
    })
  }

  function bypassAll() {
    const t = target()
    const ops = chainOf(S().sound, t)
    if (!ops.length) return
    const mem = abMemory.get(t)
    const allOff = ops.every((o) => o.on === false)
    if (mem && allOff) {
      const ids = new Set(mem)
      abMemory.delete(t)
      editChain('Switch effects back on', (c) => { for (const o of c) if (ids.has(o.id)) o.on = true })
    } else if (allOff) {
      editChain('Switch every effect on', (c) => { for (const o of c) o.on = true })
    } else {
      abMemory.set(t, ops.filter((o) => o.on !== false).map((o) => o.id))
      if (!editChain('Bypass all effects', (c) => { for (const o of c) o.on = false })) abMemory.delete(t)
    }
  }

  function openTarget() {
    const s = S()
    if (!s.sound) return
    if (targetMenu) { targetMenu.close(); return }
    const t = target()
    const items = [{ value: 'master', label: 'Whole sound', what: 'Every layer mixed together', icon: 'layers', checked: t === 'master' }]
    const layers = s.sound.layers || []
    if (layers.length) items.push({ group: 'One layer' })
    for (const l of layers) {
      const n = (l.fx || []).length
      items.push({ value: l.id, label: l.name || KIND_NAME[l.kind] || 'Layer', what: `${KIND_NAME[l.kind] || 'Layer'} layer${n ? ` · ${n} effect${n === 1 ? '' : 's'}` : ''}`, icon: KIND_ICON[l.kind] || 'layers', checked: t === l.id })
    }
    targetMenu = menu(targetBtn, items, {
      onPick: (v) => store.set(v === 'master' ? { fxTarget: 'master', opId: null } : { fxTarget: v, layerId: v, opId: null }),
      onClose: () => { targetMenu = null },
    })
  }

  // ------------------------------------------------------ drag to reorder ----
  function startDrag(e, id) {
    if (e.button !== 0 || drag) return
    const ops = chainOf(S().sound)
    if (ops.length < 2) return
    e.preventDefault()
    closePopovers()
    const ids = ops.map((o) => o.id)
    const items = ids.map((i) => cards.get(i)?.li).filter(Boolean)
    if (items.length !== ids.length) return
    const from = ids.indexOf(id)
    const grip = e.currentTarget
    try { grip.setPointerCapture(e.pointerId) } catch { /* fine */ }
    const gap = parseFloat(getComputedStyle(list).rowGap) || 12
    drag = {
      id, pid: e.pointerId, ids, items, from, to: from, grip, gap,
      rects: items.map((li) => li.getBoundingClientRect()),
      y0: e.clientY, s0: scroll.scrollTop, y: e.clientY, raf: 0,
    }
    items[from].classList.add('fxc-dragging')
    root.classList.add('fxc-sorting')
    grip.addEventListener('pointermove', onDragMove)
    grip.addEventListener('pointerup', onDragUp)
    grip.addEventListener('pointercancel', onDragCancel)
    document.addEventListener('keydown', onDragKey, true)
    drag.raf = requestAnimationFrame(autoScroll)
  }
  function layoutDrag() {
    const { from, rects, items, gap } = drag
    const dy = drag.y - drag.y0 + (scroll.scrollTop - drag.s0)
    items[from].style.transform = `translateY(${dy}px)`
    const center = rects[from].top + rects[from].height / 2 + dy
    let to = from
    for (let i = 0; i < rects.length; i++) {
      if (i === from) continue
      const mid = rects[i].top + rects[i].height / 2
      if (i < from && center < mid) to = Math.min(to, i)
      if (i > from && center > mid) to = Math.max(to, i)
    }
    const shift = rects[from].height + gap
    items.forEach((it, i) => {
      if (i === from) return
      let s = 0
      if (from < to && i > from && i <= to) s = -shift
      if (to < from && i >= to && i < from) s = shift
      it.style.transform = s ? `translateY(${s}px)` : ''
    })
    drag.to = to
  }
  function onDragMove(e) {
    if (!drag || e.pointerId !== drag.pid) return
    drag.y = e.clientY
    layoutDrag()
  }
  function autoScroll() {
    if (!drag) return
    const r = scroll.getBoundingClientRect()
    const edge = 40
    let v = 0
    if (drag.y < r.top + edge) v = -Math.ceil((r.top + edge - drag.y) / 4)
    else if (drag.y > r.bottom - edge) v = Math.ceil((drag.y - (r.bottom - edge)) / 4)
    if (v) {
      const before = scroll.scrollTop
      scroll.scrollTop += Math.max(-14, Math.min(14, v))
      if (scroll.scrollTop !== before) layoutDrag()
    }
    drag.raf = requestAnimationFrame(autoScroll)
  }
  function endDrag(commit) {
    if (!drag) return
    const { id, from, to, items, grip } = drag
    cancelAnimationFrame(drag.raf)
    grip.removeEventListener('pointermove', onDragMove)
    grip.removeEventListener('pointerup', onDragUp)
    grip.removeEventListener('pointercancel', onDragCancel)
    document.removeEventListener('keydown', onDragKey, true)
    const li = items[from]
    const before = li.getBoundingClientRect().top
    for (const it of items) { it.style.transition = 'none'; it.style.transform = '' }
    li.classList.remove('fxc-dragging')
    root.classList.remove('fxc-sorting')
    drag = null
    if (commit && to !== from) {
      const name = defOf(chainOf(S().sound)[from]?.type).name
      suppressFlip = true
      editChain(`Move ${name}`, (c) => {
        const i = c.findIndex((o) => o.id === id)
        if (i < 0) return
        const [op] = c.splice(i, 1)
        c.splice(Math.min(to, c.length), 0, op)
      })
      suppressFlip = false
    }
    if (needsRender) { needsRender = false; render(new Set(['sound'])) }
    const after = li.getBoundingClientRect().top
    void li.offsetWidth
    for (const it of items) it.style.transition = ''
    if (before !== after && !reduced()) {
      li.style.transform = `translateY(${before - after}px)`
      void li.offsetWidth
      li.classList.add('fxc-settle')
      li.style.transform = ''
      setTimeout(() => li.classList.remove('fxc-settle'), 260)
    }
    grip.focus({ preventScroll: true })
  }
  function onDragUp(e) { if (drag && e.pointerId === drag.pid) endDrag(true) }
  function onDragCancel(e) { if (drag && e.pointerId === drag.pid) endDrag(false) }
  function onDragKey(e) { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); endDrag(false) } }

  // ------------------------------------------------------------ render ----
  function render(keys) {
    if (destroyed) return
    if (keys && ![...keys].some((k) => RELEVANT.includes(k))) return
    if (drag) { needsRender = true; return }
    const s = S()
    const sound = s.sound
    const t = target()
    if (sound && s.fxTarget && s.fxTarget !== 'master' && t === 'master') queueMicrotask(() => { if (S().fxTarget === s.fxTarget) store.set({ fxTarget: 'master' }) })

    if (!fx()) {
      errBox.hidden = true
      paintHeader(null, 'master', [])
      list.replaceChildren(); cards.clear()
      empty.hidden = false
      empty.innerHTML = `${EMPTY_ART}<h3>Effects are not loaded</h3><p>The effect engine (kit/fx) did not load. Close the app and open it again.</p>`
      return
    }
    const ops = sound ? chainOf(sound, t) : []
    paintHeader(sound, t, ops)

    // the part the waveform asked for
    const reg = s.fxRegion && Number(s.fxRegion.to) > Number(s.fxRegion.from) ? s.fxRegion : null
    paintPending(reg, t)
    if (reg && reg !== lastRegion && sound) {
      requestAnimationFrame(() => {
        if (destroyed || !root.getClientRects().length || addMenu || S().fxRegion !== reg) return
        openAdd()
      })
    }
    lastRegion = reg

    if (!sound) {
      errBox.hidden = true
      for (const c of cards.values()) c.li.remove()
      cards.clear()
      lastIds = []
      flow.hidden = true
      empty.hidden = false
      empty.innerHTML = `${EMPTY_ART}<h3>No sound open</h3><p>Open a sound from the library, or make a new one, to add effects to it.</p>`
      return
    }

    // another sound, or another chain, starts fresh
    const fresh = t !== lastTarget || s.soundId !== lastSoundId
    if (s.soundId !== lastSoundId) { abMemory.clear(); expanded.clear(); lastOpId = null; clock.reset() }
    if (fresh) {
      for (const c of cards.values()) c.li.remove()
      cards.clear()
      lastTarget = t
      lastSoundId = s.soundId
      lastIds = []
    }
    queueErr()

    const ids = ops.map((o) => o.id)
    const orderChanged = ids.length !== lastIds.length || ids.some((x, i) => x !== lastIds[i])
    const before = new Map()
    if (orderChanged && !fresh && !suppressFlip && !reduced()) for (const [id, c] of cards) before.set(id, c.li.getBoundingClientRect().top)

    for (const [id, c] of [...cards]) if (!ids.includes(id)) { c.li.remove(); cards.delete(id); expanded.delete(id) }

    // the selected step opens (a band clicked on the waveform, a new step)
    if (s.opId !== lastOpId && s.opId && ids.includes(s.opId)) {
      expanded.add(s.opId)
      if (!flashId) flashId = s.opId
    }
    lastOpId = s.opId

    ops.forEach((op, i) => {
      let c = cards.get(op.id)
      if (!c || c.type !== op.type) {
        if (c) c.li.remove()
        c = makeCard(op)
        cards.set(op.id, c)
        if (!fresh && !reduced()) c.li.classList.add('fxc-enter')
      }
      updateCard(c, op, i, ops.length, s)
    })

    if (orderChanged) {
      const focused = document.activeElement
      let ref = list.firstChild
      for (const id of ids) {
        const li = cards.get(id).li
        if (li === ref) { ref = ref.nextSibling; continue }
        list.insertBefore(li, ref)
      }
      if (focused && focused !== document.activeElement && focused.isConnected && root.contains(focused)) focused.focus({ preventScroll: true })
      for (const [id, top] of before) {
        const c = cards.get(id)
        if (!c) continue
        const dy = top - c.li.getBoundingClientRect().top
        if (!dy) continue
        c.li.style.transition = 'none'
        c.li.style.transform = `translateY(${dy}px)`
        void c.li.offsetWidth
        c.li.style.transition = 'transform .24s cubic-bezier(.2,.8,.3,1)'
        c.li.style.transform = ''
        setTimeout(() => { if (!drag) c.li.style.transition = '' }, 260)
      }
    }
    lastIds = ids

    if (flashId && cards.has(flashId)) {
      const c = cards.get(flashId)
      if (!reduced()) { c.li.classList.remove('fxc-enter'); void c.li.offsetWidth; c.li.classList.add('fxc-flash') }
      const li = c.li
      requestAnimationFrame(() => li.isConnected && li.scrollIntoView({ block: 'nearest', behavior: reduced() ? 'auto' : 'smooth' }))
      setTimeout(() => li.isConnected && li.scrollIntoView({ block: 'nearest', behavior: reduced() ? 'auto' : 'smooth' }), 300)
    }
    flashId = null

    flow.hidden = ops.length < 2
    empty.hidden = ops.length > 0
    if (!ops.length) {
      const l = t === 'master' ? null : layerOf(sound, t)
      empty.innerHTML = `${EMPTY_ART}<h3>No effects yet</h3><p>${l
        ? `Add an effect to change only the <b>${esc(l.name || 'layer')}</b> layer: echo, reverb, pitch, a filter, a fade…`
        : 'Add an effect to change the whole sound: echo, reverb, pitch, filters, fades and more. Or select a part of the waveform and press <b>Effect</b> to change just that part.'}</p>`
      const b = button({ label: 'Add effect', icon: 'plus', kind: 'gold' })
      b.addEventListener('click', () => openAdd(b))
      empty.append(b)
    }
  }

  // A step that cannot run (or makes a layer too long) shows here, read once per frame like
  // the waveform does, so a slider drag never renders more than the screen can show.
  function queueErr() { if (!errRaf) errRaf = requestAnimationFrame(paintErr) }
  function paintErr() {
    errRaf = 0
    if (destroyed) return
    const s = S()
    let msg = s.error || ''
    if (s.sound && !msg) { try { const r = store.render(); msg = (r && r.error) || '' } catch (e) { msg = e.message } }
    errBox.hidden = !msg
    errBox.innerHTML = msg ? `${icon('warn')}<span>${esc(msg)}</span>` : ''
    for (const c of cards.values()) {
      const name = defOf(c.type).name
      c.li.classList.toggle('fxc-bad', Boolean(msg) && msg.includes(`${name}:`))
    }
  }

  // ------------------------------------------------------------ wiring ----
  targetBtn.addEventListener('click', openTarget)
  addBtn.addEventListener('click', () => openAdd(addBtn))
  abBtn.addEventListener('click', bypassAll)
  const off = store.on('change', render)
  render(null)

  return {
    /** Open the 'Add effect' menu (the shell may call it, e.g. from a shortcut). */
    openAdd: () => openAdd(addBtn),
    destroy() {
      destroyed = true
      off()
      cancelAnimationFrame(errRaf)
      if (drag) endDrag(false)
      if (addMenu) addMenu.close()
      if (targetMenu) targetMenu.close()
      root.remove()
    },
  }
}

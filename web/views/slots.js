// The Slots tab and the slot view (CONTRACT-2.md, "UI"). Owner: agent integrator.
//
//   const slots = mountSlots(ctx, { rail, view, outposts, playSequence })
//     -> { destroy(), selectSlot(id), handleKey(e), playCard(i), replay(), played(what), loadPicks(), refresh() }
//   playSequence(id, mode): the shell's Play in context; replay() calls it when a play-through
//   was the last thing played (the shell reports it with played({ type: 'seq', id, mode })).
//
// Rail (the Slots tab): for Outposts the 23 moments by family with their picked marks and
// "N of 23 picked"; for any other game its own slots (add, rename, loudness, remove).
// View (the main area): one slot. For Outposts: today's shipped file, the three drafts and his
// own sounds for that moment, each with play (keys 1-5), its waveform, its check badges, Pick and
// Open in editor, plus the busy moment. For a game: the sounds in that slot, Pick, Open in
// editor, a new sound for the slot, or one moved in from the library.
//
// Picks: Outposts keeps them in data/picks.json (v1 route: { moment: 'today' | draft id | sound
// id }); a game keeps them in its project.json as `picks: { slotId: soundId }`. The active
// project's picks live in store key `picks`. Shell keys used: slotId, mainView, streak.

import { button, menu, popover, toast, tooltip, icon, closePopovers } from '../editor/controls.js'
import { openSound, confirmLeave, uniqueName, assignSlot, openGenerator, uploadFiles, openProjectDialog } from '../library.js'
import { pillsHtml, silentHtml, failCount, fmtLen, fmtSec, esc, TIER_UI } from './checks.js'

const SR = 44100
const MOOD_TEXT = { up: 'Should rise', down: 'Should fall', neutral: 'Can rise or fall' }
const TIER_ORDER = ['big', 'small', 'notice', 'tap']
const FAMILY_START = {
  touch: { v: 'wood', n: 'Bb5', len: 0.05 }, paper: { v: 'paper', n: 'up', len: 0.16 },
  clan: { v: 'pluck', n: 'Eb5', len: 0.14 }, sea: { v: 'wave', n: 'lap', len: 0.6 },
  progress: { v: 'pan', n: 'Eb5', len: 0.3 },
}
const MARK = `<span class="mark" aria-hidden="true">${icon('check', { cls: 'ok' })}${icon('warn', { cls: 'warn' })}</span>`
const reduced = () => typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches
const clamp = (x, a, b) => Math.min(b, Math.max(a, x))
const tabFor = (sound) => {
  const k = sound && sound.layers && sound.layers[0] ? sound.layers[0].kind : 'notes'
  return k === 'gen' ? 'generate' : k === 'audio' ? 'effects' : 'notes'
}

function h(tag, cls, html) {
  const e = document.createElement(tag)
  if (cls) e.className = cls
  if (html != null) e.innerHTML = html
  return e
}

export function mountSlots(ctx, { rail, view, outposts: O, playSequence = null }) {
  const { store, kit, api, audio } = ctx
  let destroyed = false
  let cards = []            // [{ key, kind, el, canvas, data, error, title }]
  let maxDur = 0.5
  let playingKey = null
  let renderToken = 0
  let lastPlayed = null
  let needsView = false     // the slot view is hidden and out of date

  const st = () => store.get()
  const project = () => st().project
  const isOutposts = () => Boolean(project() && project().kind === 'outposts')
  const slotsOf = () => {
    const p = project()
    if (!p) return []
    if (p.kind === 'outposts') return O.MOMENTS.map((m) => ({ id: m.id, name: m.name, what: m.what, tier: m.tier, family: m.family }))
    return Array.isArray(p.slots) ? p.slots : []
  }
  const slotById = (id) => slotsOf().find((s) => s.id === id) || null
  // the app's own words for a tier, the same as the sound header's Loudness menu
  const tierName = (t) => (t && TIER_UI[t]) || TIER_UI.none
  const say = (msg, opts) => (ctx.toast || toast)(msg, opts)

  // ================================================================ rail ====
  const railRoot = h('div', 'sl')
  railRoot.innerHTML = `
    <div class="sl-head">
      <p class="sl-count"><b class="sl-n">0</b> of <span class="sl-total">0</span> picked</p>
      <div class="sl-bar" aria-hidden="true"><span></span></div>
    </div>
    <div class="sl-list" aria-label="Slots"></div>
    <div class="sl-foot" hidden></div>`
  rail.append(railRoot)
  const listEl = railRoot.querySelector('.sl-list')
  const footEl = railRoot.querySelector('.sl-foot')

  function renderRail() {
    const p = project()
    const sid = st().slotId
    if (!p) { listEl.innerHTML = ''; footEl.hidden = true; return }
    const parts = []
    if (p.kind === 'outposts') {
      for (const fam of O.families) {
        const f = (kit.language && kit.language.FAMILIES[fam]) || { name: fam, instrument: '' }
        parts.push(`<div class="sl-group" role="group" aria-label="${esc(f.name)}"><div class="sl-ghead">${esc(f.name)}<span>${esc(f.instrument)}</span></div>`)
        for (const m of O.MOMENTS.filter((x) => x.family === fam)) parts.push(rowHtml(m.id, m.name, fam, m.id === sid))
        parts.push('</div>')
      }
    } else {
      const slots = slotsOf()
      if (!slots.length) {
        parts.push(`<div class="sl-empty"><p><b>No slots yet.</b> Slots are the places in ${esc(p.name)} that need a sound, like Jump or Coin.</p></div>`)
      }
      for (const s of slots) parts.push(rowHtml(s.id, s.name, null, s.id === sid, true))
    }
    listEl.innerHTML = parts.join('')
    alignRailEnd()
    // game foot: add a slot, edit them all
    footEl.hidden = p.kind === 'outposts'
    if (p.kind !== 'outposts') {
      footEl.replaceChildren(
        button({ label: 'Add slot', icon: 'plus', size: 'sm', cls: 'sl-add', onClick: () => startAddSlot() }),
        button({ label: 'Edit slots', icon: 'sliders', size: 'sm', kind: 'ghost', title: `Rename ${p.name}, or change its slots and their loudness`, onClick: () => openProjectDialog(ctx, { project: project() }) }),
      )
    }
    paintMarks()
  }

  function rowHtml(id, name, fam, selected, more = false) {
    const face = fam ? ` style="--face:var(--face-${esc(fam)})"` : ''
    return `<div class="sl-row${selected ? ' is-sel' : ''}" data-slot="${esc(id)}"${face}>
      <button type="button" class="sl-open" aria-current="${selected ? 'true' : 'false'}">${MARK}<span class="sl-txt"><b>${esc(name)}</b><small></small></span></button>
      ${more ? `<button type="button" class="sl-more" aria-label="${esc(name)}: more">${icon('chevron')}</button>` : ''}
    </div>`
  }

  function paintMarks() {
    const slots = slotsOf()
    let n = 0
    for (const s of slots) {
      const row = listEl.querySelector(`.sl-row[data-slot="${CSS.escape(s.id)}"]`)
      const p = pickState(s.id)
      if (p.state === 'picked') n++
      if (!row) continue
      const mark = row.querySelector('.mark')
      mark.classList.toggle('picked', p.state === 'picked')
      mark.classList.toggle('missing', p.state === 'missing')
      let small = p.text
      if (!isOutposts()) {
        const k = soundsIn(s.id).length
        small = p.state === 'picked' ? `Picked: ${p.text}` : p.state === 'missing' ? p.text : k ? `${k} sound${k === 1 ? '' : 's'}` : 'No sounds yet'
      }
      row.querySelector('small').textContent = small
      row.querySelector('.sl-open').setAttribute('aria-label', `${s.name}. ${p.state === 'picked' ? `Picked: ${p.text}` : p.text}.`)
    }
    railRoot.querySelector('.sl-n').textContent = String(n)
    railRoot.querySelector('.sl-total').textContent = String(slots.length)
    railRoot.querySelector('.sl-bar span').style.width = `${slots.length ? (n / slots.length) * 100 : 0}%`
  }

  function paintSelected() {
    const sid = st().slotId
    for (const row of listEl.querySelectorAll('.sl-row')) {
      const on = row.dataset.slot === sid && st().mainView === 'slot'
      row.classList.toggle('is-sel', on)
      row.querySelector('.sl-open').setAttribute('aria-current', String(on))
      if (on && !rail.hidden && rail.offsetParent) revealRow(row, true)
    }
  }

  // ---- rail scrolling: never leave a family heading or a row cut in half at the top
  /** Scroll positions that start the list on a whole heading or row. */
  function railStops() {
    const lr = listEl.getBoundingClientRect()
    const out = [0]
    for (const el of listEl.querySelectorAll('.sl-ghead, .sl-row')) {
      // the element's top (less its margin) at the list's top edge: the one above is out of sight
      const mt = parseFloat(getComputedStyle(el).marginTop) || 0
      const t = Math.round(el.getBoundingClientRect().top - lr.top + listEl.scrollTop - mt)
      if (t > 0) out.push(t)
    }
    return out
  }
  /** Bring a row into view (centred when `center`), stopping on a whole heading or row. */
  function revealRow(row, center = false) {
    const lr = listEl.getBoundingClientRect()
    const rr = row.getBoundingClientRect()
    const H = listEl.clientHeight
    if (!H) return
    const top = rr.top - lr.top + listEl.scrollTop
    const bot = top + rr.height
    const cur = listEl.scrollTop
    if (top >= cur && bot <= cur + H) return   // already whole in view: the list stays put
    const want = center ? top - (H - rr.height) / 2 : top < cur ? top : bot - H
    listEl.scrollTop = snapTo(want, top, bot)
  }
  function snapTo(want, top, bot) {
    const H = listEl.clientHeight
    const max = Math.max(0, listEl.scrollHeight - H)
    let best = null
    for (const c of railStops()) {
      if (c > max + 0.5 || top < c || bot > c + H) continue
      if (best == null || Math.abs(c - want) < Math.abs(best - want)) best = c
    }
    return best != null ? best : clamp(want, 0, max)
  }
  /** Pad the end of the list so its last scroll position is a stop too. */
  function alignRailEnd() {
    listEl.style.paddingBottom = ''
    const H = listEl.clientHeight
    if (!H || rail.hidden) return
    const max = listEl.scrollHeight - H
    if (max <= 0) return
    const next = railStops().find((c) => c >= max - 0.5)
    if (next != null && next - max > 0.5) {
      const pad = parseFloat(getComputedStyle(listEl).paddingBottom) || 0
      listEl.style.paddingBottom = `${Math.ceil(pad + next - max)}px`
    }
  }

  listEl.addEventListener('click', (e) => {
    const more = e.target.closest('.sl-more')
    const row = e.target.closest('.sl-row')
    if (!row) return
    if (more) { slotMenu(row.dataset.slot, more); return }
    if (e.target.closest('.sl-open')) selectSlot(row.dataset.slot, { focus: false })
  })
  listEl.addEventListener('keydown', (e) => {
    if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(e.key)) return
    const opens = [...listEl.querySelectorAll('.sl-open')]
    const i = opens.indexOf(document.activeElement)
    if (i < 0) return
    e.preventDefault()
    e.stopPropagation()
    const j = e.key === 'Home' ? 0 : e.key === 'End' ? opens.length - 1 : clamp(i + (e.key === 'ArrowDown' ? 1 : -1), 0, opens.length - 1)
    const row = opens[j].closest('.sl-row')
    opens[j].focus({ preventScroll: true })
    selectSlot(row.dataset.slot, { focus: false })
    revealRow(row)
  })

  /** Show a slot in the main view. */
  function selectSlot(id, { focus = false } = {}) {
    if (!slotById(id)) return
    if (st().slotId !== id) audio.stop()
    store.set({ slotId: id, mainView: 'slot' })
    remember(id)
    const row = listEl.querySelector(`.sl-row[data-slot="${CSS.escape(id)}"]`)
    if (row) {
      if (!rail.hidden && rail.offsetParent) revealRow(row)
      if (focus) row.querySelector('.sl-open').focus({ preventScroll: true })
    }
  }
  function remember(id) {
    try {
      const all = JSON.parse(localStorage.getItem('sw.slot') || '{}')
      all[project().id] = id
      localStorage.setItem('sw.slot', JSON.stringify(all))
    } catch { /* private mode */ }
  }
  function lastSlot() {
    try { return JSON.parse(localStorage.getItem('sw.slot') || '{}')[project().id] || null } catch { return null }
  }

  // ---- game slots: add, rename, loudness, remove
  async function saveSlots(slots, picks) {
    const p = project()
    const next = { ...p, slots }
    if (picks) next.picks = picks
    const saved = await api.saveProject(next)
    store.set({ project: saved, picks: saved.picks || {} })
    store.loadProjects().catch(() => {})
    return saved
  }

  function startAddSlot() {
    const p = project()
    if (!p || p.kind === 'outposts') return
    listEl.querySelector('.sl-adding')?.remove()
    const row = h('div', 'sl-row sl-adding')
    row.innerHTML = `<label class="sl-edit">${icon('plus')}<input type="text" maxlength="60" spellcheck="false" placeholder="Slot name, like Jump" aria-label="New slot name"></label>`
    listEl.append(row)
    const input = row.querySelector('input')
    input.focus()
    row.scrollIntoView({ block: 'nearest' })
    let done = false
    const finish = async (commit) => {
      if (done) return
      done = true
      const name = input.value.trim()
      row.remove()
      if (!commit || !name) return
      try {
        const before = new Set(slotsOf().map((s) => s.id))
        const saved = await saveSlots([...slotsOf(), { name, tier: 'small' }])
        const added = (saved.slots || []).find((s) => !before.has(s.id))
        if (added) selectSlot(added.id)
        say(`Added the slot “${name}”`, { kind: 'ok' })
      } catch (e) { say(`Could not add the slot: ${e.message}`, { kind: 'error' }) }
    }
    input.addEventListener('keydown', (e) => {
      e.stopPropagation()
      if (e.key === 'Enter') { e.preventDefault(); finish(true) }
      else if (e.key === 'Escape') { e.preventDefault(); finish(false) }
    })
    input.addEventListener('blur', () => finish(true))
  }

  function renameSlot(id) {
    const row = listEl.querySelector(`.sl-row[data-slot="${CSS.escape(id)}"]`)
    const s = slotById(id)
    if (!row || !s) return
    const edit = h('label', 'sl-edit')
    edit.innerHTML = `${icon('sliders')}<input type="text" maxlength="60" spellcheck="false" aria-label="Slot name">`
    const input = edit.querySelector('input')
    input.value = s.name
    row.classList.add('is-renaming')
    row.prepend(edit)
    input.focus()
    input.select()
    let done = false
    const finish = async (commit) => {
      if (done) return
      done = true
      const name = input.value.trim()
      edit.remove()
      row.classList.remove('is-renaming')
      if (!commit || !name || name === s.name) return
      try {
        await saveSlots(slotsOf().map((x) => (x.id === id ? { ...x, name } : x)))
        say(`Renamed to “${name}”`, { kind: 'ok' })
      } catch (e) { say(`Could not rename it: ${e.message}`, { kind: 'error' }) }
    }
    input.addEventListener('keydown', (e) => {
      e.stopPropagation()
      if (e.key === 'Enter') { e.preventDefault(); finish(true) }
      else if (e.key === 'Escape') { e.preventDefault(); finish(false) }
    })
    input.addEventListener('blur', () => finish(true))
  }

  function slotMenu(id, anchor) {
    const s = slotById(id)
    if (!s) return
    const tiers = [...TIER_ORDER, null].map((t) => ({ value: `tier:${t}`, label: t ? tierName(t) : 'No leveling', checked: (s.tier || null) === t, what: t ? `Sounds here sit at ${kit.language.TIERS[t].db} dB.` : 'Left as they are.' }))
    menu(anchor, [
      { value: 'rename', label: 'Rename', icon: 'sliders' },
      { group: 'Loudness' }, ...tiers,
      { separator: true },
      { value: 'remove', label: 'Remove slot', icon: 'trash', what: 'Its sounds stay in the library.' },
    ], {
      placement: 'bottom-end', minWidth: 250,
      onPick: async (v) => {
        if (v === 'rename') renameSlot(id)
        else if (v === 'remove') confirmRemove(id, anchor)
        else if (v.startsWith('tier:')) {
          const t = v.slice(5) === 'null' ? null : v.slice(5)
          try {
            await saveSlots(slotsOf().map((x) => (x.id === id ? { ...x, tier: t } : x)))
            say(`${s.name}: ${t ? tierName(t) : 'no leveling'}. New sounds in it level to that.`, { kind: 'ok' })
          } catch (e) { say(`Could not change it: ${e.message}`, { kind: 'error' }) }
        }
      },
    })
  }

  function confirmRemove(id, anchor) {
    const s = slotById(id)
    const n = soundsIn(id).length
    const box = h('div', 'sl-confirm')
    box.innerHTML = `<p><b>Remove “${esc(s.name)}”?</b> ${n ? `Its ${n} sound${n === 1 ? '' : 's'} stay${n === 1 ? 's' : ''} in the library, without a slot.` : 'It has no sounds.'}</p>`
    const row = h('div', 'sl-confirm-row')
    const pop = popover(anchor, box, { placement: 'bottom-end', minWidth: 260 })
    row.append(
      button({ label: 'Cancel', size: 'sm', onClick: () => pop.close() }),
      button({ label: 'Remove', size: 'sm', kind: 'danger', icon: 'trash', onClick: async () => {
        pop.close()
        try {
          for (const x of soundsIn(id)) await assignSlot(ctx, x.id, null)
          const picks = { ...(st().picks || {}) }
          delete picks[id]
          await saveSlots(slotsOf().filter((x) => x.id !== id), picks)
          if (st().slotId === id) {
            const first = slotsOf()[0]
            store.set({ slotId: first ? first.id : null })
          }
          say(`Removed the slot “${s.name}”`, { kind: 'ok' })
        } catch (e) { say(`Could not remove it: ${e.message}`, { kind: 'error' }) }
      } }),
    )
    box.append(row)
  }

  // =============================================================== picks ====
  async function loadPicks() {
    const p = project()
    if (!p) { store.set({ picks: {} }); return }
    if (p.kind === 'outposts') {
      try {
        const picks = await api.getPicks()
        store.set({ picks: picks && typeof picks === 'object' && !Array.isArray(picks) ? picks : {} })
      } catch (e) {
        store.set({ picks: {} })
        say(`Could not load your picks: ${e.message}`, { kind: 'error' })
      }
    } else {
      store.set({ picks: p.picks && typeof p.picks === 'object' ? { ...p.picks } : {} })
    }
  }

  function pickState(slotId) {
    if (isOutposts()) return O.pickState(slotId)
    const v = (st().picks || {})[slotId]
    if (!v) return { state: 'none', text: 'Not picked yet' }
    const s = (st().sounds || []).find((x) => x.id === v)
    return s ? { state: 'picked', kind: 'mine', value: v, sound: s, text: s.name, label: s.name } : { state: 'missing', value: v, text: 'Pick is gone, pick again' }
  }

  async function writePicks(next) {
    if (isOutposts()) await api.putPicks(next)
    else {
      const saved = await api.saveProject({ ...project(), picks: next })
      store.set({ project: saved })
    }
  }

  async function setPick(slotId, value, name) {
    const before = { ...(st().picks || {}) }
    const next = { ...before }
    const clearing = before[slotId] === value
    if (clearing) delete next[slotId]
    else next[slotId] = value
    store.set({ picks: next })
    const s = slotById(slotId)
    try {
      await writePicks(next)
    } catch (e) {
      store.set({ picks: before })
      say(`Could not save the pick: ${e.message}`, { kind: 'error' })
      return
    }
    const card = cards.find((c) => c.pickValue === value)
    const fails = card && card.data && card.data.checks ? failCount(card.data.checks) : 0
    let msg = clearing ? `Cleared your pick for ${s.name}.` : value === 'today' ? `Keeping today’s sound for ${s.name}.` : `Picked “${name}” for ${s.name}.`
    if (!clearing && fails) msg += ` Heads up: ${fails} check${fails === 1 ? '' : 's'} fail${fails === 1 ? 's' : ''}.`
    say(msg, {
      kind: clearing ? 'info' : 'ok', action: 'Undo',
      onAction: async () => {
        store.set({ picks: before })
        try { await writePicks(before) } catch (e) { say(`Could not undo it: ${e.message}`, { kind: 'error' }) }
      },
    })
  }

  // ========================================================== slot view ====
  const viewRoot = h('div', 'sv')
  view.append(viewRoot)

  const soundsIn = (slotId) => (st().sounds || []).filter((s) => s.slot === slotId)

  function renderView() {
    needsView = false
    const p = project()
    const sid = st().slotId
    const s = slotById(sid)
    stopCardPlay()
    cards = []
    const token = ++renderToken
    if (!p) { viewRoot.innerHTML = ''; return }
    if (!s) {
      viewRoot.innerHTML = `<div class="sv-blank">${isOutposts() ? '<h2>Pick a moment</h2><p>Choose one of the 23 moments on the left to hear today’s sound beside the drafts.</p>'
        : slotsOf().length ? '<h2>Pick a slot</h2><p>Choose a slot on the left to hear its sounds and pick one.</p>'
          : `<h2>${esc(p.name)} has no slots yet</h2><p>A slot is a place in the game that needs a sound: Jump, Coin, Game over. Add them on the left, or start from a quick list.</p>`}</div>`
      if (!isOutposts() && !slotsOf().length) {
        const row = h('div', 'sv-actions')
        row.append(button({ label: 'Add slots', icon: 'plus', kind: 'gold', onClick: () => openProjectDialog(ctx, { project: project() }) }))
        viewRoot.querySelector('.sv-blank').append(row)
      }
      return
    }
    viewRoot.innerHTML = ''
    viewRoot.append(headEl(s))
    const list = h('div', 'sv-cards')
    viewRoot.append(list)
    const defs = []
    if (isOutposts()) {
      const m = O.byId[s.id]
      defs.push({ group: 'Today in the game', items: [{ key: 'today', kind: 'today', title: 'Today’s sound', sub: m.today.replace(/\.mp3$/, ''), pickValue: 'today' }] })
      const drafts = O.candidatesFor(s.id)
      defs.push({ group: 'Drafts', what: 'Read-only. Open one in the editor to make it yours.', items: drafts.map((r) => ({ key: `draft:${r.id}`, kind: 'draft', recipe: r, title: r.label || r.id, sub: `draft ${O.letterOf(r)}`, pickValue: r.id })) })
    }
    const mine = soundsIn(s.id)
    defs.push({ group: isOutposts() ? 'Yours' : `Sounds in ${s.name}`, items: mine.map((x) => ({ key: `mine:${x.id}`, kind: 'mine', sound: x, title: x.name, sub: 'yours', pickValue: x.id })), mine: true })
    let i = 0
    for (const g of defs) {
      const sec = h('section', 'sv-group')
      sec.innerHTML = `<h3>${esc(g.group)}${g.what ? `<span>${esc(g.what)}</span>` : ''}</h3>`
      for (const it of g.items) {
        const c = makeCard(it, i++)
        cards.push(c)
        sec.append(c.el)
      }
      if (g.mine) sec.append(mineActions(s, g.items.length))
      list.append(sec)
    }
    if (isOutposts()) viewRoot.append(busyEl())
    paintCards()
    fillCards(token)
  }

  function headEl(s) {
    const head = h('header', 'sv-head')
    const pick = pickState(s.id)
    let pickLine
    if (pick.state === 'picked') pickLine = `Your pick: <b>${esc(pick.label === 'today’s sound' ? 'today’s sound (kept)' : pick.label)}</b>.`
    else if (pick.state === 'missing') pickLine = `<span class="warn">Your pick (${esc(pick.value)}) isn’t here any more. Pick again.</span>`
    else if (isOutposts()) pickLine = 'Not picked yet. Play each one (keys 1 to 5), then pick.'
    else pickLine = soundsIn(s.id).length ? 'Not picked yet. Play each one (keys 1 to 5), then pick the one the game should use.' : ''
    if (isOutposts()) {
      const m = O.byId[s.id]
      const fam = (kit.language && kit.language.FAMILIES[m.family]) || { name: m.family, instrument: '' }
      const tier = (kit.language && kit.language.TIERS[m.tier]) || { name: m.tier, db: '', maxLen: 0 }
      const maxLen = m.maxLen ?? tier.maxLen
      let streakLine = ''
      if (m.id === 'checkin') {
        const stp = O.semisFor('checkin')
        streakLine = `<p class="sv-what sv-streak">Streak day ${O.streak()}: notes play ${stp === 0 ? 'at their own pitch' : `${stp} semitone${stp === 1 ? '' : 's'} up`}. Files and generated sounds climb by playing faster and stop at a fifth (day 5 on). Change the day in the bar at the bottom.</p>`
      }
      head.innerHTML = `
        <div class="sv-top"><h2>${esc(m.name)}</h2>
          <span class="chip face" style="--face:var(--face-${esc(m.family)})">${esc(fam.name)} · ${esc(fam.instrument)}</span>
          <span class="chip" tabindex="0" data-swc-tip="${esc(`${tierName(m.tier)}\nEach tier has one loudness, so sounds of the same weight match. This one aims for ${tier.db} dB.`)}">${esc(tierName(m.tier))}</span>
          <span class="chip">Up to ${esc(fmtSec(maxLen))}</span>
          <span class="chip">${esc(MOOD_TEXT[m.mood] || m.mood)}</span>
        </div>
        <p class="sv-what">${esc(m.what)}</p>${streakLine}
        <p class="sv-pick">${pickLine}</p>`
    } else {
      head.innerHTML = `
        <div class="sv-top"><h2>${esc(s.name)}</h2>
          <span class="chip" tabindex="0" data-swc-tip="${esc(s.tier ? `${tierName(s.tier)}\nSounds in this slot are leveled to ${kit.language.TIERS[s.tier].db} dB, so they match the rest of the game.` : 'No leveling\nSounds in this slot keep their own loudness.')}">${esc(tierName(s.tier))}</span>
        </div>
        ${s.what ? `<p class="sv-what">${esc(s.what)}</p>` : ''}
        ${pickLine ? `<p class="sv-pick">${pickLine}</p>` : ''}`
    }
    const open = st().sound
    if (open) {
      const back = button({ label: `Back to ${open.name}`, icon: 'wave', size: 'sm', cls: 'sv-back', title: 'The sound open in the editor', onClick: () => store.set({ mainView: 'editor' }) })
      head.querySelector('.sv-top').append(back)
    }
    return head
  }

  function mineActions(s, count) {
    const row = h('div', 'sv-actions')
    if (!count) {
      const p = h('p', 'sv-empty')
      p.innerHTML = isOutposts()
        ? '<b>None of yours yet.</b> Open a draft or today’s file in the editor and save it, or start one from scratch.'
        : `<b>No sounds in ${esc(s.name)} yet.</b> Make one from scratch, upload a file, or move one in from the library.`
      row.append(p)
    }
    const newBtn = button({ label: isOutposts() ? 'Start your own' : `New sound for ${s.name}`, icon: 'plus', kind: count ? '' : 'gold', cls: 'sv-new' })
    newBtn.setAttribute('aria-haspopup', 'menu')
    newBtn.addEventListener('click', () => {
      menu(newBtn, [
        { value: 'gen', label: 'Generate', icon: 'wand', what: 'Coin, laser, jump, explosion: pick a kind and roll the dice.' },
        { value: 'notes', label: 'Compose with notes', icon: 'note', what: 'Draw notes on a grid with nine instruments.' },
        { value: 'upload', label: 'Upload a file', icon: 'upload', what: 'WAV, MP3, OGG, FLAC, M4A or AIFF.' },
      ], { onPick: (v) => newForSlot(s, v), minWidth: 280 })
    })
    row.append(newBtn)
    const others = (st().sounds || []).filter((x) => x.slot !== s.id)
    if (others.length) {
      const put = button({ label: 'Put a sound here', icon: 'folder', kind: 'ghost', cls: 'sv-put' })
      put.setAttribute('aria-haspopup', 'menu')
      put.addEventListener('click', () => {
        menu(put, others.slice(0, 60).map((x) => ({ value: x.id, label: x.name, what: x.slot ? `Now in ${slotById(x.slot)?.name || 'another slot'}` : 'In no slot yet' })), {
          search: others.length > 8, placeholder: 'Find a sound', minWidth: 280, title: `Put in ${s.name}`,
          onPick: async (id) => {
            try { await assignSlot(ctx, id, s.id); say(`Moved it into ${s.name}`, { kind: 'ok' }) } catch (e) { say(e.message, { kind: 'error' }) }
          },
        })
      })
      row.append(put)
    }
    return row
  }

  async function newForSlot(s, how) {
    const p = project()
    try {
      if (how === 'gen') {
        const saved = await openGenerator(ctx)
        if (saved) { await waitFor(() => st().soundId === saved.id); await assignSlot(ctx, saved.id, s.id) }
        return
      }
      if (how === 'upload') {
        const input = document.createElement('input')
        input.type = 'file'
        input.multiple = true
        input.accept = 'audio/*,.wav,.mp3,.ogg,.flac,.m4a,.aif,.aiff'
        input.hidden = true
        input.addEventListener('change', async () => {
          const files = [...(input.files || [])]
          input.remove()
          if (!files.length) return
          const made = await uploadFiles(ctx, files)
          if (made.length) await waitFor(() => st().soundId === made[0].id, 2000)
          for (const x of made) await assignSlot(ctx, x.id, s.id).catch(() => {})
        })
        document.body.append(input)
        input.click()
        return
      }
      const names = [...(st().sounds || []).map((x) => x.name), st().sound ? st().sound.name : ''].filter(Boolean)
      const tier = isOutposts() ? O.byId[s.id].tier : s.tier || null
      const doc = kit.sound.newSound({ name: uniqueName(isOutposts() ? `My ${s.name}` : s.name, names), project: p.id, slot: s.id, tier })
      if (isOutposts()) {
        const f = FAMILY_START[O.byId[s.id].family] || FAMILY_START.touch
        doc.layers = [kit.sound.newLayer('notes', { notes: [{ v: f.v, n: f.n, at: 0, len: f.len, lv: 1 }] })]
      }
      if (await openSound(ctx, doc, { tab: 'notes' })) store.set({ dirty: true, mainView: 'editor' })
    } catch (e) {
      say(e.message, { kind: 'error' })
    }
  }

  function waitFor(cond, ms = 2500) {
    return new Promise((resolve) => {
      const t0 = performance.now()
      const tick = () => { if (cond() || performance.now() - t0 > ms) resolve(); else requestAnimationFrame(tick) }
      tick()
    })
  }

  // ---- busy moment
  function busyEl() {
    const box = h('section', 'sv-busy')
    box.innerHTML = `<div class="sv-busy-txt"><h3>Busy moment</h3><p>The check-in, a clan line, a tap and a reward ring together. In key they blend; pushed off the key they clash. It uses your picks, or the first draft.</p></div>`
    const acts = h('div', 'sv-busy-acts')
    acts.append(
      button({ label: 'In key', icon: 'play', kind: 'green', cls: 'sv-busy-in', title: 'Four sounds at once, all in E flat', onClick: () => playBusy(false) }),
      button({ label: 'Off key', icon: 'play', cls: 'sv-busy-off', title: 'The same four, each pushed off the key', onClick: () => playBusy(true) }),
    )
    box.append(acts)
    return box
  }
  async function playBusy(off) {
    audio.unlock()
    const r = await O.mixBusy(off)
    lastPlayed = { type: 'busy', off }
    audio.play(r.samples, { label: off ? 'Busy moment, off key' : 'Busy moment, in key' })
  }

  // ---- cards
  function makeCard(it, i) {
    const el = h('article', `card card-${it.kind}`)
    el.dataset.key = it.key
    const n = i + 1
    const kbd = n <= 5 ? `<span class="kbd" aria-hidden="true">${n}</span>` : '<span class="kbd none" aria-hidden="true"></span>'
    el.innerHTML = `
      <div class="c-keys">${kbd}</div>
      <div class="c-title"><b>${esc(it.title)}</b><span><span class="len">…</span> · ${esc(it.sub)}<span class="tag"></span></span></div>
      <canvas class="c-wave" aria-hidden="true"></canvas>
      <div class="c-checks" role="list" aria-label="Checks"></div>
      <div class="c-acts"></div>`
    const play = button({ label: `Play ${it.title}${n <= 5 ? ` (key ${n})` : ''}`, icon: 'play', kind: 'gold', iconOnly: true, cls: 'c-play' })
    play.addEventListener('click', () => playCard(i))
    el.querySelector('.c-keys').append(play)
    const pick = button({ label: 'Pick', size: 'sm', cls: 'c-pick' })
    pick.addEventListener('click', () => setPick(st().slotId, it.pickValue, it.title))
    const edit = button({ label: 'Open in editor', icon: 'sliders', size: 'sm', cls: 'c-edit', title: it.kind === 'draft' ? 'Open in editor\nA copy of this draft becomes your own sound for this moment.' : it.kind === 'today' ? 'Open in editor\nToday’s file becomes an audio layer in a new sound you can cut, fade and add effects to.' : 'Open in editor' })
    edit.addEventListener('click', () => openCard(it))
    el.querySelector('.c-acts').append(pick, edit)
    return { ...it, el, canvas: el.querySelector('.c-wave'), playBtn: play, pickBtn: pick, data: null, error: null }
  }

  function paintCards() {
    const sid = st().slotId
    const pick = (st().picks || {})[sid]
    const pst = pickState(sid)
    for (const c of cards) {
      const picked = pick != null && (pick === c.pickValue || (pst.state === 'picked' && pst.kind === 'mine' && c.kind === 'mine' && pst.sound && pst.sound.id === c.sound.id))
      c.el.classList.toggle('picked', picked)
      c.el.classList.toggle('playing', c.key === playingKey)
      c.pickBtn.setAttribute('aria-pressed', String(picked))
      c.pickBtn.classList.toggle('swc-green', picked)
      c.pickBtn.innerHTML = picked ? `${icon('check')}<span>Picked</span>` : '<span>Pick</span>'
      tooltip(c.pickBtn, picked ? 'Your pick\nPress again to clear it.' : c.kind === 'today' ? 'Keep today’s sound for this slot' : 'Use this sound for this slot')
      c.playBtn.innerHTML = icon(c.key === playingKey ? 'stop' : 'play')
      const open = st().sound
      const editing = c.kind === 'mine' && open && open.id === c.sound.id
      c.el.querySelector('.tag').textContent = editing ? (st().dirty ? ' · editing, not saved' : ' · open') : ''
    }
  }

  async function fillCards(token) {
    // drafts first (fast, synchronous), then today's file and his sounds
    for (const c of cards) {
      if (c.kind === 'draft') {
        const r = O.draft(c.recipe, st().slotId)
        if (r.ok) c.data = r
        else c.error = r.error
        fillCard(c)
      }
    }
    redraw()
    for (const c of cards) {
      if (c.kind === 'draft') continue
      try {
        const r = c.kind === 'today' ? await O.today(st().slotId) : await O.mine(c.sound)
        if (token !== renderToken || destroyed) return
        if (r.ok) c.data = r
        else c.error = r.error
      } catch (e) {
        if (token !== renderToken || destroyed) return
        c.error = e
      }
      fillCard(c)
      redraw()
    }
  }

  function fillCard(c) {
    const el = c.el
    el.classList.toggle('broken', Boolean(c.error))
    const box = el.querySelector('.c-checks')
    const len = el.querySelector('.len')
    if (c.error) {
      len.textContent = '?'
      box.innerHTML = `<p class="c-err" role="alert">${esc(c.kind === 'today' ? 'Couldn’t open today’s file: ' : 'Can’t play this one: ')}${esc(c.error.message || String(c.error))}</p>`
      c.playBtn.disabled = true
      return
    }
    if (!c.data) return
    c.playBtn.disabled = false
    len.textContent = fmtLen(c.data.lengthS ?? c.data.duration)
    box.innerHTML = c.data.silent ? silentHtml({ compact: true }) : pillsHtml(c.data.checks, { compact: true })
    if (c.data.note) box.insertAdjacentHTML('beforeend', `<span class="c-note" tabindex="0" data-swc-tip="${esc(`Why only these\n${c.data.note}`)}">${icon('info')}</span>`)
  }

  // ---- waveforms
  function peaksOf(samples, w, dur) {
    const out = new Float32Array(w).fill(-1)
    const per = dur / w
    const total = samples.length / SR
    for (let x = 0; x < w; x++) {
      const t0 = x * per
      if (t0 >= total) break
      const i0 = Math.floor(t0 * SR)
      const i1 = Math.min(samples.length, Math.max(i0 + 1, Math.floor((t0 + per) * SR)))
      let mx = 0
      for (let i = i0; i < i1; i++) { const v = Math.abs(samples[i]); if (v > mx) mx = v }
      const db = 20 * Math.log10(mx + 1e-9)
      out[x] = clamp((db + 54) / 54, 0.02, 1)
    }
    return out
  }
  function drawWave(c, at = -1) {
    const cv = c.canvas
    if (!cv || !cv.isConnected) return
    const dpr = window.devicePixelRatio || 1
    const w = cv.clientWidth
    const ht = cv.clientHeight
    if (!w || !ht) return
    const W = Math.round(w * dpr)
    const H = Math.round(ht * dpr)
    if (cv.width !== W || cv.height !== H) { cv.width = W; cv.height = H }
    const g = cv.getContext('2d')
    g.setTransform(dpr, 0, 0, dpr, 0, 0)
    g.clearRect(0, 0, w, ht)
    const color = getComputedStyle(cv).color
    g.fillStyle = color
    g.globalAlpha = 0.3
    g.fillRect(0, ht / 2 - 0.5, w, 1)
    g.globalAlpha = 1
    if (c.data && c.data.samples) {
      const key = `${Math.round(w)}|${maxDur}`
      if (c.peakKey !== key || c.peakSrc !== c.data) { c.peaks = peaksOf(c.data.samples, Math.round(w), maxDur); c.peakKey = key; c.peakSrc = c.data }
      const p = c.peaks
      const half = ht / 2 - 3
      g.beginPath()
      for (let x = 0; x < p.length; x++) {
        if (p[x] < 0) continue
        const a = Math.max(0.5, p[x] * half)
        g.rect(x, ht / 2 - a, 1, a * 2)
      }
      g.fill()
    }
    if (at >= 0) {
      const x = clamp((at / maxDur) * w, 0, w - 2)
      g.fillStyle = '#ffc93c'
      g.fillRect(x - 1, 0, 3, ht)
      g.fillStyle = color
      g.fillRect(x, 0, 1, ht)
    }
  }
  function redraw() {
    let mx = 0.3
    for (const c of cards) if (c.data) mx = Math.max(mx, c.data.duration)
    maxDur = mx * 1.04
    for (const c of cards) drawWave(c)
  }

  // ---- play
  function stopCardPlay() {
    if (playingKey) {
      const was = playingKey
      playingKey = null
      const c = cards.find((x) => x.key === was)
      if (c) drawWave(c)
      paintCards()
    }
  }
  async function playCard(i) {
    const c = cards[i]
    if (!c) return false
    audio.unlock()
    if (playingKey === c.key && audio.playing) { audio.stop(); return true }
    if (!c.data && !c.error) {
      try {
        const r = c.kind === 'today' ? await O.today(st().slotId) : c.kind === 'mine' ? await O.mine(c.sound) : O.draft(c.recipe, st().slotId)
        if (r.ok) { c.data = r; fillCard(c); redraw() } else { c.error = r.error; fillCard(c) }
      } catch (e) { c.error = e; fillCard(c) }
    }
    if (!c.data) { if (c.error) say(`Can’t play it: ${c.error.message || c.error}`, { kind: 'error' }); return false }
    if (!c.data.samples.length) { say('Nothing to hear yet.'); return false }
    const m = slotById(st().slotId)
    const label = `${m ? m.name : ''} · ${c.kind === 'today' ? 'Today' : c.title}`
    lastPlayed = { type: 'card', key: c.key }
    audio.play(c.data.samples, {
      label,
      onTick: (t) => { if (playingKey === c.key && !reduced()) drawWave(c, t) },
      onEnd: () => { if (playingKey === c.key) stopCardPlay() },
    })
    playingKey = c.key
    paintCards()
    return true
  }
  const offAudio = audio.onState((s) => {
    if (!playingKey) return
    const c = cards.find((x) => x.key === playingKey)
    const mine = c && s.label && s.label.endsWith(c.kind === 'today' ? 'Today' : c.title)
    if (!s.playing || !mine) stopCardPlay()
  })

  /** Space in the slot view: the last thing played, again (a card, the busy moment or a play-through). */
  function replay() {
    if (lastPlayed && lastPlayed.type === 'busy') return playBusy(lastPlayed.off)
    if (lastPlayed && lastPlayed.type === 'seq' && playSequence) return playSequence(lastPlayed.id, lastPlayed.mode)
    const i = lastPlayed ? cards.findIndex((c) => c.key === lastPlayed.key) : -1
    return playCard(i >= 0 ? i : 0)
  }
  /** The shell tells the slot view what it played (a play-through), so Space plays it again. */
  function played(what) { if (what && what.type) lastPlayed = { ...what } }

  // ---- open in editor
  async function openCard(it) {
    const p = project()
    try {
      if (it.kind === 'mine') {
        const ok = await openSound(ctx, it.sound, { tab: tabFor(it.sound) })
        if (ok) store.set({ mainView: 'editor' })
        return
      }
      const names = [...(st().sounds || []).map((x) => x.name), st().sound ? st().sound.name : ''].filter(Boolean)
      if (it.kind === 'draft') {
        const doc = kit.sound.fromRecipe(it.recipe, { project: p.id })
        // never a second card with the draft's own name: "<label> (mine)", then "(copy)"
        const label = it.recipe.label || it.recipe.id
        const taken = (n) => names.some((x) => x.toLowerCase() === n.toLowerCase())
        doc.name = uniqueName(taken(`${label} (mine)`) ? `${label} (copy)` : `${label} (mine)`, names)
        if (await openSound(ctx, doc, { tab: 'notes' })) {
          store.set({ dirty: true, mainView: 'editor' })
          say(`A copy of “${it.title}” is open. Change it, then Save to keep it as yours.`, { kind: 'ok' })
        }
        return
      }
      // today's shipped file -> an audio layer in a new sound
      const m = O.byId[st().slotId]
      const busy = say('Opening today’s file…', { duration: 1800 })
      const res = await fetch(`/sounds/today/${encodeURIComponent(m.today)}`)
      if (!res.ok) throw new Error(`Today’s file ${m.today} isn’t in sounds/today.`)
      const file = new File([await res.blob()], m.today, { type: 'audio/mpeg' })
      const up = await api.uploadAudio(p.id, file)
      if (busy && busy.close) busy.close()   // done: no stale "Opening…" beside the next toast
      const layer = kit.sound.newLayer('audio', { audio: up })
      const doc = kit.sound.newSound({ name: uniqueName(`${m.name}, today’s file`, names), project: p.id, slot: m.id, tier: m.tier })
      doc.layers = [layer]
      if (await openSound(ctx, doc, { tab: 'effects' })) {
        store.set({ dirty: true, mainView: 'editor' })
        say('Today’s file is open as a new sound. Select a part to cut or fade it; Save keeps it as yours.', { kind: 'ok' })
      }
    } catch (e) {
      say(`Could not open it: ${e.message}`, { kind: 'error' })
    }
  }

  // ---- keys (the shell calls this while the slot view shows)
  function handleKey(e) {
    if (e.ctrlKey || e.metaKey || e.altKey) return false
    if (/^[1-5]$/.test(e.key)) {
      const c = cards[Number(e.key) - 1]
      if (!c) return false
      e.preventDefault()
      playCard(Number(e.key) - 1)
      if (!reduced()) { c.playBtn.classList.add('swc-hit'); setTimeout(() => c.playBtn.classList.remove('swc-hit'), 110) }
      return true
    }
    return false
  }

  /** Re-render every card's sound in place (the streak day changed): same cards, new pitch. */
  function refillCards() {
    if (!cards.length) { renderView(); return }
    refreshHead()
    const token = ++renderToken
    for (const c of cards) c.error = null
    fillCards(token)
  }

  // ---- store
  let viewTimer = 0
  function refreshHead() {
    const s = slotById(st().slotId)
    const old = viewRoot.querySelector('.sv-head')
    if (s && old) old.replaceWith(headEl(s))
  }
  const off = store.on('change', (keys) => {
    if (destroyed) return
    const has = (k) => keys.has(k)
    if (has('project')) { O.clearCaches(); renderRail() }
    else if (has('picks') || has('sounds')) paintMarks()
    if (has('slotId') || has('mainView')) paintSelected()
    const shown = st().mainView === 'slot'
    const streakHere = has('streak') && st().slotId === 'checkin'
    if (has('project') || has('slotId') || has('sounds')) {
      if (shown) renderView()
      else needsView = true
    } else if (streakHere) {
      // same slot, new streak day: refill the cards where they stand (no card-in fade)
      if (shown && !needsView) refillCards()
      else needsView = true
    } else if (has('picks')) {
      if (shown) { refreshHead(); paintCards() } else needsView = true
    } else if (has('mainView') && shown) {
      if (needsView) renderView()
      else { refreshHead(); paintCards() }
    }
    if ((has('sound') || has('dirty')) && shown && !has('project')) {
      const open = st().sound
      clearTimeout(viewTimer)
      if (open && open.slot === st().slotId && has('sound')) viewTimer = setTimeout(() => { if (st().mainView === 'slot') renderView() }, 350)
      else paintCards()
    }
    if (has('mainView') && !shown) stopCardPlay()
  })

  const ro = new ResizeObserver(() => redraw())
  ro.observe(viewRoot)
  // border-box: the end padding alignRailEnd sets must not wake this observer again
  const railRO = new ResizeObserver(() => alignRailEnd())
  railRO.observe(listEl, { box: 'border-box' })
  const mq = window.matchMedia('(prefers-color-scheme: dark)')
  const onScheme = () => redraw()
  mq.addEventListener('change', onScheme)

  renderRail()

  return {
    selectSlot,
    handleKey,
    playCard,
    replay,
    played,
    loadPicks,
    lastSlot,
    refresh() { renderRail(); renderView() },
    firstSlot: () => (slotsOf()[0] ? slotsOf()[0].id : null),
    hasSlot: (id) => Boolean(slotById(id)),
    get cards() { return cards },
    destroy() {
      destroyed = true
      off(); offAudio(); ro.disconnect(); railRO.disconnect(); mq.removeEventListener('change', onScheme)
      closePopovers()
      railRoot.remove(); viewRoot.remove()
    },
  }
}

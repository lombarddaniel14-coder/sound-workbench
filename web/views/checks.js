// The check badges (CONTRACT.md "checks", CONTRACT-2.md "UI"). Owner: agent integrator.
//
// One place that turns a rendered sound into the row of pills the sound header and the
// slot cards show. An Outposts sound in a moment gets all seven rules (kit/checks.js
// check); anything else gets the three that need no moment (measured from the samples):
// No crackle, Phone speaker, Ends cleanly, with a sentence saying why the rest are hidden.
// A silent mix gets no pills at all, only a neutral "Add something to hear" chip.
// A failing pill's tooltip starts with plain words; the two that have a one-step cure
// (Ends cleanly, No crackle) can carry a Fix key (fixFor + pillsHtml({ fixes })).

export const CHECK_ORDER = ['length', 'level', 'band', 'key', 'shape', 'tail', 'peak']
export const CHECK_LABEL = {
  length: 'Length', level: 'Loudness', band: 'Phone speaker', key: 'In key',
  shape: 'Direction', tail: 'Ends cleanly', peak: 'No crackle',
}
/** What a failing check means, in plain words (the first line of its tooltip). */
export const CHECK_PLAIN = {
  length: 'Too long for this moment',
  level: 'Louder or softer than the sounds beside it',
  band: 'A phone speaker loses most of it',
  key: 'Some notes are out of key',
  shape: 'It goes the wrong way for this moment',
  tail: 'Ends with a click',
  peak: 'Too loud: it will crackle',
}
/** The loudness tiers in the app's words (one list for the header, the rail and the slot view). */
export const TIER_UI = { big: 'Big moment', small: 'Smaller moment', notice: 'Notice', tap: 'Tap or click', none: 'No leveling' }

const SR = 44100
const TAIL_DB = -50
const SILENT_DB = -90
/** Fade lengths the "Ends cleanly" fix tries, shortest first. */
const FIX_FADES = [0.01, 0.02, 0.03, 0.05, 0.08, 0.12, 0.2, 0.3]

const PILL_ICON = {
  ok: '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M3.2 8.4l3 3 6.6-7" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"/></svg>',
  bad: '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M4 4l8 8M12 4l-8 8" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round"/></svg>',
  na: '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M4 8h8" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round"/></svg>',
}

export const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c])
const round = (x, d = 1) => (Number.isFinite(x) ? Math.round(x * 10 ** d) / 10 ** d : x)
export const fmtLen = (s) => (!Number.isFinite(s) ? '?' : s < 1 ? `${Math.round(s * 1000)} ms` : `${s.toFixed(2).replace(/0$/, '')} s`)
export const fmtSec = (s) => (!Number.isFinite(s) ? '?' : s < 1 ? `${Math.round(s * 1000)} ms` : `${s.toFixed(1)} s`)

/** The Outposts moment a slot id names, when the open project is Outposts. */
export function momentOf(kit, project, slot) {
  if (!slot || !kit.moments || !Array.isArray(kit.moments.MOMENTS)) return null
  if (project && project.kind && project.kind !== 'outposts') return null
  return kit.moments.MOMENTS.find((m) => m.id === slot) || null
}

/** kit/checks.js check() output -> entries in the app's words. */
export function fromCheck(list) {
  const byId = {}
  for (const c of list || []) {
    if (!c || typeof c.id !== 'string') continue
    byId[c.id] = { id: c.id, label: CHECK_LABEL[c.id] || c.label || c.id, state: c.pass ? 'ok' : 'bad', why: c.why || '', value: c.value }
  }
  return CHECK_ORDER.filter((id) => byId[id]).map((id) => byId[id]).concat(Object.values(byId).filter((c) => !CHECK_ORDER.includes(c.id)))
}

/** The three rules that need no moment, measured straight from the samples. */
export function measured(kit, samples, sampleRate = SR) {
  const me = kit.checks.measure(samples, sampleRate)
  const ceiling = kit.language ? kit.language.PEAK_CEILING_DB : -1
  const band = kit.language ? kit.language.BAND : { minShare: 0.7, low: 300, high: 6000 }
  return [
    {
      id: 'band', label: CHECK_LABEL.band, state: me.bandShare >= band.minShare ? 'ok' : 'bad',
      why: `${Math.round(me.bandShare * 100)}% of it is in the range a phone speaker plays (${band.low}–${band.high} Hz); it needs ${Math.round(band.minShare * 100)}%.`,
    },
    {
      id: 'tail', label: CHECK_LABEL.tail, state: me.tailDb <= TAIL_DB ? 'ok' : 'bad',
      why: `Its last moment is at ${Number.isFinite(me.tailDb) ? round(me.tailDb) : '−∞'} dB; it should fade to ${TAIL_DB} dB or lower, or it ends with a click.`,
    },
    {
      id: 'peak', label: CHECK_LABEL.peak, state: me.peakDb <= ceiling ? 'ok' : 'bad',
      why: `Its loudest instant is ${Number.isFinite(me.peakDb) ? round(me.peakDb) : '−∞'} dB; above ${ceiling} dB a phone can crackle.`,
    },
  ]
}

/**
 * The badges for one sound document and its rendered mix.
 * -> { list: [{ id, label, state: 'ok'|'bad'|'na', why }], note } (note: why some are missing).
 */
export function checksForSound(kit, project, sound, mix) {
  if (!sound) return { list: [], note: '' }
  // Nothing to hear (a new Empty sound, everything muted): no pass or fail, just say so.
  if (isSilent(mix)) return { list: [], note: '', silent: true }
  const moment = momentOf(kit, project, sound.slot)
  if (moment) {
    try {
      const recipe = kit.sound.checkRecipe(sound)
      let list = fromCheck(kit.checks.check(recipe, mix, SR))
      // No notes to read (a recording, a generator, or a step that moves pitch or time): key and
      // direction have nothing to judge, so they show as not checked instead of a hollow pass.
      if (!recipe.notes.length) {
        const why = {
          key: 'It has no notes to read (a recording, a generator, or a step that changes pitch or time), so its key can’t be checked.',
          shape: 'It has no notes to read, so whether it rises or falls can’t be checked.',
        }
        list = list.map((c) => (why[c.id] ? { ...c, state: 'na', why: why[c.id] } : c))
      }
      return { list, note: '' }
    } catch (e) {
      return { list: safeMeasured(kit, mix), note: `The full checks stopped: ${e.message}` }
    }
  }
  const outposts = !project || project.kind === 'outposts'
  const note = outposts
    ? 'Put it in a moment to also check its length, loudness, key and direction.'
    : 'Checked: plays on phone speakers, ends without a click, no crackle.'
  return { list: safeMeasured(kit, mix), note }
}

/** True when there is nothing to hear: no samples, or nothing above -90 dB. */
export function isSilent(mix) {
  if (!mix || !mix.length) return true
  const floor = 10 ** (SILENT_DB / 20)
  for (let i = 0; i < mix.length; i++) if (mix[i] > floor || mix[i] < -floor) return false
  return true
}

/** The neutral chip a silent sound shows instead of pills. */
export function silentHtml({ compact = false } = {}) {
  return `<span class="pill na quiet${compact ? ' sm' : ''}" role="listitem" tabindex="0" data-swc-tip="${esc('Nothing to hear yet\nAdd notes, a generator or a file as a layer, and the checks show up here.')}"><svg viewBox="0 0 16 16" aria-hidden="true"><path d="M2.5 6.2h2.3l3-2.6v8.8l-3-2.6H2.5z" fill="currentColor"/><path d="M10.6 8h3" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"/></svg><span>Add something to hear</span></span>`
}

function safeMeasured(kit, samples) {
  try { return measured(kit, samples) } catch { return [] }
}

/**
 * The one-step cure for a failing check of the open sound, measured on its rendered mix:
 *   tail -> { id, label, step } a master fade-out just long enough to end below -50 dB
 *   peak -> a master Normalize to -1 dB
 * null when the check has no such cure. `step` is an Op without an id.
 */
export function fixFor(kit, id, mix, sampleRate = SR) {
  if (id === 'peak') {
    return { id, label: 'Loudest point to −1 dB', undo: 'Fix crackle: loudest point to −1 dB', step: { type: 'normalize', on: true, params: { peak: -1 } } }
  }
  if (id !== 'tail' || !mix || !mix.length) return null
  // Try each fade on the last 0.4 s only: the same samples a fade on the whole mix would give there.
  const n = Math.min(mix.length, Math.round(0.4 * sampleRate))
  const end = mix.subarray(mix.length - n)
  const win = Math.max(1, Math.min(n, Math.round(0.01 * sampleRate)))
  const tailDb = (x) => {
    let e = 0
    for (let i = x.length - win; i < x.length; i++) e += x[i] * x[i]
    return 10 * Math.log10(e / win + 1e-20)
  }
  let len = FIX_FADES[FIX_FADES.length - 1]
  for (const L of FIX_FADES) {
    const params = { length: L, shape: 'fast' }
    let out
    try { out = kit.fx.applyOp(end, sampleRate, { id: 'o_fix', type: 'fadeOut', on: true, params }) } catch { return null }
    // a little under the limit, so leveling after the master chain cannot tip it back over
    if (tailDb(out) <= TAIL_DB - 2) { len = L; break }
  }
  const ms = Math.round(len * 1000)
  return { id, label: `Fade out the last ${ms} ms`, undo: `Fix the ending: fade out ${ms} ms`, step: { type: 'fadeOut', on: true, params: { length: len, shape: 'fast' } } }
}

/** Today's shipped file (no notes to read): every measurable rule, key and direction marked n/a. */
export function checksForFile(kit, moment, samples, sampleRate = SR) {
  let list
  try {
    list = fromCheck(kit.checks.check({ id: `${moment.id}-today`, moment: moment.id, label: 'Today', notes: [] }, samples, sampleRate))
  } catch {
    list = safeMeasured(kit, samples)
  }
  const na = {
    key: 'A recorded file has no notes to read, so its key can’t be checked.',
    shape: 'A recorded file has no notes to read, so its direction can’t be checked.',
  }
  return list.map((c) => (na[c.id] ? { ...c, state: 'na', why: na[c.id] } : c))
}

/**
 * Pills as HTML. Each carries a tooltip (controls.js reads data-swc-tip: bold first line); a
 * failing one leads with plain words before any number. fixes: { [check id]: fixFor(...) } adds
 * a Fix key inside each failing pill that has a cure (the shell handles its click: data-fix).
 */
export function pillsHtml(list, { compact = false, fixes = null } = {}) {
  return (list || []).map((c) => {
    const word = c.state === 'na' ? 'not checked' : c.state === 'ok' ? 'passes' : 'fails'
    const fix = c.state === 'bad' && fixes ? fixes[c.id] : null
    const first = c.state === 'bad' ? (CHECK_PLAIN[c.id] || `${c.label}: fails`) : `${c.label}: ${word}`
    const tip = `${first}\n${c.why || ''}${fix ? `\nFix: ${fix.label.charAt(0).toLowerCase()}${fix.label.slice(1)}. Ctrl+Z takes it back.` : ''}`.trim()
    const say = c.state === 'bad' ? `${c.label} fails: ${CHECK_PLAIN[c.id] || ''}. ${c.why || ''}` : `${c.label}: ${word}. ${c.why || ''}`
    const fixKey = fix ? `<button type="button" class="pill-fix" data-fix="${esc(c.id)}" aria-label="${esc(`Fix ${c.label}: ${fix.label}`)}">Fix</button>` : ''
    return `<span class="pill ${c.state}${compact ? ' sm' : ''}${fix ? ' has-fix' : ''}" role="listitem" tabindex="0" data-check="${esc(c.id)}" data-swc-tip="${esc(tip)}" aria-label="${esc(say)}">${PILL_ICON[c.state] || ''}<span>${esc(c.label)}</span>${fixKey}</span>`
  }).join('')
}

/** How many entries fail. */
export const failCount = (list) => (list || []).filter((c) => c.state === 'bad').length

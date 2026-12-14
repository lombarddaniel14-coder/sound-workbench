// The server's routes as functions (CONTRACT-2.md, "Server v2" and v1 picks/custom).
// Owned by the main session. Every function throws an Error with the server's
// own message when a request fails, so the UI can show it as is.

async function errorOf(res) {
  let text = ''
  try { text = await res.text() } catch { /* nothing to read */ }
  try { const j = JSON.parse(text); if (j && j.error) return j.error } catch { /* not JSON */ }
  return text.trim() || `The server answered ${res.status}.`
}

async function call(method, url, body) {
  const init = { method, headers: {} }
  if (body !== undefined) {
    init.headers['Content-Type'] = 'application/json'
    init.body = JSON.stringify(body)
  }
  let res
  try { res = await fetch(url, init) } catch {
    throw new Error('The workbench server is not answering. Close the app and open it again.')
  }
  if (!res.ok) throw new Error(await errorOf(res))
  if (res.status === 204) return null
  const type = res.headers.get('Content-Type') || ''
  return type.includes('json') ? res.json() : res.text()
}

const enc = encodeURIComponent

// Projects
export const listProjects = () => call('GET', '/api/projects')
export const createProject = (name, slots) => call('POST', '/api/projects', slots ? { name, slots } : { name })
export const getProject = (pid) => call('GET', `/api/projects/${enc(pid)}`)
export const saveProject = (project) => call('PUT', `/api/projects/${enc(project.id)}`, project)

// Sounds
export const listSounds = (pid) => call('GET', `/api/projects/${enc(pid)}/sounds`)
export const saveSound = (sound) => call('PUT', `/api/projects/${enc(sound.project)}/sounds/${enc(sound.id)}`, sound)
export const trashSound = (pid, sid) => call('DELETE', `/api/projects/${enc(pid)}/sounds/${enc(sid)}`)

// Audio files
/** Upload a File or Blob (its `name` is kept). Returns { file, name, duration }. */
export async function uploadAudio(pid, file, name = file.name || 'sound.wav') {
  let res
  try {
    res = await fetch(`/api/projects/${enc(pid)}/audio?name=${enc(name)}`, {
      method: 'POST', headers: { 'Content-Type': 'application/octet-stream' }, body: file,
    })
  } catch {
    throw new Error('The workbench server is not answering. Close the app and open it again.')
  }
  if (!res.ok) throw new Error(await errorOf(res))
  return res.json()
}

/** The URL of a project audio file ('audio/<hash>.wav'). */
export const audioUrl = (pid, file) => `/data/projects/${enc(pid)}/${file.split('/').map(enc).join('/')}`

/** Fetch and decode a project audio file to mono Float32Array at 44.1 kHz. `wav` is kit/wav.js. */
export async function loadAudio(pid, file, wav) {
  let res
  try { res = await fetch(audioUrl(pid, file)) } catch {
    throw new Error('The workbench server is not answering. Close the app and open it again.')
  }
  if (!res.ok) throw new Error(`Could not load ${file}: ${await errorOf(res)}`)
  const { samples, sampleRate } = wav.decodeWav(new Uint8Array(await res.arrayBuffer()))
  return sampleRate === 44100 ? samples : wav.resample(samples, sampleRate, 44100)
}

/** Send rendered WAV bytes to be written as wav, mp3 or ogg. Returns { path }. */
export async function exportSound(pid, name, wavBytes, format = 'wav') {
  let res
  try {
    res = await fetch(`/api/projects/${enc(pid)}/export?name=${enc(name)}&format=${enc(format)}`, {
      method: 'POST', headers: { 'Content-Type': 'audio/wav' }, body: wavBytes,
    })
  } catch {
    throw new Error('The workbench server is not answering. Close the app and open it again.')
  }
  if (!res.ok) throw new Error(await errorOf(res))
  return res.json()
}

export const reveal = (path) => call('POST', '/api/reveal', { path })

// v1: Outposts picks and custom recipes
export const getPicks = () => call('GET', '/api/picks')
export const putPicks = (picks) => call('PUT', '/api/picks', picks)
export const getCustom = () => call('GET', '/api/custom')
export const putCustom = (recipes) => call('PUT', '/api/custom', recipes)

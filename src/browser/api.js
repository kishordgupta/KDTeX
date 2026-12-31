// The browser-only stand-in for web/api.js: projects live in this browser and LaTeX runs in a worker.
import { transact, inProject } from './db.js'
import { packed, startWorker, decode } from './files.js'
import { zip } from './zip.js'
import './offline.js'
import { h, toast } from '../web/ui.js'
import { projectName, fileName, mainOf, byName, PROJECT_RULE, FILE_RULE, NO_MAIN } from '../lib/names.js'

const TYPES = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', svg: 'image/svg+xml', webp: 'image/webp', pdf: 'application/pdf' }
const ALL = ['projects', 'info', 'files']
const text = (b) => new TextDecoder().decode(b)
const must = (ok, message) => { if (!ok) throw new Error(message) }

// ---------------------------------------------------------------- the compiler

const STUCK = 180000
const pdfs = new Map()
const waiting = new Map()
let worker = null
let jobs = 0
let timer
function stop(message) {
  worker?.terminate()
  worker = null
  for (const { reject } of waiting.values()) reject(new Error(message))
  waiting.clear()
}
/** Give up on a run that says nothing for three minutes, such as a loop in a macro. */
function watch() {
  clearTimeout(timer)
  if (waiting.size) timer = setTimeout(() => stop('LaTeX was stopped after 3 minutes. A command in the document may be repeating forever.'), STUCK)
}

/** Packages from earlier downloads. Pieces of the package set only fit the list they were made for. */
const savedPackages = () => transact('packages', 'readwrite', async ({ packages }, done) => {
  if ((await done(packages.get('set'))) !== packed.set) { packages.clear(); packages.put(packed.set, 'set') }
  return (await done(packages.getAll())).filter((p) => typeof p === 'object')
}).catch(() => [])

function begin() {
  const mine = worker = startWorker('busytex.js', 'worker.js')
  api.progress('Starting LaTeX…')
  const { 'index.gz': index, 'core.gz': core, 'busytex.wasm.gz': wasm } = packed
  savedPackages().then((saved) => mine.postMessage({ begin: { files: { 'index.gz': index, 'core.gz': core, 'busytex.wasm.gz': wasm }, from: window.KDTEX_PACKAGES, saved } }))
  mine.onerror = () => { if (mine === worker) stop('LaTeX could not start. Reload the page to try again.') }
  mine.onmessage = ({ data: { downloading, keep, id, error, broken, value } }) => {
    if (mine !== worker) return
    if (downloading) api.progress(`Downloading ${downloading}…`)
    else if (keep) transact('packages', 'readwrite', ({ packages }) => { packages.put(keep[1], keep[0]) }).catch(() => {})
    else {
      const w = waiting.get(id)
      waiting.delete(id)
      if (error) w?.reject(new Error(error)); else w?.resolve(value)
      if (broken) stop(error)
    }
    watch()
  }
}
function ask(job, input) {
  if (!worker) begin()
  return new Promise((resolve, reject) => { waiting.set(++jobs, { resolve, reject }); worker.postMessage({ id: jobs, job, input }); watch() })
}

/** Everything the compiler needs from a project, or null when there is nothing to compile. */
async function contents(name) {
  const { keys, files, settings } = await transact(ALL, 'readonly', async (s, done) => {
    const [k, f, p] = await Promise.all([done(s.files.getAllKeys(inProject(name))), done(s.files.getAll(inProject(name))), done(s.projects.get(name))])
    return { keys: k, files: f, settings: p }
  })
  must(settings, `There is no project called “${name}”.`)
  const list = keys.map(([, path], i) => [path, files[i]])
  const main = await mainOf(keys.map((k) => k[1]).sort(), (p) => text(list.find(([n]) => n === p)[1]), settings.main)
  return { project: name, main, files: list }
}

// ---------------------------------------------------------------- projects

/** Put files in a new project. */
async function fill(name, files) {
  must(projectName(name), PROJECT_RULE)
  await transact(ALL, 'readwrite', async (s, done) => {
    must(!(await done(s.projects.get(name))), 'A project with that name already exists.')
    s.projects.put({}, name)
    for (const [path, data, mtime] of files) { s.files.put(data, [name, path]); s.info.put({ size: data.length, mtime: mtime ?? Date.now() }, [name, path]) }
  })
  // Ask the browser not to clear this when it runs low on space.
  navigator.storage?.persist?.().catch(() => {})
}

function template(name) {
  must(Object.hasOwn(packed.templates, name), 'Unknown template.')
  return Object.entries(packed.templates[name]).map(([path, b]) => [path, decode(b)])
}

/** Move or delete a file, or everything in a folder. `to` is null to delete. */
const each = (name, from, to) => transact(['info', 'files'], 'readwrite', async (s, done) => {
  const keys = (await done(s.info.getAllKeys(inProject(name)))).map((k) => k[1])
  const mine = keys.filter((k) => k === from || k.startsWith(`${from}/`))
  must(mine.length, `${from} is missing.`)
  if (to !== null) must(!keys.some((k) => !mine.includes(k) && (k === to || k.startsWith(`${to}/`))), `${to} already exists.`)
  for (const k of mine) {
    if (to !== null) for (const store of [s.info, s.files]) store.put(await done(store.get([name, k])), [name, to + k.slice(from.length)])
    if (to !== from) { s.info.delete([name, k]); s.files.delete([name, k]) }
  }
})

let shown = null
let first = true
export const api = {
  deleted: 'It is deleted from this browser, and can’t be brought back.',
  progress: () => {},

  async projects() {
    const list = async () => {
      const [names, keys, info] = await transact(['projects', 'info'], 'readonly', (s, done) => Promise.all([done(s.projects.getAllKeys()), done(s.info.getAllKeys()), done(s.info.getAll())]))
      const changed = new Map(names.map((n) => [n, 0]))
      keys.forEach(([n], i) => changed.set(n, Math.max(changed.get(n) ?? 0, info[i].mtime)))
      return [...changed].map(([name, time]) => ({ name, changed: time })).sort((a, b) => b.changed - a.changed)
    }
    const now = await list()
    if (now.length || !first) { first = false; return now }
    first = false
    await fill('Sample paper', template('sample'))
    return list()
  },
  async create(name, from = 'blank') { await fill(name.trim(), template(from)); return { name: name.trim() } },
  async open(name) {
    const [keys, info] = await transact('info', 'readonly', (s, done) => Promise.all([done(s.info.getAllKeys(inProject(name))), done(s.info.getAll(inProject(name)))]))
    const { main } = await contents(name)
    const folders = new Set(keys.flatMap(([, p]) => p.split('/').slice(0, -1).map((_, i, a) => a.slice(0, i + 1).join('/'))))
    return { name, main, files: [...[...folders].map((path) => ({ path, dir: true })), ...keys.map(([, path], i) => ({ path, ...info[i] }))].sort(byName) }
  },
  async change(name, { main, name: to }) {
    if (main) await transact('projects', 'readwrite', async (s, done) => { s.projects.put({ ...(await done(s.projects.get(name))), main }, name) })
    if (!to || to.trim() === name) return
    const next = to.trim()
    must(projectName(next), PROJECT_RULE)
    await transact(ALL, 'readwrite', async (s, done) => {
      must(!(await done(s.projects.get(next))), 'A project with that name already exists.')
      s.projects.put(await done(s.projects.get(name)), next)
      s.projects.delete(name)
      for (const store of [s.info, s.files]) for (const key of await done(store.getAllKeys(inProject(name)))) { store.put(await done(store.get(key)), [next, key[1]]); store.delete(key) }
    })
  },
  async removeProject(name) {
    await transact(ALL, 'readwrite', (s) => { s.projects.delete(name); s.info.delete(inProject(name)); s.files.delete(inProject(name)) })
    pdfs.delete(name)
    ask('forget', name).catch(() => {})
  },

  async read(name, path) {
    const data = await transact('files', 'readonly', (s, done) => done(s.files.get([name, path])))
    must(data, `${path} is missing.`)
    return text(data)
  },
  async write(name, path, data, fresh) {
    must(fileName(path), FILE_RULE)
    const bytes = typeof data === 'string' ? new TextEncoder().encode(data) : new Uint8Array(await data.arrayBuffer())
    const mtime = Date.now()
    await transact(ALL, 'readwrite', async (s, done) => {
      must(await done(s.projects.get(name)), `There is no project called “${name}”.`)
      const keys = (await done(s.info.getAllKeys(inProject(name)))).map((k) => k[1])
      if (fresh) must(!keys.includes(path), `${path} already exists.`)
      must(!keys.some((k) => k.startsWith(`${path}/`) || path.startsWith(`${k}/`)), `A file and a folder can’t both be called ${path}.`)
      s.files.put(bytes, [name, path])
      s.info.put({ size: bytes.length, mtime }, [name, path])
    })
    return { mtime }
  },
  async rename(name, path, to) { must(fileName(to), FILE_RULE); must(!to.startsWith(`${path}/`), FILE_RULE); await each(name, path, to) },
  remove: (name, path) => each(name, path, null),

  async compile(name) {
    const what = await contents(name)
    if (!what.main) return NO_MAIN
    const { result, pdf } = await ask('compile', what)
    if (pdf) pdfs.set(name, pdf)
    return result
  },
  // The viewer takes the data over, so give it a copy.
  pdf: async (name) => { must(pdfs.has(name), 'Compile first.'); return pdfs.get(name).slice().buffer },
  async export(name) {
    const what = await contents(name)
    const pdf = what.main && (await ask('export', what))
    must(pdf, 'The document did not produce a PDF. Check the errors and try again.')
    return new Blob([pdf], { type: 'application/pdf' })
  },
  async url(name, path) {
    const data = await transact('files', 'readonly', (s, done) => done(s.files.get([name, path])))
    if (shown) URL.revokeObjectURL(shown)
    return (shown = URL.createObjectURL(new Blob([data], { type: TYPES[path.split('.').pop().toLowerCase()] ?? 'application/octet-stream' })))
  },

  extras: ({ project, open, save, fail }) => [
    { label: 'Import a folder…', run: () => {
      const pick = h('input', { type: 'file', webkitdirectory: true, multiple: true })
      pick.onchange = () => importFolder([...pick.files]).then((name) => name && open(name)).catch(fail)
      pick.click()
    } },
    { label: 'Download this project (.zip)', run: async () => {
      try {
        await save()
        const { files } = await contents(project.name)
        const { files: info } = await api.open(project.name)
        const a = h('a', { href: URL.createObjectURL(zip(files.map(([p, d]) => [`${project.name}/${p}`, d, info.find((f) => f.path === p).mtime]))), download: `${project.name}.zip` })
        a.click()
        setTimeout(() => URL.revokeObjectURL(a.href), 10000)
      } catch (e) { fail(e) }
    } },
  ],
}

/** Copy a folder from the computer into a new project named after it. */
async function importFolder(list) {
  const files = list.map((f) => [f.webkitRelativePath.split('/').slice(1).join('/'), f]).filter(([p]) => fileName(p))
  if (!files.length) return toast('That folder has no files in it.')
  const wanted = list[0].webkitRelativePath.split('/')[0].replace(/[^\p{L}\p{N} _.()&+-]+/gu, ' ').replace(/ +/g, ' ').replace(/^[^\p{L}\p{N}]+|[. ]+$/gu, '').slice(0, 70) || 'Imported'
  const taken = new Set((await api.projects()).map((p) => p.name))
  let name = wanted
  for (let n = 2; taken.has(name); n++) name = `${wanted} ${n}`
  await fill(name, await Promise.all(files.map(async ([p, f]) => [p, new Uint8Array(await f.arrayBuffer()), f.lastModified])))
  return name
}

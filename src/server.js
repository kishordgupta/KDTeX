import http from 'node:http'
import fs from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import * as esbuild from 'esbuild'
import { compile, exportPdf, listFiles } from './lib/build.js'
import { projectName, fileName, mainOf, PROJECT_RULE, FILE_RULE, NO_MAIN } from './lib/names.js'

const ROOT = path.dirname(fileURLToPath(import.meta.url))
const PORT = Number(process.env.PORT) || 4321
const PROJECTS = path.resolve(process.env.PROJECTS || path.join(ROOT, 'projects'))
const WORK = path.join(ROOT, '.build')
const TEMPLATES = path.join(ROOT, 'templates')
const PDFJS = path.join(ROOT, 'node_modules/pdfjs-dist')

const TYPES = {
  html: 'text/html; charset=utf-8', js: 'text/javascript; charset=utf-8', mjs: 'text/javascript; charset=utf-8', css: 'text/css; charset=utf-8',
  svg: 'image/svg+xml', png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', pdf: 'application/pdf', wasm: 'application/wasm',
}
const typeOf = (f) => TYPES[path.extname(f).slice(1).toLowerCase()] ?? 'application/octet-stream'

class HttpError extends Error { constructor(status, message) { super(message); this.status = status } }

// ---------------------------------------------------------------- projects on disk

function projectDir(name) {
  if (!projectName(name)) throw new HttpError(400, PROJECT_RULE)
  return path.join(PROJECTS, name)
}

function filePath(dir, rel) {
  const full = fileName(rel) && path.resolve(dir, rel)
  if (!full || !full.startsWith(dir + path.sep)) throw new HttpError(400, FILE_RULE)
  return full
}

const exists = (f) => fs.access(f).then(() => true, () => false)

async function existingProject(name) {
  const dir = projectDir(name)
  if (!(await exists(dir))) throw new HttpError(404, `There is no project called “${name}”.`)
  return dir
}

const settingsFile = (dir) => path.join(dir, '.galley.json')
const readSettings = async (dir) => { try { return JSON.parse(await fs.readFile(settingsFile(dir), 'utf8')) } catch { return {} } }

async function mainFile(dir) {
  const files = (await listFiles(dir)).filter((f) => !f.dir).map((f) => f.path)
  return mainOf(files, (f) => fs.readFile(path.join(dir, f), 'utf8'), (await readSettings(dir)).main)
}

/** Deleting moves things here instead, so nothing is lost by a slip. */
async function trash(full) {
  const bin = path.join(PROJECTS, '.trash')
  await fs.mkdir(bin, { recursive: true })
  await fs.rename(full, path.join(bin, `${new Date().toISOString().replace(/[:.]/g, '-')} ${path.basename(full)}`))
}

// ---------------------------------------------------------------- requests

async function body(req, limit = 200 * 1024 * 1024) {
  const chunks = []
  let size = 0
  for await (const c of req) {
    size += c.length
    if (size > limit) throw new HttpError(413, 'That file is too large (200 MB is the limit).')
    chunks.push(c)
  }
  return Buffer.concat(chunks)
}
const json = async (req) => { try { return JSON.parse((await body(req)).toString('utf8')) } catch { throw new HttpError(400, 'Bad request.') } }

const pdfs = new Map()
const queues = new Map()
/** One build at a time per project; they share a working folder. */
function queued(name, job) {
  const next = (queues.get(name) ?? Promise.resolve()).then(job, job)
  queues.set(name, next.catch(() => {}))
  return next
}

async function api(req, res, url) {
  const parts = url.pathname.split('/').slice(2).map(decodeURIComponent)
  const send = (data, status = 200) => { res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' }); res.end(JSON.stringify(data)) }
  const bytes = (data, type, headers = {}) => { res.writeHead(200, { 'content-type': type, 'cache-control': 'no-store', ...headers }); res.end(data) }
  const [what, name, action] = parts
  const { method } = req
  if (what !== 'projects') throw new HttpError(404, 'Not found.')

  if (!name) {
    if (method === 'GET') {
      const all = []
      for (const e of await fs.readdir(PROJECTS, { withFileTypes: true })) {
        if (!e.isDirectory() || e.name.startsWith('.')) continue
        const files = await listFiles(path.join(PROJECTS, e.name))
        all.push({ name: e.name, changed: Math.max(0, ...files.map((f) => f.mtime ?? 0)) })
      }
      return send(all.sort((a, b) => b.changed - a.changed))
    }
    if (method === 'POST') {
      const { name: wanted, template = 'blank' } = await json(req)
      const dir = projectDir(String(wanted ?? '').trim())
      if (await exists(dir)) throw new HttpError(409, 'A project with that name already exists.')
      const from = path.join(TEMPLATES, path.basename(template))
      if (!(await exists(from))) throw new HttpError(400, 'Unknown template.')
      await fs.cp(from, dir, { recursive: true })
      return send({ name: path.basename(dir) }, 201)
    }
  }

  const dir = await existingProject(name)
  if (!action) {
    if (method === 'GET') return send({ name, main: await mainFile(dir), files: await listFiles(dir) })
    if (method === 'DELETE') { await trash(dir); return send({}) }
    if (method === 'PATCH') {
      const change = await json(req)
      if (change.main) { filePath(dir, change.main); await fs.writeFile(settingsFile(dir), JSON.stringify({ ...(await readSettings(dir)), main: change.main }, null, 2)) }
      if (change.name && change.name !== name) {
        const to = projectDir(change.name.trim())
        if (await exists(to)) throw new HttpError(409, 'A project with that name already exists.')
        await fs.rename(dir, to)
      }
      return send({})
    }
  }
  if (action === 'file') {
    const rel = url.searchParams.get('path')
    const full = filePath(dir, rel)
    if (method === 'GET') return bytes(await fs.readFile(full).catch(() => { throw new HttpError(404, `${rel} is missing.`) }), typeOf(full))
    if (method === 'PUT') {
      const data = await body(req)
      if (url.searchParams.has('new') && (await exists(full))) throw new HttpError(409, `${rel} already exists.`)
      await fs.mkdir(path.dirname(full), { recursive: true })
      await fs.writeFile(full, data)
      return send({ mtime: (await fs.stat(full)).mtimeMs })
    }
    if (method === 'PATCH') {
      const { to } = await json(req)
      const target = filePath(dir, to)
      if (await exists(target)) throw new HttpError(409, `${to} already exists.`)
      await fs.mkdir(path.dirname(target), { recursive: true })
      await fs.rename(full, target)
      return send({})
    }
    if (method === 'DELETE') { await trash(full); return send({}) }
  }
  if (action === 'compile' && method === 'POST') {
    return queued(name, async () => {
      const main = await mainFile(dir)
      if (!main) return send(NO_MAIN)
      const { result, pdf } = await compile(dir, path.join(WORK, name), main)
      if (pdf) pdfs.set(name, pdf)
      return send(result)
    })
  }
  if (action === 'pdf' && method === 'GET') {
    if (!pdfs.has(name)) throw new HttpError(404, 'Compile first.')
    return bytes(pdfs.get(name), 'application/pdf')
  }
  if (action === 'export' && method === 'GET') {
    return queued(name, async () => {
      const main = await mainFile(dir)
      const { pdf } = main ? await exportPdf(dir, path.join(WORK, name), main) : {}
      if (!pdf) throw new HttpError(422, 'The document did not produce a PDF. Check the errors and try again.')
      return bytes(pdf, 'application/pdf', { 'content-disposition': `attachment; filename*=UTF-8''${encodeURIComponent(name)}.pdf` })
    })
  }
  throw new HttpError(404, 'Not found.')
}

// ---------------------------------------------------------------- the page itself

const bundle = await esbuild.context({
  entryPoints: { app: path.join(ROOT, 'web/main.js'), style: path.join(ROOT, 'web/style.css') },
  bundle: true, format: 'esm', target: 'es2022', write: false, outdir: '/', logLevel: 'silent', minify: true, sourcemap: 'inline',
})

async function page(req, res, url) {
  const give = (data, type) => { res.writeHead(200, { 'content-type': type, 'cache-control': 'no-cache' }); res.end(data) }
  if (url.pathname === '/') return give(await fs.readFile(path.join(ROOT, 'web/index.html')), TYPES.html)
  if (url.pathname === '/app.js' || url.pathname === '/style.css') {
    const built = await bundle.rebuild()
    return give(built.outputFiles.find((f) => f.path.endsWith(url.pathname.slice(1))).contents, typeOf(url.pathname))
  }
  const m = /^\/pdfjs\/((?:build|cmaps|standard_fonts|wasm|iccs)\/[\w.-]+)$/.exec(url.pathname)
  if (m) return give(await fs.readFile(path.join(PDFJS, m[1])).catch(() => { throw new HttpError(404, 'Not found.') }), typeOf(m[1]))
  throw new HttpError(404, 'Not found.')
}

const HOSTS = new Set([`localhost:${PORT}`, `127.0.0.1:${PORT}`])

const server = http.createServer(async (req, res) => {
  try {
    // Only this machine's own browser tab may talk to the server, not other websites.
    if (!HOSTS.has(req.headers.host)) throw new HttpError(403, 'Forbidden.')
    if (req.method !== 'GET' && req.headers['x-galley'] !== '1') throw new HttpError(403, 'Forbidden.')
    const url = new URL(req.url, `http://${req.headers.host}`)
    await (url.pathname.startsWith('/api/') ? api(req, res, url) : page(req, res, url))
  } catch (e) {
    if (!e.status) console.error(e)
    if (!res.headersSent) res.writeHead(e.status ?? 500, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ error: e.status ? e.message : `Something went wrong: ${e.message}` }))
  }
})

await fs.mkdir(PROJECTS, { recursive: true })
if (!(await fs.readdir(PROJECTS)).some((n) => !n.startsWith('.'))) await fs.cp(path.join(TEMPLATES, 'sample'), path.join(PROJECTS, 'Sample paper'), { recursive: true })
server.on('error', (e) => {
  console.error(e.code === 'EADDRINUSE' ? `Port ${PORT} is busy. Is KDTeX already running? Otherwise try: PORT=4400 npm start` : e)
  process.exit(1)
})
server.listen(PORT, '127.0.0.1', () => console.log(`KDTeX is running at http://localhost:${PORT}\nProjects are in ${PROJECTS}`))

// Runs Tectonic on an instrumented copy of a project.
import { spawn } from 'node:child_process'
import fs from 'node:fs/promises'
import path from 'node:path'
import zlib from 'node:zlib'
import { prepare, parseMessages, compileWith, isSource } from './page.js'

export async function listFiles(dir, prefix = '') {
  const out = []
  for (const e of await fs.readdir(path.join(dir, prefix), { withFileTypes: true })) {
    if (e.name.startsWith('.')) continue
    const rel = prefix ? `${prefix}/${e.name}` : e.name
    if (e.isDirectory()) out.push({ path: rel, dir: true }, ...(await listFiles(dir, rel)))
    else if (e.isFile()) {
      const st = await fs.stat(path.join(dir, rel))
      out.push({ path: rel, size: st.size, mtime: st.mtimeMs })
    }
  }
  return out.sort((a, b) => a.path.localeCompare(b.path, undefined, { numeric: true }))
}

/** Mirror a project into a build folder. Its sources are passed in, already changed as needed. */
async function mirror(from, files, to, written) {
  await fs.mkdir(to, { recursive: true })
  const wanted = new Set([...files.map((f) => f.path), ...written.keys()])
  for (const f of (await listFiles(to)).reverse()) {
    if (!wanted.has(f.path)) await fs.rm(path.join(to, f.path), { recursive: true, force: true })
  }
  for (const f of files) {
    const dest = path.join(to, f.path)
    if (f.dir) await fs.mkdir(dest, { recursive: true })
    else if (!written.has(f.path)) {
      const old = await fs.stat(dest).catch(() => null)
      if (!old || old.size !== f.size || Math.abs(old.mtimeMs - f.mtime) > 1) {
        await fs.copyFile(path.join(from, f.path), dest)
        await fs.utimes(dest, new Date(), new Date(f.mtime))
      }
    }
  }
  for (const [file, text] of written) await fs.writeFile(path.join(to, file), text)
}

function tectonic(cwd, main, out, extra = []) {
  return new Promise((resolve) => {
    const args = ['-X', 'compile', main, '--keep-logs', '--keep-intermediates', '--untrusted', '--outdir', out, '-Z', 'continue-on-errors', ...extra]
    const child = spawn(process.env.TECTONIC || 'tectonic', args, { cwd })
    let output = ''
    const timer = setTimeout(() => { output += '\nerror: gave up after 3 minutes'; child.kill('SIGKILL') }, 180000)
    child.stdout.on('data', (d) => { output += d })
    child.stderr.on('data', (d) => { output += d })
    child.on('error', (e) => {
      clearTimeout(timer)
      resolve({ code: -1, output: e.code === 'ENOENT' ? 'error: Tectonic is not installed. Run: brew install tectonic' : `error: ${e.message}` })
    })
    child.on('close', (code) => { clearTimeout(timer); resolve({ code, output }) })
  })
}

const readIf = (f, enc) => fs.readFile(f, enc).catch(() => null)

async function buildOnce(project, work, main, tracked) {
  const src = path.join(work, 'src')
  const out = path.join(work, 'out')
  await fs.rm(out, { recursive: true, force: true })
  await fs.mkdir(out, { recursive: true })
  const all = await listFiles(project)
  const files = all.filter((f) => !f.dir).map((f) => f.path)
  const texts = await Promise.all(files.filter(isSource).map(async (f) => [f, await fs.readFile(path.join(project, f), 'utf8')]))
  const { sources, written } = prepare(texts, main, tracked)
  await mirror(project, all, src, written)
  const { output } = await tectonic(src, main, out, tracked ? ['--synctex'] : [])
  const base = path.join(out, path.basename(main).replace(/\.[^.]+$/, ''))
  const log = (await readIf(`${base}.log`, 'latin1')) ?? ''
  const pdf = await readIf(`${base}.pdf`)
  const messages = parseMessages(output, log, files)
  const built = { output, log, pdf, messages, errors: messages.filter((m) => m.level === 'error').length }
  if (!tracked || !pdf) return built
  const zipped = await readIf(`${base}.synctex.gz`)
  const root = await fs.realpath(src)
  const known = new Set(texts.map(([f]) => f))
  return {
    ...built, sources,
    marks: (await readIf(`${base}.lxpos`, 'latin1')) ?? '',
    sync: zipped ? zlib.gunzipSync(zipped).toString('latin1') : '',
    resolve: (p) => [path.relative(root, path.resolve(root, p)), path.relative(src, path.resolve(src, p))].find((f) => known.has(f)) ?? null,
  }
}

export const compile = (project, work, main) => compileWith((tracked) => buildOnce(project, path.join(work, tracked ? 'preview' : 'plain'), main, tracked), main)

/** A build with no position marks at all, for the PDF you keep. */
export async function exportPdf(project, work, main) {
  const b = await buildOnce(project, path.join(work, 'plain'), main, false)
  return { pdf: b.pdf, messages: b.messages }
}

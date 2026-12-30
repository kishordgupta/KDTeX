// Builds the browser-only version: dist/kdtex.html and dist/kdtex.js, which open straight from a disk.
// A page opened that way cannot load other files, so kdtex.js carries everything. Run: npm run build:browser
import fs from 'node:fs/promises'
import path from 'node:path'
import * as esbuild from 'esbuild'
import { bundle } from './bundle.js'

const HERE = import.meta.dirname
const ROOT = path.join(HERE, '..')
const DIST = path.join(ROOT, 'dist')
const PDFJS = path.join(ROOT, 'node_modules/pdfjs-dist')
const read = (f) => fs.readFile(f, 'utf8')
const base64 = (f) => fs.readFile(f, 'base64')

const templates = {}
for (const t of await fs.readdir(path.join(ROOT, 'templates'))) {
  templates[t] = {}
  const dir = path.join(ROOT, 'templates', t)
  for (const e of await fs.readdir(dir, { recursive: true, withFileTypes: true })) {
    const file = path.join(e.parentPath, e.name)
    if (e.isFile() && !e.name.startsWith('.')) templates[t][path.relative(dir, file).split(path.sep).join('/')] = await base64(file)
  }
}

const own = { name: 'browser-only', setup: (b) => b.onResolve({ filter: /^\.\/(api|pdf)\.js$/ }, (a) => ({ path: path.join(HERE, a.path) })) }
const script = async (file, plugins) => (await esbuild.build({
  entryPoints: [file], bundle: true, format: 'iife', target: 'es2022', minify: true, write: false, outdir: '/', logLevel: 'warning', plugins, define: { 'import.meta.url': '""' },
})).outputFiles[0].text
const [app, css, worker, pdfWorker] = await Promise.all([
  script(path.join(ROOT, 'web/main.js'), [own]), script(path.join(ROOT, 'web/style.css')), script(path.join(HERE, 'worker.js')), script(path.join(PDFJS, 'build/pdf.worker.min.mjs')),
])

const viewer = [['wasm/', /\.wasm$/], ['cmaps/', /\.bcmap$/], ['standard_fonts/', /\.(pfb|ttf)$/]]
const included = (await Promise.all(viewer.map(async ([dir, kind]) => Promise.all((await fs.readdir(path.join(PDFJS, dir))).filter((n) => kind.test(n) && !/^(qcms|quickjs)/.test(n)).map(async (n) => [n, await fs.readFile(path.join(PDFJS, dir, n))]))))).flat()

const packed = {
  set: JSON.parse(await read(path.join(HERE, 'engine/engine.json'))).set,
  templates,
  'worker.js': worker,
  'pdf.worker.js': pdfWorker,
  'pdf.gz': bundle(included).toString('base64'),
  'busytex.js': await read(path.join(HERE, 'engine/busytex.js')),
  ...Object.fromEntries(await Promise.all(['busytex.wasm.gz', 'core.gz', 'index.gz'].map(async (n) => [n, await base64(path.join(HERE, 'engine', n))]))),
}

const swap = (s, a, b) => { if (s.split(a).length !== 2) throw new Error(`index.html should have ${a} once`); return s.replace(a, () => b) }
let html = await read(path.join(ROOT, 'web/index.html'))
html = swap(html, '<!doctype html>', '<!doctype html>\n<!-- KDTeX, copyright (C) 2026 kishordgupta. GNU AGPL 3.0. Source code: https://github.com/kishordgupta/KDTeX/tree/main/src -->')
html = swap(html, '<link rel="stylesheet" href="style.css">', `<style>${css.trim()}</style>`)
html = swap(html, 'Compiling for the first time. This can take a minute while LaTeX packages download.', 'Loading KDTeX…')
html = swap(html, '<script type="module" src="app.js"></script>', `<script>
if (location.protocol !== 'file:') document.getElementById('empty').textContent = 'Downloading KDTeX, about 22 MB the first time…'
// Where LaTeX packages and fonts that are not built in come from. Change these to use copies of your own.
window.KDTEX_PACKAGES = ${JSON.stringify(JSON.parse(await read(path.join(HERE, 'config.json'))), null, 2)}
</script>
<script src="kdtex.js" onerror="document.getElementById('project-name').textContent = 'kdtex.js is missing. Keep it in the same folder as this page.'"></script>`)

const notice = (await read(path.join(HERE, 'LICENSES.md'))).replaceAll('*/', '* /')
await fs.mkdir(DIST, { recursive: true })
await fs.writeFile(path.join(DIST, '.nojekyll'), '') // GitHub Pages should serve the files as they are
await fs.writeFile(path.join(DIST, 'kdtex.html'), html)
await fs.writeFile(path.join(DIST, 'kdtex.js'), `/*\n${notice}*/\nwindow.KDTEX_FILES = ${JSON.stringify(packed)};\n${app}`)
await fs.copyFile(path.join(HERE, 'index.html'), path.join(DIST, 'index.html'))
// In the project folder, the README, its pictures and the source go along, so dist/ is what the KDTeX repository holds.
// The repository's own src/ has no pictures, and there this makes only the app.
if (await fs.stat(path.join(HERE, 'media')).catch(() => null)) {
  await fs.copyFile(path.join(ROOT, 'LICENSE'), path.join(DIST, 'LICENSE'))
  for (const f of ['README.md', 'media']) await fs.cp(path.join(HERE, f), path.join(DIST, f), { recursive: true })
  const skip = new Set(['README.md', 'media', 'engine'].map((f) => path.join(HERE, f)))
  const filter = (f) => !skip.has(f) && path.basename(f) !== '.DS_Store'
  for (const f of ['README.md', 'package.json', 'package-lock.json', 'server.js', 'browser', 'lib', 'templates', 'test', 'web']) await fs.cp(path.join(ROOT, f), path.join(DIST, 'src', f), { recursive: true, filter })
  await fs.writeFile(path.join(DIST, 'src/.gitignore'), ['node_modules/', 'dist/', 'browser/engine/', 'projects/', '.build/', '.DS_Store', ''].join('\n'))
}
for (const f of ['kdtex.html', 'kdtex.js']) console.log(`dist/${f}`.padEnd(18), `${((await fs.stat(path.join(DIST, f))).size / 1e6).toFixed(2)} MB`)

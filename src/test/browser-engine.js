// The browser engine, started in Node: same WebAssembly, same package loader.
import fs from 'node:fs'
import path from 'node:path'
import vm from 'node:vm'
import zlib from 'node:zlib'
import { createRequire } from 'node:module'
import { execFileSync } from 'node:child_process'
import xz from 'xz-decompress'
import { Packages, unbundle } from '../browser/packages.js'
import { Tex } from '../browser/tex.js'

const HERE = path.join(import.meta.dirname, '../browser')
const config = JSON.parse(fs.readFileSync(path.join(HERE, 'config.json')))
const gz = (n) => new Uint8Array(zlib.gunzipSync(fs.readFileSync(path.join(HERE, 'engine', n))))

let wasm
export async function start(options = {}) {
  wasm ??= WebAssembly.compile(gz('busytex.wasm.gz'))
  const fetched = []
  const packages = new Packages({
    index: unbundle(gz('index.gz')), core: unbundle(gz('core.gz')),
    range: (from, to) => { fetched.push(to - from); return new Uint8Array(execFileSync('curl', ['-sSf', '-m', '30', '-r', `${from}-${to - 1}`, config.packages], { maxBuffer: 1e8 })) },
    fetchJson: () => fetch(`${config.more}/bundles/file-to-package.json`).then((r) => r.json()),
    fetchTar: async (name) => { const r = await fetch(`${config.more}/api/texlive/${name}?tlYear=2026`); return r.ok ? new Uint8Array(await new Response(new xz.XzReadableStream(r.body)).arrayBuffer()) : null },
    ...options,
  })
  const scope = { module: { exports: {} } }
  const code = fs.readFileSync(path.join(HERE, 'engine/busytex.js'), 'utf8')
  // The engine notes its result as the exit code of the whole process, which here is the test run.
  const own = Object.create(process, { exitCode: { writable: true, value: 0 } })
  vm.compileFunction(code, ['module', 'exports', 'require', '__filename', '__dirname', 'process'], { filename: path.join(HERE, 'engine/busytex.js') })(scope.module, scope.module.exports, createRequire(import.meta.url), path.join(HERE, 'engine/busytex.js'), path.join(HERE, 'engine'), own)
  const tex = await Tex.start(scope.module.exports, await wasm, packages)
  return Object.assign(tex, { fetched })
}

/** A folder as the list of files the engine takes. */
export function folder(dir, prefix = '') {
  return fs.readdirSync(path.join(dir, prefix), { withFileTypes: true }).flatMap((e) => {
    const rel = prefix ? `${prefix}/${e.name}` : e.name
    return e.isDirectory() ? folder(dir, rel) : [[rel, new Uint8Array(fs.readFileSync(path.join(dir, rel)))]]
  })
}

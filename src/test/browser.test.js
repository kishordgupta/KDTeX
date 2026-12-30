// The browser engine must put everything exactly where Tectonic does.
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { compile } from '../lib/build.js'
import { start, folder } from './browser-engine.js'

const ROOT = path.join(import.meta.dirname, '..')
const DOCS = { sample: path.join(ROOT, 'templates/sample') }
for (const d of await fs.readdir(path.join(ROOT, 'test/docs'))) DOCS[d] = path.join(ROOT, 'test/docs', d)
const work = await fs.mkdtemp(path.join(os.tmpdir(), 'galley-browser-'))
test.after(() => fs.rm(work, { recursive: true, force: true }))
const tex = await start()

/** Numbers within a hundredth of a point count as equal. */
function close(a, b, at = '') {
  if (typeof a === 'number' && typeof b === 'number') return assert.ok(Math.abs(a - b) < 0.02, `${at}: ${a} and ${b}`)
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object') return assert.equal(a, b, at)
  assert.deepEqual(Object.keys(a), Object.keys(b), at)
  for (const k of Object.keys(a)) close(a[k], b[k], `${at}.${k}`)
}

for (const [name, dir] of Object.entries(DOCS)) {
  test(`${name}: same objects and blocks as Tectonic`, { timeout: 120000 }, async () => {
    const want = (await compile(dir, path.join(work, name), 'main.tex')).result
    const what = { project: name, main: 'main.tex', files: folder(dir) }
    const { result, pdf } = await tex.compile(what)
    assert.deepEqual(result.messages.filter((m) => m.level === 'error'), [])
    assert.ok(result.tracked && pdf.length > 1000)
    close(result.objects, want.objects, 'objects')
    close(result.blocks, want.blocks, 'blocks')
    // Again, starting from the first run's leftovers, as after a drag.
    const again = (await tex.compile(what)).result
    close(again.objects, want.objects, 'objects again')
    close(again.blocks, want.blocks, 'blocks again')
    if (process.env.SHOW) console.log(name, `Tectonic ${want.ms} ms, browser ${result.ms} ms, again ${again.ms} ms, fetched ${tex.fetched.splice(0).reduce((a, b) => a + b, 0)} bytes`)
  })
}

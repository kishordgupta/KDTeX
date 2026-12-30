// Real compiles: position tracking must see everything and change nothing.
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { compile, exportPdf } from '../lib/build.js'

const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs')
const DOCS = path.join(import.meta.dirname, 'docs')
const work = await fs.mkdtemp(path.join(os.tmpdir(), 'galley-'))
test.after(() => fs.rm(work, { recursive: true, force: true }))

async function drawing(data) {
  const doc = await pdfjs.getDocument({ data: new Uint8Array(data), verbosity: 0 }).promise
  const pages = []
  for (let i = 1; i <= doc.numPages; i++) {
    const text = (await (await doc.getPage(i)).getTextContent()).items.map((t) => [t.str, ...t.transform.map((n) => Math.round(n * 100))])
    const { fnArray, argsArray } = await (await doc.getPage(i)).getOperatorList()
    const colors = [pdfjs.OPS.setFillRGBColor, pdfjs.OPS.setStrokeRGBColor]
    pages.push({ size: (await doc.getPage(i)).view, text, ops: [...fnArray], colors: argsArray.filter((_, k) => colors.includes(fnArray[k])).map(String) })
  }
  return pages
}

for (const name of await fs.readdir(DOCS)) {
  test(`${name}: tracked and untracked PDFs look the same`, { timeout: 240000 }, async () => {
    const dir = path.join(DOCS, name)
    const { result, pdf } = await compile(dir, path.join(work, name), 'main.tex')
    assert.deepEqual(result.messages.filter((m) => m.level === 'error'), [])
    assert.ok(result.tracked)
    const plain = await exportPdf(dir, path.join(work, name), 'main.tex')
    assert.deepEqual(await drawing(pdf), await drawing(plain.pdf))
    if (process.env.SHOW) for (const o of result.objects) console.log(name, o.file, o.kind, JSON.stringify(o.placement), o.spots.map((s) => `p${s.page} ${s.x},${s.y} ${s.w}x${s.h} cols:${s.columns?.map((c) => `${c.x}/${c.width.toFixed(1)}${c.resizable ? '' : '!'}`).join(' ') ?? '-'}`).join(' ; '))
    if (process.env.SHOW) for (const b of result.blocks) console.log('   ', b.file, b.kind, b.name, b.firstLine, b.lastLine, b.segments.map((s) => [s.page, ...[s.x0, s.top, s.x1, s.bottom].map(Math.round)].join(' ')).join(' | '))
  })
}

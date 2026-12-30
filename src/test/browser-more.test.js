// The browser engine with documents that need more than the small core.
import test from 'node:test'
import assert from 'node:assert/strict'
import zlib from 'node:zlib'
import { start } from './browser-engine.js'

const tex = await start()

/** The parts of a PDF that hold names, without their compression. */
function unpacked(pdf) {
  const s = Buffer.from(pdf).toString('latin1')
  return [...s.matchAll(/stream\r?\n([\s\S]*?)endstream/g)].map((m) => { try { return zlib.inflateSync(Buffer.from(m[1], 'latin1'), { finishFlush: zlib.constants.Z_SYNC_FLUSH }).toString('latin1') } catch { return '' } }).join('\n')
}
const small = (body, head = '') => `\\documentclass{article}\n${head}\n\\begin{document}\n${body}\n\\end{document}\n`
const run = (project, text, more = []) => tex.compile({ project, main: 'main.tex', files: [['main.tex', text], ...more] })
const BOOK = ['refs.bib', '@book{knuth, author={Donald Knuth}, title={The TeXbook}, year={1984}, publisher={AW}}']
const errors = (r) => r.messages.filter((m) => m.level === 'error')

test('packages from both sources, and a font by name', { timeout: 120000 }, async () => {
  const { result, pdf } = await run('more', small('$\\dv{x}{t}$ \\lipsum[1]', '\\usepackage{physics,lipsum,fontspec}\\setmainfont{TeX Gyre Termes}'))
  assert.deepEqual(errors(result), [])
  assert.ok(unpacked(pdf).includes('TeXGyreTermes'), 'the font is not in the PDF')
})

test('bibliographies with BibTeX and biblatex', { timeout: 120000 }, async () => {
  for (const [name, head, end] of [['natbib', '\\usepackage{natbib}', '\\bibliographystyle{plainnat}\\bibliography{refs}'], ['biblatex', '\\usepackage[backend=bibtex]{biblatex}\\addbibresource{refs.bib}', '\\printbibliography']]) {
    const { result } = await run(name, small(`See \\cite{knuth}.${end}`, head), [BOOK])
    assert.deepEqual(result.messages.filter((m) => m.level === 'error' || /undefined/i.test(m.text)), [], name)
  }
})

test('mistakes are reported where they are, and do not cost the PDF', { timeout: 120000 }, async () => {
  const bad = await run('bad', small('Hi \\oops there\n\n\\includegraphics{gone.png}', '\\usepackage{graphicx}'))
  assert.deepEqual(errors(bad.result).map((m) => m.line), [4, 6])
  assert.ok(bad.pdf.length > 1000)
  const none = await run('none', small('Hi', '\\usepackage{nosuchpackagehere}'))
  assert.equal(none.pdf, null)
  assert.ok(errors(none.result).some((m) => m.text.includes('nosuchpackagehere')))
})

test('a rebuilt package set is refused', { timeout: 60000 }, async () => {
  const other = await start({ range: (from, to) => new Uint8Array(to - from) })
  await assert.rejects(other.compile({ project: 'x', main: 'main.tex', files: [['main.tex', small('\\lipsum[1]', '\\usepackage{lipsum}')]] }), /newer version/)
})

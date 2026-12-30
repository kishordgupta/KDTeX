// The small parts of the browser-only version that need no engine.
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { missingFiles, namedPackages, untar } from '../browser/packages.js'
import { report } from '../browser/texlog.js'
import { zip } from '../browser/zip.js'
import { projectName, fileName, mainOf } from '../lib/names.js'

const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'galley-parts-'))
test.after(() => fs.rm(tmp, { recursive: true, force: true }))

test('missing files are read from the log', () => {
  assert.deepEqual(missingFiles("! LaTeX Error: File `algorithm2e.sty' not found.\nI couldn't open style file plainnat.bst\n"), ['algorithm2e.sty', 'plainnat.bst'])
  assert.deepEqual(missingFiles("! LaTeX Error: File `photo.png' not found."), [])
})

test('packages are read from the source, not from comments', () => {
  assert.deepEqual(namedPackages(['\\documentclass[a4paper]{IEEEtran}\n\\usepackage{physics, tikz}\n% \\usepackage{nothing}\n100\\% \\usepackage{ulem}']), ['IEEEtran.cls', 'physics.sty', 'tikz.sty', 'ulem.sty'])
})

test('errors carry their file and line', () => {
  assert.equal(report('./ch/one.tex:12: Undefined control sequence.\nl.12 \\oops'), 'error: ch/one.tex:12: Undefined control sequence')
  assert.equal(report("! LaTeX Error: File `x.sty' not found.\n\nmain.tex:3: Emergency stop.\n"), "error: main.tex:3: LaTeX Error: File `x.sty' not found")
  assert.equal(report('(./main.tex\nOverfull \\hbox (9.1pt too wide) in paragraph at lines 7--8\n[]text (with )) brackets\n\n)'), 'warning: main.tex:7: Overfull \\hbox (9.1pt too wide) in paragraph at lines 7--8')
})

test('a tar archive is unpacked without its packaging folders', async () => {
  const long = `texmf-dist/tex/latex/${'deep/'.repeat(24)}a.sty`
  for (const [f, t] of [['texmf-dist/tex/latex/x/x.sty', 'hello'], ['tlpkg/tlpobj/x.tlpobj', 'no'], [long, 'far']]) {
    await fs.mkdir(path.dirname(path.join(tmp, 'tar', f)), { recursive: true })
    await fs.writeFile(path.join(tmp, 'tar', f), t)
  }
  for (const format of ['ustar', 'gnutar']) {
    const files = untar(new Uint8Array(execFileSync('tar', ['--format', format, '-cf', '-', '-C', path.join(tmp, 'tar'), 'texmf-dist', 'tlpkg'], { env: { ...process.env, COPYFILE_DISABLE: '1' } })))
    assert.deepEqual(files.map(([n, b]) => [n, Buffer.from(b).toString()]).sort(), [[long.replace('texmf-dist/', ''), 'far'], ['tex/latex/x/x.sty', 'hello']], format)
  }
})

test('the project archive opens with a normal unzip', async () => {
  const big = new Uint8Array(100000).map((_, i) => i * 7)
  const blob = zip([['Übung/main.tex', new TextEncoder().encode('Hi'), new Date(2026, 5, 4, 3, 2, 2).getTime()], ['Übung/figures/a.png', big, Date.now()], ['Übung/empty.tex', new Uint8Array(0), Date.now()]])
  const file = path.join(tmp, 'p.zip')
  await fs.writeFile(file, new Uint8Array(await blob.arrayBuffer()))
  execFileSync('unzip', ['-tq', file])
  execFileSync('python3', ['-I', '-c', 'import sys,zipfile; zipfile.ZipFile(sys.argv[1]).extractall(sys.argv[2])', file, path.join(tmp, 'out')])
  assert.equal(await fs.readFile(path.join(tmp, 'out/Übung/main.tex'), 'utf8'), 'Hi')
  assert.ok(Buffer.from(big).equals(await fs.readFile(path.join(tmp, 'out/Übung/figures/a.png'))))
  assert.match(execFileSync('unzip', ['-l', file], { encoding: 'utf8' }), /06-04-2026 03:02|2026-06-04 03:02/)
})

test('names and the file to compile', async () => {
  assert.ok(projectName('Thèse 2') && !projectName('../x') && !projectName('a.') && !projectName(''))
  assert.ok(fileName('a/b.tex') && !fileName('a/../b') && !fileName('/a') && !fileName('.galley.json') && !fileName('a\\b'))
  const texts = { 'a.tex': '% \\documentclass{x}', 'b.tex': '\\documentclass{article}', 'main.tex': ' \\documentclass{article}' }
  const read = async (f) => texts[f]
  assert.equal(await mainOf(Object.keys(texts), read), 'main.tex')
  assert.equal(await mainOf(Object.keys(texts), read, 'b.tex'), 'b.tex')
  assert.equal(await mainOf(['a.tex'], read), null)
})

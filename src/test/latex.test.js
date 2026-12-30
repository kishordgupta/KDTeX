import test from 'node:test'
import assert from 'node:assert/strict'
import * as L from '../lib/latex.js'

const ctx = { width: 172.5, height: 115, linewidth: 345, textwidth: 345, columnwidth: 345, textheight: 550 }
const doc = (body, pre = '\\usepackage{graphicx}\n') => `\\documentclass{article}\n${pre}\\begin{document}\n${body}\n\\end{document}\n`
const first = (src) => L.findObjects(src)[0]
const resize = (src, size, c = ctx) => L.applyEdits(src, L.resizeEdits(src, first(src), size, c))
const place = (src, p, target = null, c = ctx) => {
  const r = L.placeEdits({ 'main.tex': src }, 'main.tex', { file: 'main.tex', start: first(src).start }, p, target && { file: 'main.tex', offset: target }, c)
  return L.applyEdits(src, r.edits['main.tex'] ?? [])
}

const LONG = String.raw`Before.

\begin{longtable}{lp{5cm}r}
\caption{Parts}\\
a & b & 1 \\
\end{longtable}

After.`
const reflow = (src, width, columns, now) => {
  const r = L.reflowEdits(first(src), width, columns, { ...ctx, width: now })
  return { ...r, text: L.applyEdits(src, r.edits), spec: /\\begin\{longtable\}(?:\[.\])?\{(.*)\}\n/.exec(L.applyEdits(src, r.edits))[1] }
}
const col = (width, resizable = true) => ({ width, resizable })

test('finds objects and ignores comments, verbatim and macro definitions', () => {
  const src = doc(`% \\includegraphics{no}
\\verb|\\includegraphics{no}|
\\begin{verbatim}\\begin{tabular}{l}\\end{verbatim}
\\newcommand{\\pic}[1]{\\includegraphics[width=#1]{no}}
\\includegraphics[width=5cm]{yes}
\\begin{tabular}{ll}a&b\\end{tabular}
\\resizebox{5cm}{!}{\\begin{tabular}{l}x\\end{tabular}}
\\begin{tikzpicture}\\node{\\includegraphics{no}};\\end{tikzpicture}`)
  assert.deepEqual(L.findObjects(src).map((o) => [o.kind, o.wrapper?.name ?? null]), [['image', null], ['table', null], ['table', 'resizebox'], ['drawing', null]])
})

test('instrumenting keeps line numbers and the original text', () => {
  const src = doc('A\n\n\\begin{tabular}{l|c*{2}{r}}\n\\hline 1&2&3&4\\\\\n\\end{tabular}')
  const { text, objects } = L.instrument(src, 0)
  assert.equal(text.split('\n').length, src.split('\n').length)
  assert.equal(objects[0].columns, 4)
  assert.equal(text.replace(/\\lxB\{[^}]*\}|\\lxE\{\}|\\cr |&?\\lxC\{[^}]*\}\{\d+\}/g, ''), src)
})

test('column marks are left out where they could disturb the table', () => {
  for (const t of ['\\begin{tabular}[t]{ll}', '\\begin{tabular}{Lq}', '\\begin{tabulary}{5cm}{LL}']) {
    const env = /begin\{(\w+)/.exec(t)[1]
    assert.equal(L.instrument(doc(`${t}a&b\\end{${env}}`), 0).objects[0].columns, 0, t)
  }
})

test('image resize keeps the unit the author used', () => {
  assert.match(resize(doc('\\includegraphics[width=0.5\\textwidth]{a}'), { width: 276 }), /\[width=0\.8\\textwidth\]/)
  assert.match(resize(doc('\\includegraphics[angle=0,width=5cm]{a}'), { width: 345 }), /\[angle=0,width=10cm\]/)
  assert.match(resize(doc('\\includegraphics[scale=.5]{a}'), { width: 345 }), /\[scale=1\]/)
  assert.match(resize(doc('\\includegraphics{a}'), { width: 86.25 }), /\[width=0\.25\\linewidth\]\{a\}/)
  assert.match(resize(doc('\\includegraphics[height=4cm]{a}'), { width: 345 }), /\[height=8cm\]/)
  assert.match(resize(doc('\\includegraphics[width=0.5\\textwidth]{a}'), { width: 345, height: 100 }), /\[width=\\textwidth,height=3\.51cm\]/)
})

test('table resize wraps once, then adjusts, and can be undone', () => {
  const src = doc('\\begin{table}\n\\begin{tabular}{ll}a&b\\end{tabular}\n\\end{table}')
  const one = resize(src, { width: 276 })
  assert.match(one, /\\resizebox\{0\.8\\linewidth\}\{!\}\{%\n\\begin\{tabular\}\{ll\}a&b\\end\{tabular\}%\n\}/)
  const two = resize(one, { width: 138 }, { ...ctx, width: 276 })
  assert.match(two, /\\resizebox\{0\.4\\linewidth\}/)
  assert.equal(L.applyEdits(two, L.naturalSizeEdits(two, first(two))), src)
})

test('tabularx reflows instead of scaling', () => {
  assert.match(resize(doc('\\begin{tabularx}{\\textwidth}{lX}a&b\\end{tabularx}'), { width: 172.5 }, { ...ctx, width: 345 }), /\\begin\{tabularx\}\{0\.5\\textwidth\}/)
})

test('column widths keep alignment and expand repeated specs', () => {
  const set = (spec, i, w) => {
    const src = doc(`\\begin{tabular}{${spec}}a\\end{tabular}`)
    return /tabular\}\{(.*)\}a\\end/.exec(L.applyEdits(src, L.columnEdits(src, first(src), i, w, ctx).edits))[1]
  }
  assert.equal(set('l|c|r', 1, 56.9), 'l|>{\\centering\\arraybackslash}p{2cm}|r')
  assert.equal(set('@{}*{2}{l}@{}', 1, 28.45274), '@{}l>{\\raggedright\\arraybackslash}p{1cm}@{}')
  assert.equal(set('>{\\bfseries}lp{3cm}', 0, 28.45274), '>{\\raggedright\\arraybackslash\\bfseries}p{1cm}p{3cm}')
  assert.equal(set('lp{0.2\\textwidth}', 1, 172.5), 'lp{0.5\\textwidth}')
})

test('blocks split at blank lines, headings and floats but not inside them', () => {
  const src = doc('\\section{One}\nText one\nstill one.\n\n% note\n\nTwo with \\begin{equation}\nx\n\\end{equation} tail\n\\begin{figure}\n\nx\n\n\\end{figure}\nThree')
  assert.deepEqual(L.findBlocks(src).map((b) => [b.kind, src.slice(b.start, b.end).slice(0, 9)]), [['section', '\\section{'], ['text', 'Text one\n'], ['text', 'Two with '], ['env', '\\begin{fi'], ['text', 'Three']])
})

const fig = '\\begin{figure}[ht]\n  \\centering\n  \\includegraphics[width=0.5\\textwidth]{a}\n  \\caption{Cap}\n  \\label{f}\n\\end{figure}'

test('moving a figure takes the whole float and leaves clean text behind', () => {
  const src = doc(`One.\n\n${fig}\n\nTwo.\n\nThree.`)
  const out = place(src, { mode: 'flow', pin: true }, src.indexOf('Three.'))
  assert.equal(out, doc(`One.\n\nTwo.\n\n${fig.replace('[ht]', '[H]')}\n\nThree.`, '\\usepackage{graphicx}\n').replace('{article}\n', '{article}\n\\usepackage{float}\n'))
})

test('dropping something back where it was changes nothing', () => {
  const src = doc(`One.\n\n${fig}\n\nTwo.`)
  assert.equal(place(src, { mode: 'flow' }, src.indexOf('Two.')), src)
})

test('a bare image becomes its own aligned paragraph', () => {
  const src = doc('One \\includegraphics{a} more.\n\nTwo.')
  assert.match(place(src, { mode: 'flow', align: 'right' }, src.indexOf('Two.')), /One more\.\n\n\\begin\{flushright\}\n {2}\\includegraphics\{a\}\n\\end\{flushright\}\n\nTwo\./)
})

test('aligning a captioned figure moves the caption with it, and back', () => {
  const src = doc(fig)
  const left = place(src, { mode: 'flow', align: 'left' })
  assert.match(left, /\\raggedright\n {2}\\captionsetup\{justification=raggedright,singlelinecheck=off\}\n/)
  assert.match(left, /\\usepackage\{caption\}/)
  assert.equal(place(left, { mode: 'flow', align: 'center' }).replace('\\usepackage{caption}\n', ''), src)
})

test('figure -> wrapped -> free -> figure round trip', () => {
  const src = doc(fig)
  const wrapped = place(src, { mode: 'wrap', side: 'left' })
  assert.match(wrapped, /\\begin\{wrapfigure\}\{l\}\{0\.5\\textwidth\}\n {2}\\centering\n {2}\\includegraphics\[width=\\linewidth\]\{a\}\n {2}\\caption\{Cap\}/)
  assert.match(resize(wrapped, { width: 103.5 }, { ...ctx, linewidth: 172.5 }), /\\begin\{wrapfigure\}\{l\}\{0\.3\\textwidth\}\n {2}\\centering\n {2}\\includegraphics\[width=\\linewidth\]/)
  const free = place(wrapped, { mode: 'free', x: 100, y: 200 })
  assert.match(free, /\\begin\{textblock\*\}\{0\.5\\textwidth\}\(3\.51cm,7\.03cm\)/)
  assert.match(free, /\\captionof\{figure\}\{Cap\}/)
  assert.match(free, /\\usepackage\[absolute,overlay\]\{textpos\}/)
  const back = place(free, { mode: 'flow', pin: true })
  assert.ok(back.includes(fig.replace('[ht]', '[H]')), back)
})

test('a natural-size table wraps in a box of its own width', () => {
  const out = place(doc('\\begin{center}\n\\begin{tabular}{ll}a&b\\end{tabular}\n\\end{center}'), { mode: 'wrap', side: 'right' })
  assert.match(out, /\\begin\{wraptable\}\{r\}\{6\.07cm\}\n {2}\\centering\n {2}\\begin\{tabular\}\{ll\}a&b\\end\{tabular\}\n\\end\{wraptable\}/)
})

test('packages are added once and found with options or in lists', () => {
  assert.equal(L.packageEdits('\\documentclass{article}\n\\usepackage[x]{a, float}', ['float']).length, 0)
  assert.equal(L.packageEdits('\\documentclass{article}\n%\\usepackage{float}', ['float']).length, 1)
  assert.equal(L.packageEdits('\\documentclass{article}\n\\usepackage{wrapfig2}', ['wrapfig']).length, 1)
})

test('resizing a subfigure image resizes its panel', () => {
  const src = doc('\\begin{figure}\n\\begin{subfigure}{0.48\\textwidth}\\includegraphics[width=\\linewidth]{a}\\end{subfigure}\n\\begin{subfigure}{0.48\\textwidth}\\includegraphics[width=\\linewidth]{b}\\end{subfigure}\n\\end{figure}')
  const c = { ...ctx, width: 165.6, linewidth: 165.6 }
  assert.equal(Math.round(L.resizeBase(first(src), c)), 345)
  assert.equal(resize(src, { width: 82.8 }, c), src.replace('0.48', '0.24'))
})

test('columns of striped tables can be measured too', () => {
  const t = '\\begin{tabular}{ll}a&b\\end{tabular}'
  const src = doc(`${t}\n\n{\\rowcolors{1}{red}{blue}${t}}`)
  assert.deepEqual(L.instrument(src, 0).objects.map((o) => o.columns), [2, 2])
})

// ---------------------------------------------------------------- long tables

test('long tables are found, but not inside boxes and floats that cannot hold them', () => {
  const found = L.findObjects(doc(LONG))
  assert.deepEqual(found.map((o) => [o.kind, L.isLong(o), L.placementOf(o).align, L.resizeMode(o)]), [['table', true, 'center', 'reflow']])
  for (const t of ['\\begin{table}@\\end{table}', '\\begin{minipage}{5cm}@\\end{minipage}', '\\resizebox{5cm}{!}{@}']) assert.equal(L.findObjects(doc(t.replace('@', LONG.split('\n').slice(2, -2).join('\n')))).length, 0, t)
})

test('long tables move with the settings in their group, and with nothing else', () => {
  const table = '\\begin{longtable}{l}a\\end{longtable}'
  const unit = (s) => { const src = doc(s); const { unit: u } = first(src); return src.slice(u.start, u.end) }
  for (const s of [`{\\small\n${table}\n}`, `{\\setlength{\\tabcolsep}{4pt}\\footnotesize % tight\n${table}}`, `{\\setlength\\LTleft{0pt}\\renewcommand{\\arraystretch}{1.2}${table}}`, `\\begin{small}\n${table}\n\\end{small}`, `\\begin{center}${table}\\end{center}`]) assert.equal(unit(s), s)
  assert.equal(unit(`{\\small Some words. ${table}}`), table)
  assert.equal(unit(`{\\small ${table} ${table}}`), table)
  const [a, b, c] = L.findBlocks(doc(`One.\n\n{\\small\n${table}\n}\n\nTwo.`))
  assert.deepEqual([a.kind, b.kind, b.name, c.kind], ['text', 'env', 'longtable', 'text'])
})

test('moving a long table keeps all of it, and aligning uses its own argument', () => {
  const src = doc(LONG)
  const moved = place(src, { mode: 'flow', align: 'center', pin: true }, src.indexOf('Before.'))
  assert.match(moved, /\\begin\{document\}\n+\\begin\{longtable\}\{lp\{5cm\}r\}\n\\caption\{Parts\}\\\\\na & b & 1 \\\\\n\\end\{longtable\}\n\nBefore\.\n\nAfter\./)
  assert.doesNotMatch(moved, /float|\[H\]/)
  assert.match(place(src, { mode: 'flow', align: 'left' }), /\\begin\{longtable\}\[l\]\{lp/)
  assert.match(place(src.replace('{longtable}{l', '{longtable}[r]{l'), { mode: 'flow', align: 'center' }), /\\begin\{longtable\}\[c\]\{lp/)
  // Where it is measured to sit counts, not what the source seems to say.
  assert.equal(place(src, { mode: 'flow', align: 'left' }, null, { ...ctx, align: 'left' }), src)
  assert.match(place(src.replace('Before.', '\\setlength\\LTleft{0pt} Before.'), { mode: 'flow', align: 'left' }, null, { ...ctx, align: 'left' }), /\{longtable\}\[l\]/)
})

test('resizing a long table widens its text columns and leaves the others', () => {
  const r = reflow(doc(LONG), 250, [col(20), col(142.26), col(10)], 200)
  assert.equal(r.spec, 'lp{6.76cm}r')
  assert.deepEqual(r.widths.map(Math.round), [20, 192, 10])
  assert.deepEqual(r.packages, [])
})

test('resizing shares the change out when there is no text column, or not enough room in it', () => {
  const plain = doc(LONG.replace('lp{5cm}r', '|l|c|S|'))
  const r = reflow(plain, 200, [col(20), col(30), col(50, false)], 150)
  assert.equal(r.spec, '|>{\\raggedright\\arraybackslash}p{1.41cm}|>{\\centering\\arraybackslash}p{2.11cm}|S|')
  assert.deepEqual([r.widths, r.packages], [[40, 60, 50], ['array', 'array']])
  const tight = reflow(doc(LONG), 100, [col(60), col(70), col(60)], 190)
  assert.match(tight.spec, /^>\{\\raggedright.*p\{.*p\{.*p\{/)
  assert.ok(Math.abs(tight.widths.reduce((a, b) => a + b) - 100) < 0.01)
})

test('a squeezed long table stops at a least width', () => {
  const columns = [col(20), col(100), col(10)]
  assert.equal(L.leastWidth(columns, 160), 160 - 8 - 88)
  const { widths } = reflow(doc(LONG), 64, columns, 160)
  assert.ok(widths.every((w) => w >= 10 && w < 13), String(widths))
})

test('long tables that fill the line or use unknown columns keep their width', () => {
  for (const spec of ['@{\\extracolsep{\\fill}}lr', 'L{3cm}r', 'SS']) assert.equal(L.resizeMode(first(doc(`\\begin{longtable}{${spec}}a&b\\end{longtable}`))), 'none', spec)
})

test('text size of a long table goes up and down and back to where it was', () => {
  const src = doc(LONG)
  const step = (s, n) => L.applyEdits(s, L.textStepEdits(s, first(s), n))
  const small = step(src, -1)
  assert.match(small, /\{\\small\n\\begin\{longtable\}[^]*\\end\{longtable\}\n\}\n\nAfter/)
  assert.equal(L.textStep(small, first(small)), -1)
  assert.match(step(small, -2), /\{\\footnotesize\n\\begin/)
  assert.equal(step(small, 0), src)
  assert.equal(L.textStepEdits(src, first(src), 0).length, 0)
  const env = doc('\\begin{small}\n\\begin{longtable}{l}a\\end{longtable}\n\\end{small}')
  assert.match(step(env, -3), /\\begin\{scriptsize\}\n.*\n\\end\{scriptsize\}/)
  const own = doc('{\\setlength{\\tabcolsep}{4pt}\\begin{longtable}{l}a\\end{longtable}}')
  assert.match(step(own, -1), /\{\\small\\setlength/)
  const exact = doc('{\\fontsize{8}{10}\\selectfont\\begin{longtable}{l}a\\end{longtable}}')
  assert.match(step(exact, -1), /\{\\small\\begin/)
})

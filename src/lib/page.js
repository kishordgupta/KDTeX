// Works out where everything on the page came from: objects from \pdfsavepos marks,
// text from SyncTeX. Shared by the Tectonic version and the browser-only one.
import { instrument, findBlocks, columnInfo, placementOf, resizeMode, resizeBase, inPanel, canStretch, isBeamer, isLong, leastWidth, textStep } from './latex.js'

const SP = 65536
const BP = 72 / 72.27 // TeX points to PDF points
export const isSource = (f) => /\.(tex|ltx)$/i.test(f)

const MARKS = String.raw`\makeatletter
\newwrite\lx@out \newbox\lx@box
\AddToHook{begindocument}{\immediate\openout\lx@out=\jobname.lxpos }
\AddToHook{begindocument/end}{\immediate\write\lx@out{L \the\paperwidth\space\the\paperheight\space\the\dimexpr1in+\voffset+\topmargin+\headheight+\headsep\relax\space\the\textheight\space\the\textwidth\space\the\columnwidth}}
\def\lx@pos#1{\begingroup\edef\x{\endgroup\pdfsavepos\write\lx@out{#1}}\x}
\def\lx@xy{\noexpand\the\noexpand\ReadonlyShipoutCounter\space\noexpand\the\noexpand\pdflastxpos\space\noexpand\the\noexpand\pdflastypos}
\AddToHook{shipout/background}{\put(0,0){\lx@pos{P \lx@xy}}}
\protected\def\lxB{\leavevmode\lxV}
\protected\def\lxV#1{\begingroup\def\lx@id{#1}\setbox\lx@box\hbox\bgroup\color@begingroup}
\protected\def\lxE{\color@endgroup\egroup\ifvmode\hbox{\lx@put}\else\lx@put\fi\endgroup}
\def\lx@put{\lx@pos{O \lx@id\space\lx@xy\space\the\wd\lx@box\space\the\ht\lx@box\space\the\dp\lx@box\space\the\linewidth\space\the\textwidth\space\the\columnwidth\space\the\textheight\space\the\tabcolsep}%
 \box\lx@box}
\def\lx@row{\ifdefined\rownum\global\advance\rownum\m@ne\fi}
\def\lxT#1{\multispan\LT@cols\lx@row\lx@pos{T #1 \lx@xy\space\the\linewidth\space\the\textwidth\space\the\columnwidth\space\the\textheight\space\the\tabcolsep}\hfill\lx@pos{U #1 \noexpand\the\noexpand\pdflastxpos}\cr\noalign{\nobreak}}
\def\lxC#1#2{\omit\ifnum#2=\z@\lx@row\fi\lx@pos{C #1 #2 \noexpand\the\noexpand\pdflastxpos}\hfill\lx@pos{D #1 #2 \noexpand\the\noexpand\pdflastxpos}}
\makeatother
`

/** The sources to compile: with position marks when `tracked`, as they are otherwise. */
export function prepare(texts, main, tracked) {
  if (!tracked) return { sources: [], written: new Map(texts) }
  const sources = []
  const written = new Map([['lxmarks.tex', MARKS]])
  for (const [file, text] of texts) {
    const r = instrument(text, sources.length)
    sources.push({ file, text, objects: r.objects })
    written.set(file, file === main ? `\\input{lxmarks.tex}${r.text}` : r.text)
  }
  return { sources, written }
}

// ---------------------------------------------------------------- messages

export function parseMessages(output, log, files) {
  const last = output.lastIndexOf('note: Rerunning TeX')
  // Errors repeat on every pass; the last pass is the one that made the PDF.
  const final = last >= 0 && /^error: /m.test(output.slice(last)) ? output.slice(last) : output
  const undefinedAt = new Map()
  for (const m of log.matchAll(/^(?:! |[^\s:]+:\d+: )Undefined control sequence\.\n(?:(?!l\.\d).*\n){0,6}?l\.(\d+) (.*)$/gm)) {
    const cs = /(\\[a-zA-Z@]+|\\.)\s*$/.exec(m[2])
    if (cs && !undefinedAt.has(Number(m[1]))) undefinedAt.set(Number(m[1]), cs[1])
  }
  const out = []
  const seen = new Set()
  for (const m of final.matchAll(/^(error|warning): (.*)$/gm)) {
    let [, level, text] = m
    if (/(errors|warnings) were issued by the TeX engine/.test(text)) continue
    const at = /^(.+?\.\w+):(\d+): (.*)$/.exec(text)
    let file = null
    let line = null
    if (at) {
      file = files.find((f) => f === at[1] || f === at[1].replace(/^\.\//, '')) ?? files.find((f) => f === `${at[1]}.tex`) ?? null
      line = Number(at[2])
      text = at[3]
    }
    text = text.replace(/^! /, '').replace(/^LaTeX (Error|Warning): /, '')
    if (/^Undefined control sequence/.test(text) && undefinedAt.has(line)) text = `Undefined command ${undefinedAt.get(line)}`
    if (/\\lx[BVECT@]/.test(text)) continue
    const key = `${level}|${file}|${line}|${text}`
    if (seen.has(key)) continue
    seen.add(key)
    const quiet = level === 'warning' && /^(Underfull|Overfull)/.test(text)
    out.push({ level: quiet ? 'info' : level, file, line, text })
  }
  for (const m of log.matchAll(/^LaTeX Warning: ((?:Reference|Citation) [`'][^']+' on page \S+ undefined) on input line (\d+)/gm)) {
    const text = m[1].replace(/ on page \S+/, '')
    if (!out.some((o) => o.text.startsWith(text))) out.push({ level: 'warning', file: null, line: Number(m[2]), text })
  }
  return out.slice(0, 200)
}

// ---------------------------------------------------------------- positions

const pt = (s) => parseFloat(s)
const round = (n) => Math.round(n * 100) / 100

function readMarks(text) {
  const marks = { layout: null, objects: new Map(), columns: new Map(), long: new Map(), corners: new Map() }
  for (const row of text.split('\n')) {
    const f = row.split(' ')
    // Heights are counted from the bottom of whatever size TeX thinks the page is, so note where each page's corner is.
    if (f[0] === 'P') marks.corners.set(Number(f[1]), { x: f[2] / SP, y: f[3] / SP })
    else if (f[0] === 'L') marks.layout = { width: pt(f[1]), height: pt(f[2]), top: pt(f[3]), body: pt(f[4]), textwidth: pt(f[5]), columnwidth: pt(f[6]) }
    else if (f[0] === 'O' && f.length >= 12) {
      const list = marks.objects.get(f[1]) ?? marks.objects.set(f[1], []).get(f[1])
      list.push({
        page: Number(f[2]), x: f[3] / SP, y: f[4] / SP, wd: pt(f[5]), ht: pt(f[6]), dp: pt(f[7]),
        linewidth: pt(f[8]), textwidth: pt(f[9]), columnwidth: pt(f[10]), textheight: pt(f[11]), tabcolsep: pt(f[12]),
      })
    } else if (f[0] === 'T' && f.length >= 10) {
      // The top row of a long table: again on every page where it repeats.
      const t = marks.long.get(f[1]) ?? marks.long.set(f[1], { tops: new Map(), page: Number(f[2]), x: f[3] / SP, linewidth: pt(f[5]), textwidth: pt(f[6]), columnwidth: pt(f[7]), textheight: pt(f[8]), tabcolsep: pt(f[9]) }).get(f[1])
      t.tops.set(Number(f[2]), f[4] / SP)
    } else if (f[0] === 'U') {
      const t = marks.long.get(f[1])
      if (t) t.right ??= f[2] / SP
    } else if (f[0] === 'C' || f[0] === 'D') {
      const cols = marks.columns.get(f[1]) ?? marks.columns.set(f[1], []).get(f[1])
      ;(cols[Number(f[2])] ??= {})[f[0]] ??= f[3] / SP
    }
  }
  const corner = (page) => marks.corners.get(page) ?? { x: 0, y: marks.layout?.height ?? 0 }
  for (const list of marks.objects.values()) for (const s of list) { const c = corner(s.page); s.x -= c.x; s.y = c.y - s.y }
  for (const [id, t] of marks.long) {
    const { x } = corner(t.page)
    t.x -= x
    t.right -= x
    for (const [page, y] of t.tops) t.tops.set(page, corner(page).y - y)
    for (const c of marks.columns.get(id) ?? []) { c.C -= x; c.D -= x }
  }
  return marks
}

/** `origin` is where the engine counts from: 0 for the paper's corner, or TeX's own origin an inch in. */
export function readSyncTeX(text, resolve, origin = 0) {
  const files = new Map()
  const lines = []
  const stack = []
  let page = 0
  for (const row of text.split('\n')) {
    const c = row[0]
    if (c === 'I' && row.startsWith('Input:')) {
      const m = /^Input:(\d+):(.*)$/.exec(row)
      if (m) files.set(Number(m[1]), resolve(m[2]))
    } else if (c === '{') page = Number(row.slice(1))
    else if (c === '[' || c === '(') {
      const m = /^.(\d+),(\d+):(-?\d+),(-?\d+):(-?\d+),(-?\d+),(-?\d+)/.exec(row)
      stack.push(m && c === '(' ? { x: (Number(m[3]) + origin) / SP, y: (Number(m[4]) + origin) / SP, w: m[5] / SP, h: m[6] / SP, d: m[7] / SP, runs: [], file: null, first: lines.length } : null)
    } else if (c === ']' || c === ')') {
      const box = stack.pop()
      if (box && box.runs.length && box.h + box.d > 0) lines.push({ page, ...box })
    } else if (stack.length && 'xkg$hr'.includes(c)) {
      const m = /^.(\d+),(\d+):(-?\d+)/.exec(row)
      const box = stack.findLast((b) => b)
      const file = m && files.get(Number(m[1]))
      if (!file || !box || stack.at(-1) === null) continue
      const line = Number(m[2])
      if (box.runs.length && box.file === file && box.runs.at(-1)[1] === line) continue
      if (box.runs.length && box.file !== file) continue
      box.file = file
      box.runs.push([round(((Number(m[3]) + origin) / SP) * BP), line])
    }
  }
  return lines
}

/** Where each block of source starts and ends on the page, as page segments in reading order. */
function placeBlocks(blocks, lines) {
  const byFile = new Map()
  for (const b of blocks) {
    b.segments = []
    const list = byFile.get(b.file) ?? byFile.set(b.file, []).get(b.file)
    list.push(b)
  }
  const find = (file, line) => byFile.get(file)?.find((b) => line >= b.firstLine && line <= b.lastLine)
  lines.forEach((l, i) => {
    l.block = null
    for (const [, line] of l.runs) if ((l.block = find(l.file, line) ?? null)) break
    // Lines that only pull in another file have no text of their own; glue in tables is credited to them.
    if (l.block?.kind === 'include') { l.block = null; l.margin = true }
    if (!l.block) return
    // Boxes inside a line (cells, scaled pictures) say nothing about where the line is.
    // But a box holding lines of several blocks is a page column, and is ignored itself.
    const inside = lines.slice(l.first, i)
    if (inside.some((x) => x.block && x.block !== l.block)) l.block = null
    else for (const x of inside) x.block = null
  })
  let previous = null
  for (const l of lines) {
    const { block } = l
    if (!block || l.margin) continue
    const box = { page: l.page, x0: l.x * BP, x1: (l.x + l.w) * BP, top: (l.y - l.h) * BP, bottom: (l.y + l.d) * BP }
    const seg = block.segments.at(-1)
    const newColumn = seg && box.page === seg.page && box.top < seg.bottom - 40 && box.x0 > (seg.x0 + seg.x1) / 2
    if (!seg || seg.page !== box.page || newColumn) block.segments.push(box)
    else {
      // The same paragraph turning up again further down is its footnote.
      const footnote = box.top > seg.bottom + (previous !== block ? 4 : block.notes ? 9 : 80)
      if (footnote && block.kind === 'text') continue
      seg.x0 = Math.min(seg.x0, box.x0)
      seg.x1 = Math.max(seg.x1, box.x1)
      seg.top = Math.min(seg.top, box.top)
      seg.bottom = Math.max(seg.bottom, box.bottom)
    }
    previous = block
  }
}

/** The part of a long table on each page: the box around its rows there, without footnotes. In TeX points. */
function longParts(lines, mark, { file, firstLine, lastLine, notes }) {
  const parts = new Map()
  for (const l of lines) {
    if (l.margin || l.file !== file || !l.runs.some(([, n]) => n >= firstLine && n <= lastLine)) continue
    const top = l.y - l.h
    const bottom = l.y + l.d
    const start = mark.tops.get(l.page) ?? -Infinity
    if (l.page < mark.page || top < start - 1) continue
    const p = parts.get(l.page)
    if (!p) parts.set(l.page, { page: l.page, x0: l.x, x1: l.x + l.w, top: Math.max(top, start), bottom })
    else if (!(notes && top > p.bottom + 8)) {
      p.x0 = Math.min(p.x0, l.x)
      p.x1 = Math.max(p.x1, l.x + l.w)
      p.top = Math.min(p.top, Math.max(top, start))
      p.bottom = Math.max(p.bottom, bottom)
    }
  }
  return [...parts.values()].sort((a, b) => a.page - b.page)
}

function describeLong(o, file, text, marks, lines, blocks, span, outer) {
  const mark = marks.long.get(o.id)
  const parts = mark && mark.right !== undefined ? longParts(lines, mark, span) : []
  if (!parts.length) return null
  // Its block is exactly what was measured here, which is what things are dropped above and below.
  const block = blocks.find((b) => b.file === file && b.start === o.unit.start)
  if (block) block.segments = parts.map((p) => ({ page: p.page, x0: p.x0 * BP, x1: p.x1 * BP, top: p.top * BP, bottom: p.bottom * BP }))
  // Left and right pages may have different margins, so go by the distance from the text's edge.
  const first = parts.find((p) => p.page === mark.page) ?? parts[0]
  const left = mark.x - first.x0
  const right = first.x1 - mark.right
  const width = mark.right - mark.x
  const align = Math.abs(left - right) < 2 ? 'center' : left < right ? 'left' : 'right'
  const info = o.columns ? columnInfo(o, mark.tabcolsep) : []
  const cols = marks.columns.get(o.id)
  const measured = o.columns && cols?.length === o.columns && cols.every((c) => c && 'C' in c && 'D' in c)
  const resize = measured ? resizeMode(o) : 'none'
  return {
    id: o.id, file, start: o.start, end: o.end, kind: 'table', nested: false, long: true, step: textStep(text, o),
    unit: o.unit.start, unitEnd: o.unit.end, placement: { mode: 'flow', align }, steady: false, resize, stretch: false,
    spots: parts.map((p) => {
      const shift = p.x0 - first.x0
      const columns = measured ? cols.map((c, k) => ({ x: round((c.D + shift) * BP), width: c.D - c.C - (info[k]?.padding ?? 0), resizable: info[k]?.resizable ?? false, scale: 1 })) : null
      const ctx = { width, height: p.bottom - p.top, linewidth: mark.linewidth, textwidth: mark.textwidth, columnwidth: mark.columnwidth, textheight: mark.textheight, align, outer }
      return {
        page: p.page, x: round((p.x0 + left) * BP), y: round(p.top * BP), w: round(width * BP), h: round((p.bottom - p.top) * BP),
        columns, ctx, base: mark.linewidth, least: measured ? leastWidth(columns, width) : width,
      }
    }),
  }
}

function describeObjects(sources, marks, beamer, lines, blocks) {
  const out = []
  const { textwidth, columnwidth, body } = marks.layout ?? {}
  // Boxes such as textblock* redefine \textwidth inside; this is the page's own.
  const outer = { textwidth, columnwidth, linewidth: columnwidth, textheight: body }
  for (const { file, text, objects, lineOf } of sources) {
    for (const o of objects) {
      if (isLong(o)) {
        const span = { file, firstLine: lineOf(o.start), lastLine: lineOf(o.end - 1), notes: text.slice(o.start, o.end).includes('\\footnote') }
        const long = marks.layout && describeLong(o, file, text, marks, lines, blocks, span, outer)
        if (long) out.push(long)
        continue
      }
      const spots = marks.objects.get(o.id)
      if (!spots) continue
      const cols = marks.columns.get(o.id)
      const placement = placementOf(o)
      if (beamer && placement.float !== undefined) { delete placement.float; if (o.unit.children.every((c) => c.type !== 'align')) placement.align = 'center' }
      const info = o.columns ? columnInfo(o, spots[0].tabcolsep) : []
      out.push({
        id: o.id, file, start: o.start, end: o.end, kind: o.kind, nested: o.nested,
        unit: o.unit.start, unitEnd: o.unit.end, placement, steady: o.siblings > 1 || inPanel(o), resize: resizeMode(o), stretch: canStretch(o),
        spots: spots.map((s) => {
          const rect = { x: round(s.x * BP), y: round((s.y - s.ht) * BP), w: round(s.wd * BP), h: round((s.ht + s.dp) * BP) }
          let columns = null
          if (cols && spots.length === 1 && cols.length === o.columns && cols.every((c) => c && 'C' in c && 'D' in c)) {
            const x0 = cols[0].C
            const natural = cols.at(-1).D - x0
            const scale = o.wrapper && natural > 0 ? s.wd / natural : 1
            columns = cols.map((c, k) => ({
              x: round((s.x + (c.D - x0) * scale) * BP),
              width: c.D - c.C - (info[k]?.padding ?? 0),
              resizable: info[k]?.resizable ?? false,
              scale,
            }))
          }
          const ctx = { width: s.wd, height: s.ht + s.dp, linewidth: s.linewidth, textwidth: s.textwidth, columnwidth: s.columnwidth, textheight: s.textheight, outer }
          return { page: s.page, ...rect, columns, ctx, base: resizeBase(o, ctx) }
        }),
      })
    }
  }
  return out
}

/** Everything the page needs to know about where things landed. */
function describe({ sources, marks: written, sync, resolve, origin }, main) {
  const marks = readMarks(written)
  const lines = readSyncTeX(sync, resolve, origin)
  if (marks.layout) {
    // Headers and footers are typeset while some unrelated line is being read.
    const { top, body } = marks.layout
    for (const l of lines) l.margin = l.y < top - 2 || l.y - l.h > top + body + 12
  }
  const blocks = sources.flatMap((source) => {
    const { file, text } = source
    const starts = [0]
    for (let i = text.indexOf('\n'); i >= 0; i = text.indexOf('\n', i + 1)) starts.push(i + 1)
    const lineOf = (pos) => { let lo = 0; let hi = starts.length - 1; while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (starts[mid] <= pos) lo = mid; else hi = mid - 1 } return lo + 1 }
    source.lineOf = lineOf
    return findBlocks(text).map((x) => ({ ...x, file, firstLine: lineOf(x.start), lastLine: lineOf(x.end - 1), notes: text.slice(x.start, x.end).includes('\\footnote') }))
  })
  placeBlocks(blocks, lines)
  return {
    objects: describeObjects(sources, marks, isBeamer(sources.find((s) => s.file === main)?.text ?? ''), lines, blocks),
    blocks: blocks.filter((x) => x.segments.length),
    lines: lines.filter((l) => !l.margin).map((l) => ({ page: l.page, x: round(l.x * BP), y: round(l.y * BP), w: round(l.w * BP), h: round(l.h * BP), d: round(l.d * BP), file: l.file, runs: l.runs })),
    page: marks.layout && { width: marks.layout.width * BP, height: marks.layout.height * BP, bottom: (marks.layout.top + marks.layout.body) * BP },
  }
}

/**
 * Compile with position marks and describe the result. `build(tracked)` runs LaTeX and returns
 * { output, log, pdf, messages, errors }, and when tracked also { sources, marks, sync, resolve, origin }.
 */
export async function compileWith(build, main) {
  const started = Date.now()
  let b = await build(true)
  let tracked = true
  if (b.errors || !b.pdf) {
    // Make sure the errors are the document's own and not caused by the position marks.
    const plain = await build(false)
    if (plain.errors < b.errors || (plain.pdf && !b.pdf)) { b = plain; tracked = false }
  }
  const result = {
    ok: Boolean(b.pdf) && !b.errors, hasPdf: Boolean(b.pdf), tracked, messages: b.messages,
    log: `${b.output}\n\n${b.log}`, objects: [], blocks: [], lines: [], page: null, ms: 0,
  }
  if (tracked && b.pdf) Object.assign(result, describe(b, main))
  result.ms = Date.now() - started
  return { result, pdf: b.pdf }
}

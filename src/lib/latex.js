// Understands just enough LaTeX to find images, tables and drawings in a source
// file, and to describe "make it this wide" or "put it there" as text edits.
// Pure functions, no I/O: the server uses it to instrument builds, the browser
// uses it to turn drags into edits.

const VERBATIM = new Set(['verbatim', 'verbatim*', 'Verbatim', 'lstlisting', 'minted', 'comment', 'filecontents', 'filecontents*'])
const TABULAR = new Set(['tabular', 'tabular*', 'tabularx', 'tabulary'])
// Tables that break across pages. LaTeX will not put them in a box, a float or a second column.
const LONG = new Set(['longtable', 'longtable*'])
const DRAWING = new Set(['tikzpicture', 'pgfpicture', 'circuitikz', 'picture'])
const FLOATS = new Set(['figure', 'figure*', 'table', 'table*'])
const WRAPS = new Set(['wrapfigure', 'wraptable'])
const ALIGN_ENVS = { center: 'center', flushleft: 'left', flushright: 'right' }
const ALIGN_CMDS = { centering: 'center', raggedright: 'left', raggedleft: 'right' }
const ENV_FOR = { left: 'flushleft', center: 'center', right: 'flushright' }
const SIZES = ['tiny', 'scriptsize', 'footnotesize', 'small', 'normalsize', 'large', 'Large', 'LARGE', 'huge', 'Huge']
const CMD_FOR = { left: '\\raggedright', center: '\\centering', right: '\\raggedleft' }

// Page positions inside these are rotated or repeated, so they stay hands-off.
const UNTRACKED = new Set(['sidewaysfigure', 'sidewaysfigure*', 'sidewaystable', 'sidewaystable*', 'landscape', 'overpic'])

// Environments whose contents are ordinary page flow: you can drop things in them.
const TRANSPARENT = new Set(['document', 'multicols', 'multicols*', 'frame', 'appendices', 'spacing', 'doublespace', 'onehalfspace', 'singlespace'])

// Environments that sit inside a paragraph rather than between paragraphs.
const INLINE_ENVS = new Set([
  'equation', 'equation*', 'align', 'align*', 'gather', 'gather*', 'multline', 'multline*', 'eqnarray', 'eqnarray*',
  'displaymath', 'math', 'flalign', 'flalign*', 'alignat', 'alignat*', 'minipage', 'adjustbox',
  ...TABULAR, ...DRAWING,
])

const DEFINITIONS = new Set([
  'newcommand', 'renewcommand', 'providecommand', 'DeclareRobustCommand', 'newenvironment', 'renewenvironment',
  'def', 'gdef', 'edef', 'xdef', 'NewDocumentCommand', 'RenewDocumentCommand', 'NewDocumentEnvironment', 'newcolumntype',
])
const SECTIONS = new Set(['part', 'chapter', 'section', 'subsection', 'subsubsection', 'paragraph', 'subparagraph'])

// o = [optional], m = {required}, p = (x,y), g = {group} only if it follows immediately
const ENV_ARGS = {
  longtable: 'om', 'longtable*': 'om',
  tabular: 'om', 'tabular*': 'mom', tabularx: 'mom', tabulary: 'mom',
  figure: 'o', 'figure*': 'o', table: 'o', 'table*': 'o',
  wrapfigure: 'omom', wraptable: 'omom', 'textblock*': 'mp', textblock: 'mp',
  minipage: 'ooom', subfigure: 'om', subtable: 'om', adjustbox: 'm',
  frame: 'ogg', multicols: 'm', 'multicols*': 'm', tikzpicture: 'o', spacing: 'm',
}
// Commands whose last argument is content that may hold an image or table.
const CONTAINERS = {
  resizebox: 'mm', 'resizebox*': 'mm', scalebox: 'mo', rotatebox: 'om', reflectbox: '', adjustbox: 'm',
  centerline: '', leftline: '', rightline: '', fbox: '', mbox: '', makebox: 'oo', framebox: 'oo',
  raisebox: 'moo', parbox: 'ooom', subfloat: 'oo', subfigure: 'oo', colorbox: 'm', fcolorbox: 'mm', href: 'm',
}
const SCALERS = new Set(['resizebox', 'resizebox*', 'scalebox', 'rotatebox', 'reflectbox', 'adjustbox'])

// ---------------------------------------------------------------- parsing

const isLetter = (c) => (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || c === '@'

function lineEnd(src, i) {
  const j = src.indexOf('\n', i)
  return j < 0 ? src.length : j
}

function skipSpace(src, i) {
  let newlines = 0
  while (i < src.length) {
    const c = src[i]
    if (c === '%') i = lineEnd(src, i) + 1
    else if (c === '\n') { if (++newlines > 1) return i; i++ }
    else if (c === ' ' || c === '\t' || c === '\r') i++
    else break
  }
  return i
}

/** End offset (exclusive) of the balanced group opening at i, or -1. */
function balanced(src, i, open, close) {
  let depth = 0
  for (let j = i; j < src.length; j++) {
    const c = src[j]
    if (c === '\\') { j++; continue }
    if (c === '%') { j = lineEnd(src, j); continue }
    if (open === '{') {
      if (c === '{') depth++
      else if (c === '}' && --depth === 0) return j + 1
    } else {
      if (c === '{') { const e = balanced(src, j, '{', '}'); if (e < 0) return -1; j = e - 1 }
      else if (c === close && j > i) return j + 1
    }
  }
  return -1
}

function readArgs(src, i, pattern) {
  const args = []
  for (const kind of pattern) {
    const [open, close] = kind === 'o' ? '[]' : kind === 'p' ? '()' : '{}'
    const j = kind === 'g' ? i : skipSpace(src, i)
    if (src[j] !== open) {
      args.push(null)
      if (kind === 'm') return { args, end: i, ok: false }
      continue
    }
    const end = balanced(src, j, open, close)
    if (end < 0) return { args, end: i, ok: false }
    args.push({ start: j, end, from: j + 1, to: end - 1, text: src.slice(j + 1, end - 1) })
    i = end
  }
  return { args, end: i, ok: true }
}

export function parse(src) {
  const root = { type: 'root', name: '', start: 0, end: src.length, bodyStart: 0, bodyEnd: src.length, children: [], parent: null }
  let cur = root
  let i = 0
  const add = (node) => { node.parent = cur; node.children ??= []; cur.children.push(node); return node }

  while (i < src.length) {
    const c = src[i]
    if (c === '%') { i = lineEnd(src, i); continue }
    if (c === '{') { cur = add({ type: 'group', name: '', start: i, bodyStart: i + 1, end: -1 }); i++; continue }
    if (c === '}') {
      i++
      if (cur.type === 'group' || cur.type === 'cmd') { cur.bodyEnd = i - 1; cur.end = i; cur = cur.parent }
      continue
    }
    if (c !== '\\') { i++; continue }

    const start = i
    let j = i + 1
    if (!isLetter(src[j] ?? '')) { i = j + 1; continue }
    while (j < src.length && isLetter(src[j])) j++
    let name = src.slice(i + 1, j)
    const starred = src[j] === '*'
    i = j

    if (name === 'begin' || name === 'end') {
      const a = readArgs(src, i, 'm')
      if (!a.ok) continue
      const env = a.args[0].text.trim()
      i = a.end
      if (name === 'end') {
        let n = cur
        while (n && !(n.type === 'env' && n.name === env)) n = n.parent
        if (n) { n.bodyEnd = start; n.end = i; cur = n.parent }
        continue
      }
      if (VERBATIM.has(env)) {
        const close = `\\end{${env}}`
        const k = src.indexOf(close, i)
        const end = k < 0 ? src.length : k + close.length
        add({ type: 'env', name: env, start, bodyStart: i, bodyEnd: k < 0 ? end : k, end, args: [], opaque: true })
        i = end
        continue
      }
      const e = readArgs(src, i, ENV_ARGS[env] ?? '')
      i = e.end
      cur = add({ type: 'env', name: env, start, bodyStart: i, end: -1, args: e.args, argsOk: e.ok })
      continue
    }
    if (name === 'verb' || name === 'lstinline') {
      if (src[i] === '*') i++
      const delim = src[i]
      const close = delim === '{' ? balanced(src, i, '{', '}') - 1 : src.indexOf(delim, i + 1)
      i = close < 0 ? lineEnd(src, i) : close + 1
      continue
    }
    if (DEFINITIONS.has(name)) {
      // Skip the definition: an image inside a macro has no single place on the page.
      let k = starred ? i + 1 : i
      for (let guard = 0; guard < 8; guard++) {
        const s = skipSpace(src, k)
        if (src[s] === '{') { const e = balanced(src, s, '{', '}'); if (e < 0) break; k = e; if (/def$/.test(name)) break }
        else if (src[s] === '[') { const e = balanced(src, s, '[', ']'); if (e < 0) break; k = e }
        else if (src[s] === '\\' && guard === 0) { k = s + 1; while (isLetter(src[k] ?? '')) k++ }
        else if (src[s] === '#') k = s + 2
        else break
      }
      i = k
      continue
    }
    if (name === 'includegraphics') {
      const a = readArgs(src, starred ? i + 1 : i, 'oom')
      if (!a.ok) continue
      add({ type: 'image', name, start, end: a.end, args: [a.args[0], a.args[2]] })
      i = a.end
      continue
    }
    if (starred && CONTAINERS[name + '*']) { name += '*'; i++ }
    if (name in CONTAINERS) {
      const a = readArgs(src, i, CONTAINERS[name])
      const k = skipSpace(src, a.end)
      if (a.ok && src[k] === '{') {
        cur = add({ type: 'cmd', name, start, bodyStart: k + 1, end: -1, args: a.args })
        i = k + 1
      }
      continue
    }
    if (SECTIONS.has(name)) {
      const a = readArgs(src, starred ? i + 1 : i, 'om')
      if (a.ok) { add({ type: 'section', name, start, end: a.end, args: a.args }); i = a.end }
      continue
    }
    if (name === 'caption' || name === 'captionof' || name === 'captionsetup') {
      const a = readArgs(src, starred ? i + 1 : i, name === 'captionof' ? 'mom' : 'om')
      if (a.ok) { add({ type: name, name, start, nameEnd: i, end: a.end, args: a.args }); i = a.end }
      continue
    }
    if (name === 'rowcolors') add({ type: name, name, start, end: i })
    if (name in ALIGN_CMDS) add({ type: 'align', name, start, end: i })
  }
  return root
}

const closed = (n) => n.end >= 0
const within = (n, pred) => { for (let p = n.parent; p; p = p.parent) if (pred(p)) return p; return null }

function documentNode(tree) {
  return tree.children.find((n) => n.type === 'env' && n.name === 'document') ?? null
}

/** Every image, table and drawing that is tracked on the page, in source order. */
export function findObjects(src, tree = parse(src)) {
  const doc = documentNode(tree)
  // A file with a preamble but no \begin{document} yet has nothing on the page.
  if (!doc && /^[^%\n]*\\documentclass/m.test(src)) return []
  const out = []

  const visit = (node, sink, nested) => {
    for (const n of node.children) {
      if (!closed(n) && n !== doc) { if (n.type !== 'image') visit(n, sink, nested); continue }
      if (n.type === 'image') sink.push({ kind: 'image', node: n, wrapper: null, nested })
      else if (n.type === 'env' && UNTRACKED.has(n.name)) continue
      else if (SCALERS.has(n.name) && n.type !== 'image') {
        const inner = []
        visit(n, inner, false)
        const own = inner.filter((o) => !o.nested)
        if (!own.length || own.some(isLong)) continue
        const single = own.length === 1
        sink.push({ kind: single ? own[0].kind : 'group', node: single ? own[0].node : null, wrapper: n, nested })
      } else if (n.type === 'env' && (TABULAR.has(n.name) || LONG.has(n.name))) {
        if (!n.argsOk || (LONG.has(n.name) && within(n, isBox))) continue
        sink.push({ kind: 'table', node: n, wrapper: null, nested })
        const inner = []
        visit(n, inner, true)
        sink.push(...inner.filter((o) => o.kind === 'image'))
      } else if (n.type === 'env' && DRAWING.has(n.name)) {
        if (!/remember picture/.test(n.args?.[0]?.text ?? '')) sink.push({ kind: 'drawing', node: n, wrapper: null, nested })
      } else visit(n, sink, nested)
    }
  }
  visit(doc ?? tree, out, false)

  out.forEach((o) => {
    const outer = o.wrapper ?? o.node
    o.start = outer.start
    o.end = outer.end
    o.outer = outer
    o.unit = unitOf(src, o)
  })
  const shared = new Map()
  for (const o of out) if (!o.nested) shared.set(o.unit, (shared.get(o.unit) ?? 0) + 1)
  return out
    .sort((a, b) => a.start - b.start || b.end - a.end)
    .map((o, index) => ({ ...o, index, siblings: shared.get(o.unit) ?? 1 }))
}

export const isLong = (obj) => LONG.has(obj.node?.name)
const isBox = (p) => p.type === 'env' && (FLOATS.has(p.name) || WRAPS.has(p.name) || PANELS.has(p.name) || p.name === 'textblock*')

export function objectAt(src, start) {
  return findObjects(src).find((o) => o.start === start) ?? null
}

// Settings people put in front of a long table, inside a group: {\\small\\setlength{\\tabcolsep}{4pt} ... }
const SETTING = new RegExp([
  String.raw`\\(?:setlength|addtolength|renewcommand|setcounter)\*?\s*(?:\\[a-zA-Z@]+)?`,
  String.raw`\\(?:${SIZES.join('|')}|fontsize|selectfont|(?:sf|rm|tt)family|bfseries|itshape|centering|raggedright|raggedleft|singlespacing|noindent|par|captionsetup|arrayrulecolor|rowcolors)(?![a-zA-Z@])\*?`,
].map((head) => head + String.raw`(?:\s*(?:\[[^\]]*\]|\{(?:[^{}]|\{[^{}]*\})*\}))*`).concat(String.raw`\\(?:tabcolsep|arrayrulewidth|extrarowheight|LT(?:left|right|pre|post|capwidth))\s*=?\s*-?[\d.]+\s*[a-z]{2}`).join('|'), 'g')

/** The long table inside a group or environment that holds nothing else but settings for it. */
function longIn(src, holder) {
  if (!closed(holder)) return null
  const at = holder.children.findIndex((c) => c.type === 'env')
  const n = holder.children[at]
  if (!n || !closed(n)) return null
  const rest = `${src.slice(holder.bodyStart, n.start)}\n${src.slice(n.end, holder.bodyEnd)}`
  if (rest.replace(/(^|[^\\])%.*$/gm, '$1').replace(SETTING, '').trim()) return null
  if (LONG.has(n.name)) return n
  return n.name in ALIGN_ENVS || SIZES.includes(n.name) ? longIn(src, n) : null
}

/** The chunk of source that should travel with an object: its float, its centering, or just itself. */
function unitOf(src, obj) {
  const n = obj.outer
  if (isLong(obj)) {
    let unit = n
    for (let p = n.parent; p && (p.type === 'group' || p.name in ALIGN_ENVS || SIZES.includes(p.name)) && longIn(src, p) === n; p = p.parent) unit = p
    return unit
  }
  const holder = within(n, (p) => p.type === 'env' && (FLOATS.has(p.name) || WRAPS.has(p.name) || p.name === 'textblock*'))
  if (holder && closed(holder)) return holder
  let unit = n
  for (let p = n.parent; p; p = p.parent) {
    if (!closed(p) || p.type === 'root') break
    const alone = onlyContent(src, p, unit)
    const isAlign = (p.type === 'env' && p.name in ALIGN_ENVS) || (p.type === 'cmd' && p.name === 'centerline')
    if (isAlign && alone) unit = p
    else if (p.type === 'group' && alone) continue
    else break
  }
  return unit
}

/** True when `child` is all there is inside `parent`, apart from alignment commands. */
function onlyContent(src, parent, child) {
  let rest = ''
  let at = parent.bodyStart
  for (const c of parent.children) {
    if (c !== child && c.type !== 'align' && c.type !== 'rowcolors') return false
    rest += src.slice(at, c.start)
    at = c.end
  }
  rest += src.slice(at, parent.bodyEnd)
  return !rest.replace(/%.*$/gm, '').trim()
}

// ---------------------------------------------------------------- column specs

const KNOWN_COLUMNS = { l: 0, c: 0, r: 0, X: 0, S: 0, p: 1, m: 1, b: 1, D: 3 }

/** Split "l|>{\bf}p{3cm}@{}" into tokens; null if it holds anything we do not know. */
export function parseColumns(spec) {
  const tokens = []
  let i = 0
  const group = () => {
    while (/\s/.test(spec[i] ?? '')) i++
    if (spec[i] !== '{') return null
    const e = balanced(spec, i, '{', '}')
    if (e < 0) return null
    const text = spec.slice(i + 1, e - 1)
    i = e
    return text
  }
  while (i < spec.length) {
    const c = spec[i]
    if (/[\s%]/.test(c)) { i = c === '%' ? lineEnd(spec, i) + 1 : i + 1; continue }
    i++
    if (c === '|') { tokens.push({ type: 'rule', text: '|' }); continue }
    if (c === '@' || c === '!') {
      const g = group(); if (g === null) return null
      tokens.push({ type: c === '@' ? 'at' : 'bang', text: `${c}{${g}}` })
      continue
    }
    if (c === '>' || c === '<') {
      const g = group(); if (g === null) return null
      tokens.push({ type: c === '>' ? 'pre' : 'post', body: g, text: `${c}{${g}}` })
      continue
    }
    if (c === '*') {
      const times = Number(group()); const g = group()
      if (!Number.isInteger(times) || times > 60 || g === null) return null
      const inner = parseColumns(g)
      if (!inner) return null
      for (let k = 0; k < times; k++) tokens.push(...inner.map((t) => ({ ...t })))
      continue
    }
    if (!(c in KNOWN_COLUMNS)) return null
    const args = []
    if (c === 'S' && spec[i] === '[') { const e = balanced(spec, i, '[', ']'); if (e < 0) return null; args.push(spec.slice(i, e)); i = e }
    for (let k = 0; k < KNOWN_COLUMNS[c]; k++) { const g = group(); if (g === null) return null; args.push(`{${g}}`) }
    tokens.push({ type: 'col', col: c, width: KNOWN_COLUMNS[c] === 1 ? args[0].slice(1, -1) : null, text: c + args.join('') })
  }
  return tokens
}

const specArg = (table) => table.args[table.args.length - 1]

/** Number of columns whose edges can be measured without disturbing the table, else 0. */
function measurableColumns(table) {
  if (table.name === 'tabulary') return 0
  const pos = table.args[table.args.length - 2]
  if (pos && /t/.test(pos.text)) return 0
  const tokens = parseColumns(specArg(table).text)
  return tokens ? tokens.filter((t) => t.type === 'col').length : 0
}

// ---------------------------------------------------------------- instrumentation

/** An empty row of no height that reports where each column starts and ends. */
const columnMarks = (id, count) => (count ? Array.from({ length: count }, (_, k) => `\\lxC{${id}}{${k}}`).join('&') + '\\cr ' : '')

/** Same document, same line numbers, but each object reports where it lands on the page. */
export function instrument(src, fileIndex) {
  const objects = findObjects(src)
  const inserts = []
  for (const o of objects) {
    const id = `${fileIndex}.${o.index}`
    o.id = id
    if (isLong(o)) {
      o.columns = measurableColumns(o.node)
      inserts.push([specArg(o.node).end, 2, `\\lxT{${id}}${columnMarks(id, o.columns)}`])
      continue
    }
    // Everything here starts a paragraph by itself except the adjustbox environment.
    const open = o.wrapper?.type === 'env' ? '\\lxV' : '\\lxB'
    inserts.push([o.start, 1, `${open}{${id}}`], [o.end, 0, '\\lxE{}'])
    if (o.kind === 'table') {
      o.columns = measurableColumns(o.node)
      if (o.columns) inserts.push([specArg(o.node).end, 2, columnMarks(id, o.columns)])
    }
  }
  inserts.sort((a, b) => a[0] - b[0] || a[1] - b[1])
  let out = ''
  let at = 0
  for (const [pos, , text] of inserts) { out += src.slice(at, pos) + text; at = pos }
  return { text: out + src.slice(at), objects }
}

// ---------------------------------------------------------------- blocks and drop positions

/** Paragraph-level pieces of a file. Things can be dropped before or after each one. */
export function findBlocks(src, tree = parse(src)) {
  const doc = documentNode(tree)
  if (!doc && /^[^%\n]*\\documentclass/m.test(src)) return []
  const blocks = []

  // Inside multicols, where long tables cannot go.
  let narrow = false
  const push = (start, end, kind, name = '') => {
    while (start < end && /\s/.test(src[start])) start++
    while (end > start && /\s/.test(src[end - 1])) end--
    if (start >= end) return
    const text = src.slice(start, end)
    if (kind === 'text') {
      const visible = text.replace(/(^|[^\\])%.*$/gm, '$1').trim()
      if (!visible) return
      if (/^(?:\\[a-zA-Z@]+\*?\s*(?:\[[^\]]*\]|\{[^{}]*\})*\s*)+$/.test(visible)) kind = /\\(input|include|subfile)\b/.test(visible) ? 'include' : 'command'
    }
    blocks.push({ start, end, kind, name, narrow })
  }

  const visit = (container) => {
    const from = container.bodyStart
    const to = container.bodyEnd ?? src.length
    let start = from
    let i = from
    const kids = container.children.filter((n) => closed(n) && n.start >= from)
    let k = 0
    while (i < to) {
      while (k < kids.length && kids[k].start < i) k++
      const n = kids[k]
      if (n && n.start === i) {
        if (n.type === 'env' && TRANSPARENT.has(n.name)) { push(start, i, 'text'); const was = narrow; narrow ||= /^multicols/.test(n.name); visit(n); narrow = was; start = i = n.end; continue }
        if (n.type === 'group' && longIn(src, n)) { push(start, i, 'text'); push(n.start, n.end, 'env', 'longtable'); start = i = n.end; continue }
        if (n.type === 'section') { push(start, i, 'text'); push(n.start, n.end, 'section', n.name); start = i = n.end; continue }
        if (n.type === 'env' && !INLINE_ENVS.has(n.name)) { push(start, i, 'text'); push(n.start, n.end, 'env', n.name); start = i = n.end; continue }
        i = n.end
        continue
      }
      if (src[i] === '%') { i = lineEnd(src, i); continue }
      if (src[i] === '\\') { i += 2; continue }
      if (src[i] === '\n') {
        const m = /^\n[ \t\r]*\n/.exec(src.slice(i, i + 200))
        if (m) { push(start, i, 'text'); start = i = i + m[0].length; continue }
      }
      i++
    }
    push(start, to, 'text')
  }
  visit(doc ?? tree)
  return blocks
}

// ---------------------------------------------------------------- lengths

const UNITS = { pt: 1, bp: 1.00375, cm: 28.45274, mm: 2.845274, in: 72.27, pc: 12 }
const REFS = ['linewidth', 'textwidth', 'columnwidth', 'textheight']

/** TeX length to points, or null when it needs TeX to work it out. */
export function parseLength(expr, ctx) {
  const s = expr.trim()
  let m = /^([\d.]*)\s*\\(linewidth|textwidth|columnwidth|textheight|hsize)$/.exec(s)
  if (m) {
    const ref = ctx[m[2] === 'hsize' ? 'linewidth' : m[2]]
    return ref ? (m[1] ? Number(m[1]) : 1) * ref : null
  }
  m = /^([\d.]+)\s*(pt|bp|cm|mm|in|pc)$/.exec(s)
  return m ? Number(m[1]) * UNITS[m[2]] : null
}

const trim = (n, digits) => String(Number(n.toFixed(digits)))

/** Write a length the way the author already writes them (same unit or same \textwidth-like base). */
export function formatLength(pt, like, ctx) {
  const m = /\\(linewidth|textwidth|columnwidth|textheight)/.exec(like ?? '')
  if (m && ctx[m[1]]) {
    const f = trim(pt / ctx[m[1]], 3)
    return f === '1' ? `\\${m[1]}` : `${f}\\${m[1]}`
  }
  const u = /(pt|bp|cm|mm|in|pc)\s*$/.exec(like ?? '')
  if (u) return trim(pt / UNITS[u[1]], u[1] === 'cm' || u[1] === 'in' ? 2 : 1) + u[1]
  return formatLength(pt, '\\linewidth', ctx)
}

/** Multiply "0.4\\textwidth" or "5cm" by a factor without needing to know how long it is. */
function scaleLength(expr, factor) {
  const m = /^\s*([\d.]*)\s*(\\[a-zA-Z]+|pt|bp|cm|mm|in|pc)\s*$/.exec(expr)
  if (!m || (!m[1] && m[2][0] !== '\\')) return null
  const n = trim((m[1] ? Number(m[1]) : 1) * factor, 3)
  return n === '1' && m[2][0] === '\\' ? m[2] : n + m[2]
}

const cm = (pt) => trim(pt / UNITS.cm, 2) + 'cm'

// ---------------------------------------------------------------- key=value options

function parseOptions(arg) {
  if (!arg) return []
  const out = []
  let depth = 0
  let start = 0
  const text = arg.text
  const flush = (end) => {
    const raw = text.slice(start, end)
    if (raw.trim()) {
      const eq = raw.indexOf('=')
      out.push({ key: (eq < 0 ? raw : raw.slice(0, eq)).trim(), value: eq < 0 ? null : raw.slice(eq + 1).trim() })
    }
    start = end + 1
  }
  for (let i = 0; i < text.length; i++) {
    if (text[i] === '{') depth++
    else if (text[i] === '}') depth--
    else if (text[i] === ',' && depth === 0) flush(i)
  }
  flush(text.length)
  return out
}

const writeOptions = (opts) => opts.map((o) => (o.value === null ? o.key : `${o.key}=${o.value}`)).join(', ').replace(/, /g, ',')

const SIZE_KEYS = new Set(['width', 'height', 'totalheight', 'scale', 'keepaspectratio'])

// ---------------------------------------------------------------- applying edits

export function applyEdits(src, edits) {
  const sorted = edits.map((e, i) => ({ ...e, i })).sort((a, b) => a.from - b.from || a.to - b.to || a.i - b.i)
  let out = ''
  let at = 0
  for (const e of sorted) {
    if (e.from < at) throw new Error('Overlapping edits')
    out += src.slice(at, e.from) + e.insert
    at = e.to
  }
  return out + src.slice(at)
}

// ---------------------------------------------------------------- resizing

/** How an object responds to a corner drag. */
export function resizeMode(obj) {
  if (isLong(obj)) return /extracolsep/.test(specArg(obj.node).text) || !parseColumns(specArg(obj.node).text)?.some((t) => t.type === 'col' && canResizeColumn(t)) ? 'none' : 'reflow'
  if (!obj.wrapper && obj.kind === 'table' && /^tabular[x*y]$/.test(obj.node.name)) return 'reflow'
  return 'scale'
}

export function canStretch(obj) {
  return obj.kind === 'image' && !obj.wrapper && !parseOptions(obj.node.args[0]).some((o) => o.key === 'angle')
}

const PANELS = new Set(['minipage', 'subfigure', 'subtable'])
const FILLS = /^(1(\.0*)?)?\\(linewidth|columnwidth|textwidth|hsize)$/

/** The minipage or subfigure that holds just this object, if there is one. */
function panelOf(obj) {
  const p = within(obj.outer, (n) => n === obj.unit || (n.type === 'env' && PANELS.has(n.name)))
  if (!p || p.type !== 'env' || !PANELS.has(p.name) || !closed(p)) return null
  const count = (n) => n.children.reduce((sum, c) => sum + (c === obj.outer || c.type === 'image' || (c.type === 'env' && (TABULAR.has(c.name) || DRAWING.has(c.name))) ? 1 : count(c)), 0)
  return count(p) === 1 ? p : null
}
export const inPanel = (obj) => Boolean(within(obj.outer, (n) => n.type === 'env' && PANELS.has(n.name)))

const fillsBox = (obj) => {
  if (obj.wrapper) return /^resizebox/.test(obj.wrapper.name) && FILLS.test(obj.wrapper.args[0].text.trim())
  if (obj.kind === 'image') return parseOptions(obj.node.args[0]).some((o) => o.key === 'width' && FILLS.test(o.value ?? ''))
  return resizeMode(obj) === 'reflow' && FILLS.test(obj.node.args[0].text.trim())
}

/** The width that counts as 100% when showing an object's size. */
export function resizeBase(obj, ctx) {
  const c = carrierArg(obj)
  if (!c) return ctx.linewidth
  const share = /^\s*([\d.]*)\s*\\\w+\s*$/.exec(c.text)
  return share ? ctx.linewidth / (share[1] ? Number(share[1]) : 1) : ctx.outer?.columnwidth || ctx.linewidth
}

/** Some boxes fix the width of what is in them; for those, a resize must change the box. */
function carrierArg(obj) {
  const panel = panelOf(obj)
  if (panel && fillsBox(obj)) return panel.args.at(-1)
  const u = obj.unit
  if (u.type !== 'env' || obj.siblings > 1) return null
  if (WRAPS.has(u.name)) return u.args[3]
  if (u.name === 'textblock*') return u.args[0]
  return null
}

/**
 * Edits that make an object `width` points wide on the page.
 * ctx holds measured lengths: { width, height, linewidth, textwidth, columnwidth, textheight },
 * and the page's own values of the last four in ctx.outer.
 * Pass `height` too to stretch an image out of proportion.
 */
export function resizeEdits(src, obj, { width, height }, ctx) {
  const edits = []
  const carrier = carrierArg(obj)
  if (carrier && !height) {
    edits.push({ from: carrier.from, to: carrier.to, insert: scaleLength(carrier.text, width / ctx.width) ?? cm(width) })
    edits.push(...fillEdits(src, obj, ctx))
    return edits
  }
  return sizeEdits(src, obj, { width, height }, ctx)
}

/** Edits that make an object exactly as wide as the box that holds it. */
function fillEdits(src, obj, ctx) {
  if (obj.kind === 'image' && !obj.wrapper) {
    const opts = parseOptions(obj.node.args[0])
    if (opts.some((o) => o.key === 'width' && /^(1(\.0*)?)?\\(linewidth|columnwidth)$/.test(o.value ?? '')) && !opts.some((o) => o.key === 'height')) return []
    const rest = opts.filter((o) => !SIZE_KEYS.has(o.key))
    return [writeImageOptions(obj.node, [{ key: 'width', value: '\\linewidth' }, ...rest])]
  }
  const w = obj.wrapper
  if (w && /^resizebox/.test(w.name)) {
    const [a, b] = w.args
    if (a.text.trim() === '\\linewidth' && b.text.trim() === '!') return []
    return [{ from: a.from, to: a.to, insert: '\\linewidth' }, { from: b.from, to: b.to, insert: '!' }]
  }
  if (!w && resizeMode(obj) === 'reflow') {
    const a = obj.node.args[0]
    return [{ from: a.from, to: a.to, insert: '\\linewidth' }]
  }
  return sizeEdits(src, obj, { width: ctx.linewidth, exact: '\\linewidth' }, ctx)
}

function writeImageOptions(node, opts) {
  const text = writeOptions(opts)
  const arg = node.args[0]
  if (arg) return text ? { from: arg.from, to: arg.to, insert: text } : { from: arg.start, to: arg.end, insert: '' }
  return { from: node.args[1].start, to: node.args[1].start, insert: text ? `[${text}]` : '' }
}

function sizeEdits(src, obj, { width, height, exact }, ctx) {
  const factor = width / ctx.width
  const scaled = (value) => {
    const now = parseLength(value, ctx)
    return now === null ? null : formatLength(now * factor, value, ctx)
  }
  const asWidth = (like) => exact ?? formatLength(width, like, ctx)

  if (obj.kind === 'image' && !obj.wrapper) {
    let opts = parseOptions(obj.node.args[0])
    const has = (k) => opts.find((o) => o.key === k)
    if (height) {
      const like = has('width')?.value
      const rest = opts.filter((o) => !SIZE_KEYS.has(o.key))
      opts = [{ key: 'width', value: formatLength(width, like, ctx) }, { key: 'height', value: formatHeight(height, has('height')?.value, ctx) }, ...rest]
    } else if (has('width') || has('height') || has('totalheight') || has('scale')) {
      opts = opts.map((o) => {
        if (o.key === 'scale') return { ...o, value: trim(Number(o.value) * factor, 3) }
        if (o.key === 'width') return { ...o, value: scaled(o.value) ?? asWidth('\\linewidth') }
        if (o.key === 'height' || o.key === 'totalheight') return { ...o, value: scaled(o.value) ?? cm(ctx.height * factor) }
        return o
      })
    } else if (has('angle')) opts = [{ key: 'scale', value: trim(factor, 3) }, ...opts]
    else opts = [{ key: 'width', value: asWidth('\\linewidth') }, ...opts]
    return [writeImageOptions(obj.node, opts)]
  }

  const w = obj.wrapper
  if (w && /^resizebox/.test(w.name)) {
    const [a, b] = w.args
    const edits = []
    if (a.text.trim() !== '!') edits.push({ from: a.from, to: a.to, insert: scaled(a.text) ?? asWidth('\\linewidth') })
    if (b.text.trim() !== '!') edits.push({ from: b.from, to: b.to, insert: scaled(b.text) ?? cm(ctx.height * factor) })
    return edits
  }
  if (w && w.name === 'scalebox' && Number(w.args[0].text) > 0) {
    const [a, b] = w.args
    const edits = [{ from: a.from, to: a.to, insert: trim(Number(a.text) * factor, 3) }]
    if (b) edits.push({ from: b.from, to: b.to, insert: trim(Number(b.text) * factor, 3) })
    return edits
  }
  if (w && w.name === 'adjustbox') {
    const a = w.args[0]
    const opts = parseOptions(a)
    const kept = opts.filter((o) => !/^(max |min )?(width|height|totalheight|size)$|^scale$|^keepaspectratio$/.test(o.key))
    const like = opts.find((o) => /width$/.test(o.key))?.value
    return [{ from: a.from, to: a.to, insert: writeOptions([{ key: 'width', value: asWidth(like) }, ...kept]) }]
  }
  if (!w && resizeMode(obj) === 'reflow') {
    const a = obj.node.args[0]
    return [{ from: a.from, to: a.to, insert: scaled(a.text) ?? asWidth('\\linewidth') }]
  }
  // Nothing scales it yet: wrap it.
  const indent = indentOf(src, obj.start)
  return [
    { from: obj.start, to: obj.start, insert: `\\resizebox{${asWidth('\\linewidth')}}{!}{%\n${indent}` },
    { from: obj.end, to: obj.end, insert: `%\n${indent}}` },
  ]
}

function formatHeight(pt, like, ctx) {
  return like && !/\\(line|text|column)width/.test(like) ? formatLength(pt, like, ctx) : cm(pt)
}

/** Edits that drop any scaling, back to the size the content asks for. */
export function naturalSizeEdits(src, obj) {
  if (obj.kind === 'image' && !obj.wrapper) {
    const opts = parseOptions(obj.node.args[0])
    if (!opts.some((o) => SIZE_KEYS.has(o.key))) return []
    return [writeImageOptions(obj.node, opts.filter((o) => !SIZE_KEYS.has(o.key)))]
  }
  const w = obj.wrapper
  if (!w || !/^(resizebox\*?|scalebox)$/.test(w.name)) return []
  let from = w.bodyStart
  let to = w.bodyEnd
  const lead = /^%?[ \t]*\n?[ \t]*/.exec(src.slice(from, to))[0]
  const tail = /%?[ \t]*\n?[ \t]*$/.exec(src.slice(from + lead.length, to))[0]
  return [{ from: w.start, to: from + lead.length, insert: '' }, { from: to - tail.length, to: w.end, insert: '' }]
}

/**
 * Edits that set the text width of one column, keeping how the column is aligned.
 * `delta` is how much wider the whole table gets, for tables inside a fixed-width box.
 */
export function columnEdits(src, obj, index, width, ctx, delta = 0) {
  const arg = specArg(obj.node)
  const tokens = parseColumns(arg.text)
  const at = tokens.reduce((found, t, i) => (t.type === 'col' ? [...found, i] : found), [])[index]
  const token = tokens[at]
  if (!token || !canResizeColumn(token)) return { edits: [], packages: [] }
  const packages = setColumn(tokens, at, width, ctx)
  const edits = [{ from: arg.from, to: arg.to, insert: tokens.map((t) => t.text).join('') }]
  const carrier = carrierArg(obj)
  if (carrier && delta && !obj.wrapper) edits.push({ from: carrier.from, to: carrier.to, insert: scaleLength(carrier.text, (ctx.width + delta + 0.3) / ctx.width) ?? cm(ctx.width + delta + 0.3) })
  return { edits, packages }
}

/** Give the column at tokens[at] a text width, keeping how it is aligned. Returns the packages that needs. */
function setColumn(tokens, at, width, ctx) {
  const token = tokens[at]
  const text = Math.max(width, 6)
  if (token.width !== null) {
    const like = parseLength(token.width, ctx) === null ? '1cm' : token.width
    token.text = `${token.col}{${formatLength(text, like, ctx)}}`
    return []
  }
  const align = { l: '\\raggedright', c: '\\centering', r: '\\raggedleft' }[token.col]
  token.text = `p{${cm(text)}}`
  if (!align) return []
  const pre = tokens[at - 1]
  if (pre?.type === 'pre') { pre.body = `${align}\\arraybackslash${/^[a-zA-Z]/.test(pre.body) ? ' ' : ''}${pre.body}`; pre.text = `>{${pre.body}}` }
  else token.text = `>{${align}\\arraybackslash}${token.text}`
  return ['array']
}

const LEAST = 12 // points a column keeps when a table is squeezed

/** The narrowest a long table can be dragged. */
export function leastWidth(columns, width) {
  return columns.reduce((w, c) => (c.resizable ? w - Math.max(0, c.width - LEAST) : w), width)
}

/**
 * Edits that make a long table `width` points wide by changing its columns; the text re-wraps.
 * `columns` are the measured ones: { width, resizable }. Also returns the new column widths.
 */
export function reflowEdits(obj, width, columns, ctx) {
  const arg = specArg(obj.node)
  const tokens = parseColumns(arg.text)
  const cols = tokens?.flatMap((t, at) => (t.type === 'col' ? [{ at, set: t.width !== null }] : [])).map((c, i) => ({ ...c, i, now: columns?.[i]?.width, free: columns?.[i]?.resizable }))
  const free = cols?.filter((c) => c.free) ?? []
  if (!free.length) return { edits: [], packages: [], widths: [] }
  const grow = width - ctx.width
  const sum = (list) => list.reduce((n, c) => n + c.now, 0)
  // Columns that already have a set width take up the change, so that numbers and
  // short labels stay as they are, unless that would leave no room for the text.
  const set = free.filter((c) => c.set)
  const share = set.length && sum(set) + grow >= Math.min(sum(set), set.length * 42) ? set : free
  const widths = cols.map((c) => c.now)
  const packages = []
  // Squeeze in proportion; a column that reaches its least width leaves the rest to the others.
  let open = share
  let room = sum(share) + grow
  for (let again = true; again && open.length;) {
    again = false
    const factor = room / sum(open)
    for (const c of open) if (c.now * factor < LEAST) { widths[c.i] = LEAST; room -= LEAST; open = open.filter((o) => o !== c); again = true; break }
    if (!again) for (const c of open) widths[c.i] = c.now * factor
  }
  for (const c of share) packages.push(...setColumn(tokens, c.at, widths[c.i], ctx))
  return { edits: [{ from: arg.from, to: arg.to, insert: tokens.map((t) => t.text).join('') }], packages, widths }
}

/** Where the text size of a long table is set: { node, name, from, to }, if it is. */
function sizeOf(src, obj) {
  for (let p = obj.outer; p !== obj.unit;) {
    p = p.parent
    if (SIZES.includes(p.name)) return { node: p, name: p.name }
    const m = p.type === 'group' && new RegExp(`\\\\(?:(${SIZES.join('|')})(?![a-zA-Z@])|fontsize\\s*\\{[^}]*\\}\\s*\\{[^}]*\\}\\s*\\\\selectfont)`).exec(src.slice(p.bodyStart, obj.outer.start).replace(/%.*$/gm, (x) => ' '.repeat(x.length)))
    if (m) return { node: p, name: m[1] ?? 'normalsize', from: p.bodyStart + m.index, to: p.bodyStart + m.index + m[0].length }
  }
  return null
}

const NORMAL = SIZES.indexOf('normalsize')
/** How many steps larger (+) or smaller (-) than the text around it a long table is set. */
export const textStep = (src, obj) => { const s = sizeOf(src, obj); return s ? SIZES.indexOf(s.name) - NORMAL : 0 }

/** Edits that set a long table's text one or more sizes larger or smaller than the text around it. */
export function textStepEdits(src, obj, step) {
  const name = SIZES[NORMAL + step]
  const u = obj.unit
  const now = sizeOf(src, obj)
  if (!name || name === (now?.name ?? 'normalsize')) return []
  if (now && !now.to) {
    const { node: n } = now
    return [{ from: n.start, to: n.start + `\\begin{${n.name}}`.length, insert: `\\begin{${name}}` }, { from: n.end - `\\end{${n.name}}`.length, to: n.end, insert: `\\end{${name}}` }]
  }
  if (now && step === 0 && !src.slice(now.node.bodyStart, now.from).trim()) {
    // A group that is only there for the size can go.
    const lead = /^\s*/.exec(src.slice(now.to, now.node.bodyEnd))[0].length
    if (now.to + lead === obj.outer.start && !src.slice(obj.outer.end, now.node.bodyEnd).trim()) {
      return [{ from: now.node.start, to: obj.outer.start, insert: '' }, { from: obj.outer.end, to: now.node.end, insert: '' }]
    }
  }
  if (now) return [{ from: now.from, to: now.to, insert: `\\${name}` }]
  if (u.type === 'group') return [{ from: u.bodyStart, to: u.bodyStart, insert: `\\${name}${/^[a-zA-Z@]/.test(src.slice(u.bodyStart)) ? ' ' : ''}` }]
  return [{ from: u.start, to: u.start, insert: `{\\${name}\n` }, { from: u.end, to: u.end, insert: '\n}' }]
}

const canResizeColumn = (t) => 'lcrXpmb'.includes(t.col)

/** For each column: can it be resized, and how much of its measured width is padding rather than text. */
export function columnInfo(obj, tabcolsep) {
  const tokens = parseColumns(specArg(obj.node).text)
  if (!tokens) return []
  const out = []
  let suppressed = false
  let rules = 0
  tokens.forEach((t) => {
    if (t.type === 'at') { suppressed = true; if (out.length) out.at(-1).padding -= out.at(-1).right; if (out.length) out.at(-1).right = 0 }
    else if (t.type === 'rule') { if (out.length) out.at(-1).padding += 0.4; else rules += 0.4 }
    else if (t.type === 'col') {
      const left = suppressed ? 0 : tabcolsep
      out.push({ resizable: canResizeColumn(t), padding: left + tabcolsep + rules, right: tabcolsep })
      suppressed = false
      rules = 0
    }
  })
  return out.map(({ resizable, padding }) => ({ resizable, padding }))
}

// ---------------------------------------------------------------- packages

export const isBeamer = (main) => /^[^%\n]*\\documentclass(\[[^\]]*\])?\{beamer\}/m.test(main)

/** Edits to the main file that load whatever packages are missing. `sources` is every file to look in. */
export function packageEdits(main, packages, sources = [main]) {
  const missing = [...new Set(packages)].filter((p) => {
    const name = p.replace(/^\[.*?\]/, '')
    const re = new RegExp(`^[^%\\n]*\\\\(?:usepackage|RequirePackage)\\s*(?:\\[[^\\]]*\\])?\\s*\\{[^}]*(?<![\\w-])${name}(?![\\w-])[^}]*\\}`, 'm')
    return !sources.some((s) => re.test(s))
  })
  if (!missing.length) return []
  const tree = /^[^%\n]*\\documentclass/m.exec(main)
  if (!tree) return []
  const cls = main.indexOf('\\documentclass', tree.index)
  const a = readArgs(main, cls + '\\documentclass'.length, 'om')
  const at = lineEnd(main, a.end)
  return [{ from: at, to: at, insert: missing.map((p) => { const m = /^(\[.*?\])?(.*)$/.exec(p); return `\n\\usepackage${m[1] ?? ''}{${m[2]}}` }).join('') }]
}

// ---------------------------------------------------------------- placement

/** Where an object currently sits: in the text, wrapped by it, or fixed on the page. */
export function placementOf(obj) {
  const u = obj.unit
  if (isLong(obj)) return { mode: 'flow', align: { l: 'left', r: 'right' }[obj.node.args[0]?.text.trim()] ?? 'center' }
  if (u.type === 'env' && WRAPS.has(u.name)) return { mode: 'wrap', side: /^[lLiI]/.test(u.args[1]?.text ?? 'r') ? 'left' : 'right' }
  if (u.type === 'env' && u.name === 'textblock*') return { mode: 'free' }
  if (u.type === 'env' && FLOATS.has(u.name)) {
    const inner = alignerIn(obj)
    return { mode: 'flow', align: inner?.align ?? 'left', float: !/H/.test(u.args[0]?.text ?? '') }
  }
  if (u.type === 'env' && u.name in ALIGN_ENVS) return { mode: 'flow', align: ALIGN_ENVS[u.name] }
  if (u.name === 'centerline') return { mode: 'flow', align: 'center' }
  return { mode: 'flow', align: 'left', inline: true }
}

/** The environment or command that aligns an object inside its float. */
function alignerIn(obj) {
  if (obj.unit === obj.outer) return null
  const env = within(obj.outer, (p) => p === obj.unit || (p.type === 'env' && p.name in ALIGN_ENVS))
  if (env && env !== obj.unit) return { env, align: ALIGN_ENVS[env.name] }
  const cmd = obj.unit.children?.find((n) => n.type === 'align')
  return cmd ? { cmd, align: ALIGN_CMDS[cmd.name] } : null
}

const isTableUnit = (obj) => /table/.test(obj.unit.name) || (obj.unit.type !== 'env' ? obj.kind === 'table' : !FLOATS.has(obj.unit.name) && !WRAPS.has(obj.unit.name) && captionKind(obj.unit, obj.kind) === 'table')

function captionKind(unit, kind) {
  const c = unit.children?.find((n) => n.type === 'captionof')
  return c ? c.args[0].text.trim() : kind === 'table' ? 'table' : 'figure'
}

function indentOf(src, pos) {
  const ls = src.lastIndexOf('\n', pos - 1) + 1
  return /^[ \t]*/.exec(src.slice(ls, pos))[0]
}

/**
 * Rewrite an object's unit for a new placement. Returns the new text for the
 * unit plus the packages it needs.
 * place: { mode:'flow', align, pin } | { mode:'wrap', side } | { mode:'free', x, y }  (x, y in points from the page's top left)
 */
export function restyle(src, obj, place, ctx) {
  const u = obj.unit
  const now = placementOf(obj)
  const packages = []
  const edits = []
  const rel = (e) => ({ ...e, from: e.from - u.start, to: e.to - u.start })
  const done = () => ({ text: applyEdits(src.slice(u.start, u.end), edits.map(rel)), packages })

  if (isLong(obj)) {
    // They can only sit between paragraphs, and align themselves through their first argument.
    const [a, spec] = obj.node.args
    const now = a ? placementOf(obj).align : ctx.align ?? 'center'
    // Without an argument it follows \LTleft, which may say something else where it is going.
    const depends = !a && resizeMode(obj) !== 'none' && src.includes('\\LTleft')
    if (place.align && (place.align !== now || depends)) edits.push(a ? { from: a.from, to: a.to, insert: place.align[0] } : { from: spec.start, to: spec.start, insert: `[${place.align[0]}]` })
    return done()
  }

  const isEnv = u.type === 'env'
  const isFloat = isEnv && FLOATS.has(u.name)
  const isWrap = isEnv && WRAPS.has(u.name)
  const isFree = isEnv && u.name === 'textblock*'
  const holder = isFloat || isWrap || isFree
  const kind = isTableUnit(obj) ? 'table' : 'figure'
  const captions = holder ? u.children.filter((n) => n.type === 'caption' || n.type === 'captionof') : []
  const setup = holder ? u.children.find((n) => n.type === 'captionsetup' && /justification=/.test(n.args[1]?.text ?? '')) : null
  const starred = isFloat && u.name.endsWith('*')
  const ind = '  '

  const setCaptions = (free) => {
    for (const c of captions) {
      if (free && c.type === 'caption') { edits.push({ from: c.start, to: c.nameEnd, insert: `\\captionof{${kind}}` }); packages.push('capt-of') }
      if (!free && c.type === 'captionof') edits.push({ from: c.start, to: c.args[0].end, insert: '\\caption' })
    }
  }
  const dropLine = (n) => {
    const m = /^[ \t]*\n?[ \t]*/.exec(src.slice(n.end))[0]
    edits.push({ from: n.start, to: n.end + (m.includes('\n') ? m.length : 0), insert: '' })
  }
  const setAlign = (align, after) => {
    const a = alignerIn(obj)
    const wantSetup = captions.length > 0 && align !== 'center'
    const setupText = `\\captionsetup{justification=${align === 'right' ? 'raggedleft' : 'raggedright'},singlelinecheck=off}`
    if (setup) {
      if (wantSetup) edits.push({ from: setup.start, to: setup.end, insert: setupText })
      else dropLine(setup)
    }
    const extra = wantSetup && !setup ? `\n${indentOf(src, captions[0].start) || ind}${setupText}` : ''
    if (wantSetup) packages.push('caption')
    if (a?.env) {
      if (a.align !== align) {
        const name = ENV_FOR[align]
        edits.push({ from: a.env.start, to: a.env.start + `\\begin{${a.env.name}}`.length, insert: `\\begin{${name}}` })
        edits.push({ from: a.env.bodyEnd, to: a.env.end, insert: `\\end{${name}}` })
      }
      if (extra) edits.push({ from: after, to: after, insert: extra })
    } else if (a?.cmd) edits.push({ from: a.cmd.start, to: a.cmd.end, insert: CMD_FOR[align] + extra })
    else edits.push({ from: after, to: after, insert: `\n${ind}${CMD_FOR[align]}${extra}${/^\s*\n/.test(src.slice(after)) ? '' : '\n' + ind}` })
  }
  const swapEnv = (begin, end) => {
    edits.push({ from: u.start, to: u.bodyStart, insert: begin })
    edits.push({ from: u.bodyEnd, to: u.end, insert: end })
  }

  // How wide the new box should be, written in the units already in use.
  const boxWidth = () => {
    if (isWrap) return u.args[3].text
    if (isFree) return u.args[0].text
    const natural = obj.kind !== 'image' && !obj.wrapper && resizeMode(obj) !== 'reflow'
    if (natural) return cm(ctx.width + 0.3)
    return formatLength(ctx.width, '\\textwidth', ctx.outer ?? ctx)
  }
  const single = obj.siblings < 2
  const fill = () => {
    if (!single || isWrap || isFree) return
    if (obj.kind !== 'image' && !obj.wrapper && resizeMode(obj) !== 'reflow') return
    edits.push(...fillEdits(src, obj, ctx))
  }
  // Leaving a fixed-width box: the object takes over the box's width.
  const unfill = () => {
    if (!(isWrap || isFree) || !single) return
    const w = (isWrap ? u.args[3] : u.args[0]).text.trim()
    if (obj.kind === 'image' && !obj.wrapper) {
      edits.push(writeImageOptions(obj.node, parseOptions(obj.node.args[0]).map((o) => (o.key === 'width' && /\\(linewidth|columnwidth)$/.test(o.value ?? '') ? { ...o, value: w } : o))))
    } else if (obj.wrapper && /^resizebox/.test(obj.wrapper.name) && /\\(linewidth|columnwidth)$/.test(obj.wrapper.args[0].text)) {
      edits.push({ from: obj.wrapper.args[0].from, to: obj.wrapper.args[0].to, insert: w })
    } else if (!obj.wrapper && resizeMode(obj) === 'reflow') edits.push({ from: obj.node.args[0].from, to: obj.node.args[0].to, insert: w })
  }
  const body = () => {
    if (isEnv && u.name in ALIGN_ENVS) return src.slice(u.bodyStart, u.bodyEnd).trim()
    if (u.type === 'cmd' && u.name === 'centerline') return src.slice(u.bodyStart, u.bodyEnd).trim()
    return src.slice(u.start, u.end)
  }
  // Re-home a unit that has no float around it inside `begin ... end`.
  const rebuild = (begin, end) => {
    const inner = body()
    const base = src.indexOf(inner, u.start)
    const sub = edits.splice(0).map((e) => ({ ...e, from: e.from - base, to: e.to - base }))
    return { text: `${begin}\n${ind}${applyEdits(inner, sub)}\n${end}`, packages }
  }

  if (place.mode === 'flow') {
    const align = place.align ?? now.align ?? 'center'
    if (isFloat) {
      if (place.pin && !starred && !ctx.beamer) {
        packages.push('float')
        const a = u.args[0]
        if (!a) edits.push({ from: u.bodyStart, to: u.bodyStart, insert: '[H]' })
        else if (a.text.trim() !== 'H') edits.push({ from: a.from, to: a.to, insert: 'H' })
      } else if (place.pin === false && u.args[0]?.text.trim() === 'H') edits.push({ from: u.args[0].from, to: u.args[0].to, insert: 'htbp' })
      if (align !== now.align) setAlign(align, u.bodyStart)
      return done()
    }
    if (isWrap || isFree) {
      unfill()
      if (captions.length || isWrap) {
        if (!ctx.beamer) packages.push('float')
        swapEnv(ctx.beamer ? `\\begin{${kind}}` : `\\begin{${kind}}[H]`, `\\end{${kind}}`)
        setCaptions(false)
        if (align !== alignerIn(obj)?.align) setAlign(align, u.bodyStart)
        return done()
      }
      const a = alignerIn(obj)
      if (a?.cmd) dropLine(a.cmd)
      swapEnv(`\\begin{${ENV_FOR[align]}}`, `\\end{${ENV_FOR[align]}}`)
      return done()
    }
    if (isEnv && u.name in ALIGN_ENVS && ALIGN_ENVS[u.name] === align) return done()
    return rebuild(`\\begin{${ENV_FOR[align]}}`, `\\end{${ENV_FOR[align]}}`)
  }

  if (place.mode === 'wrap') {
    packages.push('wrapfig')
    const side = place.side === 'left' ? 'l' : 'r'
    if (isWrap) {
      if (u.args[1].text.trim() !== side) edits.push({ from: u.args[1].from, to: u.args[1].to, insert: side })
      return done()
    }
    const begin = `\\begin{wrap${kind}}{${side}}{${boxWidth()}}`
    const end = `\\end{wrap${kind}}`
    fill()
    if (!holder) return rebuild(`${begin}\n${ind}\\centering`, end)
    swapEnv(begin, end)
    setCaptions(false)
    if (alignerIn(obj)?.align !== 'center') setAlign('center', u.bodyStart)
    return done()
  }

  // free
  packages.push('[absolute,overlay]textpos')
  const at = `(${cm(place.x)},${cm(place.y)})`
  if (isFree) {
    edits.push({ from: u.args[1].start, to: u.args[1].end, insert: at })
    return done()
  }
  const begin = `\\begin{textblock*}{${boxWidth()}}${at}`
  fill()
  if (!holder) return rebuild(`${begin}\n${ind}\\centering`, '\\end{textblock*}')
  swapEnv(begin, '\\end{textblock*}')
  setCaptions(true)
  if (alignerIn(obj)?.align !== 'center') setAlign('center', u.bodyStart)
  return done()
}

/** Position of a freely placed unit, in points. */
export function freePosition(obj) {
  const m = /^\s*([-\d.]+)\s*(\w+)\s*,\s*([-\d.]+)\s*(\w+)\s*$/.exec(obj.unit.args?.[1]?.text ?? '')
  return m && UNITS[m[2]] && UNITS[m[4]] ? { x: m[1] * UNITS[m[2]], y: m[3] * UNITS[m[4]] } : null
}

// ---------------------------------------------------------------- moving text around

/** Grow a range to swallow its whole lines and one of the blank lines around it. */
export function cutRange(src, start, end) {
  const ls = src.lastIndexOf('\n', start - 1) + 1
  const le = lineEnd(src, end)
  const ownLines = !src.slice(ls, start).trim() && !src.slice(end, le).trim()
  if (!ownLines) {
    if (/[ \t]/.test(src[start - 1] ?? '') && /[ \t]/.test(src[end] ?? '')) end++
    return { from: start, to: end }
  }
  let from = ls
  let to = Math.min(le + 1, src.length)
  const blankBefore = from === 0 || /\n[ \t]*\n$/.test(src.slice(Math.max(0, from - 100), from))
  if (blankBefore) { const m = /^(?:[ \t]*\n)+/.exec(src.slice(to)); if (m) to += m[0].length }
  return { from, to }
}

/** Text to insert at `pos` so that `text` stands as its own paragraph. */
export function asBlock(src, pos, text) {
  const before = src.slice(0, pos)
  const after = src.slice(pos)
  const lead = !before.trim() ? '' : /\n[ \t]*\n[ \t]*$/.test(before) ? '' : /\n[ \t]*$/.test(before) ? '\n' : '\n\n'
  const tail = !after.trim() ? '\n' : /^[ \t]*\n[ \t]*\n/.test(after) ? '' : /^[ \t]*\n/.test(after) ? '\n' : '\n\n'
  return lead + text + tail
}

/**
 * Move and/or restyle an object. `target` is { file, offset } of a block edge, or null to stay put.
 * Returns { edits: { file: [...] }, select: { file, offset } }, offsets being in the original text,
 * except select.offset which is in the new text of that file.
 */
export function placeEdits(files, main, { file, start }, place, target, ctx) {
  const src = files[file]
  const obj = objectAt(src, start)
  if (!obj) return null
  const full = { ...ctx, beamer: isBeamer(files[main]) }
  const { text, packages } = restyle(src, obj, place, full)
  const u = obj.unit
  const edits = {}
  const add = (f, ...list) => { (edits[f] ??= []).push(...list) }
  const cut = cutRange(src, u.start, u.end)

  const stay = !target || (target.file === file && target.offset >= cut.from && target.offset <= cut.to)
  if (stay) {
    if (text !== src.slice(u.start, u.end)) add(file, { from: u.start, to: u.end, insert: text })
  } else {
    add(file, { from: cut.from, to: cut.to, insert: '' })
    add(target.file, { from: target.offset, to: target.offset, insert: asBlock(files[target.file], target.offset, text) })
  }
  const extra = packageEdits(files[main], packages, Object.values(files))
  if (extra.length) add(main, ...extra)
  return { edits, stay }
}

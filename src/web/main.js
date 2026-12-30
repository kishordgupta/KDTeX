import { Transaction } from '@codemirror/state'
import { undo, redo, undoDepth, redoDepth, isolateHistory } from '@codemirror/commands'
import { setDiagnostics } from '@codemirror/lint'
import { $, h, icon, toast, menu, closeMenu, ask } from './ui.js'
import { api } from './api.js'
import { Editor } from './editor.js'
import { Preview } from './preview.js'
import { Objects } from './objects.js'
import * as latex from '../lib/latex.js'

const TEXT = /\.(tex|ltx|bib|sty|cls|bst|txt|md|csv|tsv|dat|tikz|json|def|cfg)$/i
const IMAGE = /\.(png|jpe?g|pdf|eps)$/i
const PT = 72.27 / 72

let project = null // { name, main, files }
const docs = new Map() // path -> { state, dirty, since, next, top }
let active = null
let result = null
// The storage names keep the app's first name, so projects made before it was renamed are still found.
const store = { get: (k) => { try { return localStorage.getItem(`galley.${k}`) } catch { return null } }, set: (k, v) => { try { localStorage.setItem(`galley.${k}`, v) } catch { /* private mode */ } } }
const fail = (e) => toast(e.message, 7000)

// ---------------------------------------------------------------- documents

const editor = new Editor($('#editor'), {
  onChange: (changes) => changed(active, changes),
  info: (what) => {
    const all = [...docs.keys()].map(text).join('\n')
    const match = (re) => [...new Set([...all.matchAll(re)].map((m) => m[1]))]
    const files = project.files.filter((f) => !f.dir).map((f) => f.path)
    return {
      labels: () => match(/\\label\{([^}]+)\}/g), cites: () => match(/^\s*@\w+\{([^,\s]+),/gm).concat(match(/\\bibitem(?:\[[^\]]*\])?\{([^}]+)\}/g)),
      images: () => files.filter((f) => IMAGE.test(f)), tex: () => files.filter((f) => /\.tex$/.test(f)).map((f) => f.replace(/\.tex$/, '')), bibs: () => files.filter((f) => /\.bib$/.test(f)),
    }[what]()
  },
  keys: [
    { key: 'Mod-z', run: () => step(undo), preventDefault: true },
    { key: 'Mod-Shift-z', run: () => step(redo), preventDefault: true },
    { key: 'Mod-y', run: () => step(redo), preventDefault: true },
    { key: 'Mod-s', run: () => (build(), true), preventDefault: true },
    { key: 'Mod-Enter', run: () => (build(), true) },
    { key: 'Mod-b', run: () => editor.wrap('\\textbf{', '}') },
    { key: 'Mod-i', run: () => editor.wrap('\\emph{', '}') },
    { key: 'Mod-j', run: () => (findInPdf(), true) },
  ],
})

const stateOf = (path) => (path === active ? editor.view.state : docs.get(path)?.state)
const text = (path) => stateOf(path)?.doc.toString() ?? ''
const texts = () => Object.fromEntries([...docs.keys()].filter((p) => /\.(tex|ltx|sty|cls)$/i.test(p)).map((p) => [p, text(p)]))

function changed(path, changes) {
  const d = docs.get(path)
  if (!d) return
  d.dirty = true
  d.since = d.since ? d.since.compose(changes) : changes
  d.next = d.next ? d.next.compose(changes) : changes
  later()
}

/** Change files as one undo step each. edits: { path: [{from, to, insert}] } */
function apply(edits) {
  const mapped = {}
  for (const [path, changes] of Object.entries(edits)) {
    if (!docs.has(path)) continue
    const spec = { changes, annotations: [isolateHistory.of('full'), Transaction.userEvent.of('input.layout')] }
    if (path === active) {
      const tr = editor.view.state.update(spec)
      mapped[path] = tr.changes
      editor.view.dispatch(tr)
    } else {
      const d = docs.get(path)
      const tr = d.state.update(spec)
      d.state = tr.state
      mapped[path] = tr.changes
      changed(path, tr.changes)
    }
  }
  const paths = Object.keys(mapped)
  if (paths.length > 1) groups.push(Object.fromEntries(paths.map((p) => [p, undoDepth(stateOf(p))])))
  return mapped
}

/** Edits that touched several files at once: { path: undo depth just after the edit }. */
const groups = []

/** Undo or redo in the open file, taking along the other files the same edit touched. */
function step(command) {
  if (!docs.has(active)) return false
  const back = command === undo
  const at = (g, p) => docs.has(p) && undoDepth(stateOf(p)) === g[p] - (back ? 0 : 1) && (back || redoDepth(stateOf(p)) > 0)
  const group = groups.find((g) => active in g && Object.keys(g).every((p) => at(g, p)))
  for (const p of group ? Object.keys(group) : []) {
    const d = docs.get(p)
    if (p !== active) command({ state: d.state, dispatch: (tr) => { d.state = tr.state; changed(p, tr.changes) } })
  }
  command(editor.view)
  if (group) later(50)
  return true
}

async function show(path, { quiet } = {}) {
  if (path === active) return
  const old = docs.get(active)
  if (old) { old.state = editor.view.state; old.top = editor.view.scrollDOM.scrollTop }
  const d = docs.get(path)
  active = path
  $('#editor').hidden = !d
  $('#asset').hidden = Boolean(d)
  if (d) {
    editor.view.setState(d.state)
    requestAnimationFrame(() => { if (!quiet) editor.view.scrollDOM.scrollTop = d.top ?? 0 })
    lint()
  } else {
    $('#asset').replaceChildren()
    const url = await api.url(project.name, path).catch(() => null)
    if (active !== path) return
    $('#asset').replaceChildren(/\.pdf$/i.test(path) ? h('iframe', { src: url, title: path }) : /\.(png|jpe?g|gif|svg|webp)$/i.test(path) ? h('img', { src: url, alt: path }) : h('p', { class: 'muted' }, 'This file can’t be shown here, but your document can still use it.'))
  }
  store.set(`file.${project.name}`, path)
  tree()
}

// ---------------------------------------------------------------- saving and compiling

let saving = Promise.resolve()
function save() {
  const name = project?.name
  const dirty = [...docs].filter(([, d]) => d.dirty)
  for (const [, d] of dirty) d.dirty = false
  const jobs = dirty.map(([path, d]) => [path, d, text(path)])
  saving = saving.then(async () => {
    for (const [path, d, data] of jobs) {
      try { d.mtime = (await api.write(name, path, data)).mtime } catch (e) { d.dirty = true; throw e }
    }
  })
  const now = saving
  saving = saving.catch(() => {})
  return now
}

let timer
function later(ms = 600) {
  clearTimeout(timer)
  timer = setTimeout(() => ($('#auto').checked ? build() : save().catch(fail)), ms)
}

let building = false
let again = false
let wanted = null // the object to select once it shows up in the next PDF
async function build() {
  clearTimeout(timer)
  if (!project) return
  if (building) { again = true; return }
  building = true
  const { name } = project
  const status = $('#status')
  status.className = 'status'
  status.textContent = 'Compiling…'
  const slow = setTimeout(() => { status.textContent = 'Compiling… new packages may be downloading' }, 5000)
  api.progress = (what) => {
    clearTimeout(slow)
    status.textContent = what
    if (!preview.pages.length && $('#empty')) $('#empty').textContent = what
  }
  try {
    for (const d of docs.values()) d.next = null
    await save()
    const r = await api.compile(name)
    if (project?.name !== name) return
    if (r.hasPdf) {
      const data = await api.pdf(name)
      const shown = await preview.load(data)
      if (!shown || project?.name !== name) return
      for (const d of docs.values()) d.since = d.next
      result = r
      objects.set(r)
      settle()
    } else {
      result = { ...(result ?? { objects: [], blocks: [], lines: [] }), messages: r.messages, log: r.log, ok: false }
      objects.set(result)
      if (!preview.pages.length) $('#empty') ? ($('#empty').textContent = 'No PDF yet. Fix the errors listed under the source, then compile again.') : null
    }
    result.ms = r.ms
    report()
  } catch (e) {
    status.className = 'status bad'
    status.textContent = 'Couldn’t compile'
    objects.wait?.remove()
    fail(e)
  } finally {
    clearTimeout(slow)
    building = false
    if (again) { again = false; build() }
  }
}

/** Select the object an edit was about, now that we know where it landed. */
function settle() {
  if (!wanted) return
  const { file, at, page } = wanted
  const from = docs.get(file)?.since ? docs.get(file).since.invertedDesc.mapPos(at) : at
  const o = result.objects.filter((x) => x.file === file && !x.nested && x.end > from).sort((a, b) => a.start - b.start)[0]
  wanted = null
  if (!o) return
  // After a change to one page of a long table, stay on that page.
  const s = (!page && o.long && o.spots.findLast((x) => x.page <= objects.page)) || o.spots[0]
  const stay = o.long && !page && s.page === objects.page
  objects.page = s.page
  objects.select(o, true)
  if (!stay) preview.reveal(s.page, s.y)
  const { mode } = o.placement
  if (page && s.page > page && o.long) toast(`There was no room for its first rows on page ${page}, so it starts on page ${s.page}.`, 7000)
  else if (page && s.page > page && mode !== 'free') toast(`It didn’t fit in the space left on page ${page}, so it moved to page ${s.page}. Make it smaller or drop it higher up.`, 7000)
  else if (page && s.page !== page && !o.long) toast(`LaTeX put this on page ${s.page}, because page ${page} has no text to attach it to.`, 7000)
  else if (mode === 'wrap' && result.objects.some((x) => x !== o && !x.nested && x.unit !== o.unit && x.spots.some((t) => t.page === s.page && t.x < s.x + s.w && s.x < t.x + t.w && t.y < s.y + s.h && s.y < t.y + t.h))) {
    toast('LaTeX wraps plain text only, so this overlaps the picture or table beside it. Drag it next to a longer stretch of text.', 7000)
  } else if (mode === 'wrap' && result.page && s.y + s.h > result.page.bottom + 6) toast('There isn’t enough page left for text to wrap around this. Drag it higher up.', 7000)
}

function report() {
  const errors = result.messages.filter((m) => m.level === 'error')
  const warnings = result.messages.filter((m) => m.level === 'warning')
  const status = $('#status')
  const n = (k, w) => `${k} ${w}${k === 1 ? '' : 's'}`
  status.className = `status${errors.length ? ' bad' : warnings.length ? ' warn' : ''}`
  status.textContent = errors.length ? n(errors.length, 'error') : warnings.length ? n(warnings.length, 'warning') : `Compiled in ${(result.ms / 1000).toFixed(1)} s`
  if (errors.length) problems(true)
  else if (!$('#problems').hidden) problems(result.messages.length > 0)
  if (result.tracked === false && !errors.length) toast('This document compiles, but images and tables can’t be dragged in it: a package here conflicts with position tracking.')
  lint()
}

function problems(open) {
  const el = $('#problems')
  el.hidden = !open
  if (!open || !result) return
  const row = (m) => {
    const file = m.file ?? (m.line ? project.main : null)
    const line = file && m.line ? text(file).split('\n')[m.line - 1]?.trim() : ''
    return h('button', { class: `row ${m.level}`, onclick: () => file && m.line && goTo(file, m.line, true) },
      h('span', { class: 'where' }, m.line ? `${file.split('/').pop()}:${m.line}` : ''), h('span', { class: 'what' }, m.text, line && m.level !== 'info' && h('code', {}, line.slice(0, 160))))
  }
  const order = { error: 0, warning: 1, info: 2 }
  const list = [...result.messages].sort((a, b) => order[a.level] - order[b.level])
  const log = h('pre', {}, result.log ?? '')
  log.hidden = true
  el.replaceChildren(
    h('div', { class: 'head' }, list.length ? 'Problems' : 'No problems', h('span', { class: 'grow' }),
      h('button', { class: 'icon wide', onclick: () => { log.hidden = !log.hidden; if (!log.hidden) log.scrollIntoView({ block: 'nearest' }) } }, 'Full log'),
      h('button', { class: 'icon wide', onclick: () => problems(false) }, 'Close')),
    ...list.map(row), log)
}

function lint() {
  if (!docs.has(active)) return
  const { state } = editor.view
  const list = (result?.messages ?? []).filter((m) => m.level !== 'info' && m.line && (m.file ?? project.main) === active && m.line <= state.doc.lines).map((m) => {
    const l = state.doc.line(m.line)
    return { from: l.from + (/^\s*/.exec(l.text)[0].length), to: l.to, severity: m.level, message: m.text }
  })
  editor.view.dispatch(setDiagnostics(state, list))
}

// ---------------------------------------------------------------- source <-> page

function goTo(file, line, focus) {
  show(file, { quiet: true })
  const { doc } = editor.view.state
  const l = doc.line(Math.min(Math.max(line, 1), doc.lines))
  editor.reveal(l.from, l.to, focus)
}

function toSource({ page, x, y }) {
  if (!result) return
  const hit = objects.objects.find((o) => o.spots.some((s) => s.page === page && x >= s.x && x <= s.x + s.w && y >= s.y && y <= s.y + s.h))
  if (hit && hit.kind !== 'table') return act.reveal(hit, true)
  let best = null
  for (const l of result.lines) {
    if (l.page !== page) continue
    const d = Math.max(l.y - l.h - y, y - l.y - l.d, 0) * 3 + Math.max(l.x - x, x - l.x - l.w, 0) + (l.h + l.d) / 1000
    if (!best || d < best.d) best = { d, l }
  }
  if (!best || best.d > 200) return
  let line = best.l.runs[0][1]
  for (const [rx, rl] of best.l.runs) if (rx <= x) line = rl
  goTo(best.l.file, line, true)
}

function findInPdf() {
  if (!result || !docs.has(active)) return
  const line = editor.view.state.doc.lineAt(editor.view.state.selection.main.head).number
  let best = null
  for (const l of result.lines) {
    if (l.file !== active) continue
    for (const [, rl] of l.runs) { const d = Math.abs(rl - line) + (rl > line ? 0.5 : 0); if (!best || d < best.d) best = { d, l } }
  }
  if (!best) return toast('This part of the source has no text in the PDF.')
  const { l } = best
  preview.reveal(l.page, l.y - l.h)
  const el = objects.boxAt(l.page, 'flash')
  objects.put(el, { x: l.x - 3, y: l.y - l.h - 3, w: l.w + 6, h: l.h + l.d + 6 })
  el.addEventListener('animationend', () => el.remove())
}

// ---------------------------------------------------------------- gestures -> source edits

/** Offsets from the last PDF, moved to where that text is in the source now. */
const live = (file, offset, side = 1) => docs.get(file)?.since?.mapPos(offset, side) ?? offset

function current(o) {
  const found = latex.objectAt(text(o.file), live(o.file, o.start))
  if (!found) toast('The source changed since this PDF was made. Try again once it has recompiled.')
  return found
}

function commit(edits, file, at, extra) {
  if (!Object.values(edits).some((l) => l.length)) return false
  show(file, { quiet: true })
  // Leave the cursor where the change is, so undo brings you back here.
  editor.view.dispatch({ selection: { anchor: Math.min(at, editor.view.state.doc.length) } })
  const maps = apply(edits)
  const pos = maps[file] ? maps[file].mapPos(at, -1) : at
  wanted = { file, at: pos, ...extra }
  const { doc } = editor.view.state
  const o = latex.findObjects(doc.toString()).find((x) => !x.nested && x.end > pos)
  if (o) editor.reveal(o.unit.start, o.unit.end)
  build()
  return true
}

/** The source now asks for these column widths. The next drag starts from them, even before the new PDF is here. */
function remeasure(o, widths) {
  for (const s of o.spots) {
    s.ctx.width += widths.reduce((n, w, i) => n + w - s.columns[i].width, 0)
    s.columns.forEach((c, i) => { c.width = widths[i] })
    s.least = latex.leastWidth(s.columns, s.ctx.width)
  }
}

const packages = (names) => latex.packageEdits(text(project.main), names, Object.values(texts()))
const withPackages = (file, edits, names) => {
  const extra = packages(names)
  const out = { [file]: edits }
  if (extra.length) out[project.main] = [...(out[project.main] ?? []), ...extra]
  return out
}

const act = {
  toSource,
  say: (words) => { toast(words) },
  reveal(o, focus) {
    show(o.file, { quiet: true })
    editor.reveal(live(o.file, o.start), live(o.file, o.end, -1), focus)
  },
  resize(o, size) {
    const now = current(o)
    if (!now) return false
    if (latex.isLong(now)) {
      const r = latex.reflowEdits(now, size.width, o.spots[0].columns, o.spots[0].ctx)
      const done = commit(withPackages(o.file, r.edits, r.packages), o.file, now.start)
      if (done) remeasure(o, r.widths)
      return done
    }
    const edits = latex.resizeEdits(text(o.file), now, size, o.spots[0].ctx)
    const done = commit(withPackages(o.file, edits, now.wrapper || now.kind === 'image' ? [] : ['graphicx']), o.file, now.start)
    // The source now says this size. Another resize before the next PDF must start from it, or the two would multiply.
    if (done) for (const { ctx } of o.spots) { ctx.height = size.height ?? (ctx.height * size.width) / ctx.width; ctx.width = size.width }
    return done
  },
  natural(o) {
    const now = current(o)
    if (!now) return false
    const edits = latex.naturalSizeEdits(text(o.file), now)
    if (!edits.length) return toast('This is already at its natural size.')
    return commit({ [o.file]: edits }, o.file, now.start)
  },
  column(o, index, width, delta) {
    const now = current(o)
    if (!now) return false
    const r = latex.columnEdits(text(o.file), now, index, width, o.spots[0].ctx, delta)
    const done = commit(withPackages(o.file, r.edits, r.packages), o.file, now.start)
    if (done && o.long) remeasure(o, o.spots[0].columns.map((c, i) => (i === index ? width : c.width)))
    else if (done) for (const s of o.spots) { s.ctx.width += delta; if (s.columns) s.columns[index].width = width }
    return done
  },
  /** A function giving what each column of a long table would measure at some width. */
  reflow(o) {
    const now = latex.objectAt(text(o.file), live(o.file, o.start))
    return (width) => (now ? latex.reflowEdits(now, width, o.spots[0].columns, o.spots[0].ctx).widths : [])
  },
  textSize(o, by) {
    const now = current(o)
    if (!now) return false
    const src = text(o.file)
    return commit({ [o.file]: latex.textStepEdits(src, now, latex.textStep(src, now) + by) }, o.file, now.start)
  },
  place(o, place, target = null, extra) {
    const now = current(o)
    if (!now) return false
    const src = text(o.file)
    if (place.mode === 'free' && now.unit !== now.outer && /\\caption/.test(src.slice(now.unit.start, now.start))) {
      const seg = result.blocks.find((b) => b.file === o.file && b.start === o.unit)?.segments[0]
      if (seg) place = { ...place, y: Math.min(place.y, seg.top * PT) }
    }
    const to = target && docs.has(target.file) ? { file: target.file, offset: live(target.file, target.offset) } : null
    const r = latex.placeEdits(texts(), project.main, { file: o.file, start: now.start }, place, to, o.spots[0].ctx)
    if (!r) return false
    return r.stay ? commit(r.edits, o.file, now.unit.start, extra) : commit(r.edits, to.file, to.offset, extra)
  },
  shift(o, by, target, page) {
    const now = current(o)
    const at = now && latex.freePosition(now)
    if (!at) return false
    if (Math.hypot(by.x, by.y) < 0.3 && !target) return false
    return act.place(o, { mode: 'free', x: at.x + by.x, y: Math.max(0, at.y + by.y) }, target, { page })
  },
  remove(o) {
    const now = current(o)
    if (!now) return
    const outer = o.nested ? now.outer : now.unit
    const cut = latex.cutRange(text(o.file), outer.start, outer.end)
    show(o.file, { quiet: true })
    objects.select(null)
    apply({ [o.file]: [{ from: cut.from, to: cut.to, insert: '' }] })
    build()
    toast('Deleted. Press ⌘Z to bring it back.')
  },
}

/** Insert a block at a drop position, or after the paragraph the cursor is in. */
function insertBlock(block, names, target) {
  if (!/\.(tex|ltx)$/i.test(active ?? '') && !target) show(project.main)
  const file = target?.file ?? active
  const src = text(file)
  let at = target ? live(file, target.offset) : null
  if (at === null) {
    const head = editor.view.state.selection.main.head
    const blocks = latex.findBlocks(src)
    at = (blocks.find((b) => b.end >= head) ?? blocks.at(-1))?.end ?? null
    if (at === null) { const end = src.indexOf('\\end{document}'); at = end < 0 ? src.length : end }
  }
  commit(withPackages(file, [{ from: at, to: at, insert: latex.asBlock(src, at, block) }], names), file, at)
}

const beamer = () => latex.isBeamer(text(project.main))
function insertImage(path, target) {
  const label = path.split('/').pop().replace(/\.[^.]+$/, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')
  insertBlock(`\\begin{figure}${beamer() ? '' : '[H]'}\n  \\centering\n  \\includegraphics[width=0.6\\linewidth]{${path}}\n  \\caption{Describe this figure.}\n  \\label{fig:${label}}\n\\end{figure}`, beamer() ? [] : ['graphicx', 'float'], target)
}
function insertTable(cols, rows) {
  const row = (f) => `    ${Array.from({ length: cols }, (_, c) => f(c)).join(' & ')} \\\\`
  const body = Array.from({ length: rows - 1 }, () => row(() => '--')).join('\n')
  insertBlock(`\\begin{table}${beamer() ? '' : '[H]'}\n  \\centering\n  \\caption{Describe this table.}\n  \\begin{tabular}{${'l'.repeat(cols)}}\n    \\toprule\n${row((c) => `Column ${c + 1}`)}\n    \\midrule\n${body}${body ? '\n' : ''}    \\bottomrule\n  \\end{tabular}\n\\end{table}`, beamer() ? ['booktabs'] : ['booktabs', 'float'])
}

// ---------------------------------------------------------------- preview

let objects
const preview = new Preview($('#pages'), {
  onLayout: () => objects?.render(),
  onZoom: (scale, n) => { $('#zoom-fit').textContent = `${Math.round(scale * 100)}%`; $('#page-count').textContent = `${n} page${n === 1 ? '' : 's'}` },
})
objects = new Objects(preview, act)
$('#zoom-in').onclick = () => preview.setZoom(preview.scale * 1.2)
$('#zoom-out').onclick = () => preview.setZoom(preview.scale / 1.2)
$('#zoom-fit').onclick = () => preview.setZoom('fit')

// ---------------------------------------------------------------- files

async function refresh() {
  const p = await api.open(project.name)
  project.main = p.main
  project.files = p.files
  for (const f of p.files) {
    if (f.dir || !TEXT.test(f.path) || f.size > 3e6) continue
    const d = docs.get(f.path)
    if (d && (d.dirty || d.mtime === f.mtime)) continue
    const data = await api.read(project.name, f.path)
    if (d) {
      // Changed on disk by another program: take that version, but keep it undoable.
      d.mtime = f.mtime
      const now = text(f.path)
      if (now !== data) { apply({ [f.path]: [{ from: 0, to: now.length, insert: data }] }); d.dirty = false }
    } else docs.set(f.path, { state: editor.state(data, f.path), mtime: f.mtime, dirty: false, since: null, next: null })
  }
  for (const path of [...docs.keys()]) if (!p.files.some((f) => f.path === path)) docs.delete(path)
  if (active && !p.files.some((f) => f.path === active)) { active = null; if (p.main) show(p.main) }
  tree()
}

function tree() {
  $('#tree').replaceChildren(...project.files.map((f) => {
    const depth = f.path.split('/').length - 1
    const name = f.path.split('/').pop()
    const more = h('button', { class: 'icon', 'aria-label': `Options for ${f.path}`, onclick: (e) => fileMenu(e.currentTarget, f) }, icon('more'))
    return h('li', { class: `${f.dir ? 'dir' : ''}${f.path === active ? ' on' : ''}`, style: { paddingLeft: `${4 + depth * 14}px` }, draggable: IMAGE.test(f.path) && 'true', ondragstart: (e) => { e.dataTransfer.setData('application/x-galley', f.path); e.dataTransfer.effectAllowed = 'copy' } },
      h('button', { class: 'name', title: f.path, onclick: () => !f.dir && show(f.path) }, f.dir ? `${name}/` : name),
      f.path === project.main && h('span', { class: 'main', title: 'This file is compiled' }, 'main'), more)
  }))
}

function fileMenu(anchor, f) {
  const items = []
  if (IMAGE.test(f.path)) items.push({ label: 'Insert into document', run: () => insertImage(f.path) })
  if (/\.tex$/.test(f.path) && f.path !== project.main) items.push({ label: 'Compile this file', run: async () => { await api.change(project.name, { main: f.path }); await refresh(); build() } })
  items.push({ label: 'Rename', run: () => ask({ title: `Rename ${f.path}`, value: f.path, action: 'Rename', run: async (to) => {
    if (!to || to === f.path) return
    await save()
    await api.rename(project.name, f.path, to)
    const was = active
    if (was === f.path) active = null
    docs.delete(f.path)
    if (f.path === project.main) await api.change(project.name, { main: to })
    await refresh()
    if (was === f.path) show(to)
    later()
  } }) })
  items.push({ label: 'Delete', danger: true, run: () => ask({ title: `Delete ${f.path}?`, text: api.deleted, action: 'Delete', danger: true, run: async () => { await api.remove(project.name, f.path); docs.delete(f.path); await refresh(); later() } }) })
  menu(anchor, items)
}

$('#new-file').onclick = () => ask({ title: 'New file', text: 'Use a slash to put it in a folder.', value: 'untitled.tex', action: 'Create', run: async (name) => { await api.write(project.name, name, '', true); await refresh(); show(name) } })

/** Upload files; images go to the folder where the project keeps its figures. */
async function upload(files) {
  const folder = project.files.find((f) => f.dir && /^(figures?|images?|img|figs?|graphics|pics?)$/i.test(f.path))?.path ?? 'figures'
  const done = []
  for (const file of files) {
    const clean = (file.name || 'pasted.png').replace(/[^\p{L}\p{N}._-]+/gu, '-').replace(/^[.-]+/, '')
    const [, name, ext] = /^(.*?)(\.[^.]*)?$/.exec(clean)
    const stem = name.replace(/-+$/, '') || 'file'
    let path
    for (let n = 1; ; n++) {
      path = `${IMAGE.test(clean) ? `${folder}/` : ''}${stem}${n > 1 ? `-${n}` : ''}${ext ?? ''}`
      if (!project.files.some((f) => f.path === path)) break
    }
    await api.write(project.name, path, file)
    project.files.push({ path })
    done.push(path)
  }
  await refresh()
  return done
}

let after = null
$('#upload').onclick = () => { after = null; $('#picker').accept = ''; $('#picker').click() }
$('#picker').onchange = async (e) => {
  try {
    const paths = await upload([...e.target.files])
    if (after) paths.filter((p) => IMAGE.test(p)).forEach((p) => after(p))
    else later()
  } catch (x) { fail(x) }
  e.target.value = ''
}
$('#add-image').onclick = (e) => {
  const pick = () => { after = insertImage; $('#picker').accept = '.png,.jpg,.jpeg,.pdf'; $('#picker').click() }
  const images = project.files.filter((f) => IMAGE.test(f.path))
  menu(e.currentTarget, [{ label: 'Upload an image…', run: pick }, ...(images.length ? ['-', ...images.map((f) => ({ label: f.path, run: () => insertImage(f.path) }))] : [])])
}
$('#add-table').onclick = (e) => {
  const note = h('div', { class: 'note' }, 'Pick a size')
  const cells = Array.from({ length: 48 }, (_, i) => {
    const c = (i % 8) + 1
    const r = Math.floor(i / 8) + 1
    const light = () => { cells.forEach((b, j) => b.classList.toggle('on', j % 8 < c && Math.floor(j / 8) < r)); note.textContent = `${c} × ${r}` }
    return h('button', { 'aria-label': `${c} columns, ${r} rows`, onpointerenter: light, onfocus: light, onclick: () => { closeMenu(); insertTable(c, Math.max(r, 2)) } })
  })
  menu(e.currentTarget, [h('div', { class: 'grid' }, cells), note])
}

// Drop files on the page to place them, or anywhere else to just add them.
const pages = $('#pages')
const holdsFiles = (e) => e.dataTransfer?.types.includes('Files')
const holdsOurs = (e) => e.dataTransfer?.types.includes('application/x-galley')
addEventListener('dragover', (e) => {
  if (!holdsFiles(e) && !holdsOurs(e)) return
  e.preventDefault()
  const over = pages.contains(e.target)
  if (over && preview.pages.length) objects.hint(e)
  else objects.unhint()
  $('#tree').classList.toggle('drop', holdsFiles(e) && !over)
})
addEventListener('dragleave', (e) => { if (!e.relatedTarget) { objects.unhint(); $('#tree').classList.remove('drop') } })
addEventListener('dragend', () => objects.unhint())
addEventListener('drop', async (e) => {
  if (!holdsFiles(e) && !holdsOurs(e)) return
  e.preventDefault()
  $('#tree').classList.remove('drop')
  const over = pages.contains(e.target)
  const target = over && preview.pages.length ? objects.hint(e) : null
  objects.unhint()
  try {
    const ours = e.dataTransfer.getData('application/x-galley')
    const paths = ours ? [ours] : await upload([...e.dataTransfer.files])
    if (over || (ours && $('#editor').contains(e.target))) for (const p of paths.filter((x) => IMAGE.test(x))) insertImage(p, target)
    else if (!ours) later()
  } catch (x) { fail(x) }
}, true)
addEventListener('paste', async (e) => {
  const files = [...(e.clipboardData?.files ?? [])].filter((f) => /^image\/(png|jpeg)$/.test(f.type))
  if (!files.length || e.target.closest?.('dialog')) return
  e.preventDefault()
  try { (await upload(files)).forEach((p) => insertImage(p)) } catch (x) { fail(x) }
}, true)

// ---------------------------------------------------------------- projects

async function open(name) {
  if (project) await save().catch(fail)
  clearTimeout(timer)
  const p = await api.open(name)
  project = p
  docs.clear()
  groups.length = 0
  active = null
  result = null
  wanted = null
  objects.set({ objects: [], blocks: [] })
  preview.clear()
  if (!$('.empty', pages)) pages.append(h('div', { class: 'empty', id: 'empty' }))
  $('#empty').textContent = 'Compiling. New LaTeX packages are downloaded the first time they are used.'
  $('#project-name').textContent = name
  document.title = `${name} – KDTeX`
  problems(false)
  store.set('project', name)
  await refresh()
  const last = store.get(`file.${name}`)
  const first = p.files.some((f) => f.path === last) ? last : p.main ?? p.files.find((f) => !f.dir)?.path
  if (first) show(first)
  build()
}

$('#project').onclick = async (e) => {
  const anchor = e.currentTarget
  try {
    const all = await api.projects()
    menu(anchor, [
      ...all.map((p) => ({ label: p.name, current: p.name === project?.name, run: () => open(p.name).catch(fail) })), '-',
      { label: 'New project…', run: () => ask({ title: 'New project', value: 'Untitled', action: 'Create', run: async (n) => { await api.create(n); await open(n) } }) },
      { label: 'Rename this project…', run: () => ask({ title: 'Rename project', value: project.name, action: 'Rename', run: async (n) => { if (!n || n === project.name) return; await save(); await api.change(project.name, { name: n }); project = null; await open(n) } }) },
      ...api.extras({ project, open, save, fail }),
      { label: 'Delete this project…', danger: true, run: () => ask({ title: `Delete “${project.name}”?`, text: api.deleted, action: 'Delete', danger: true, run: async () => {
        await api.removeProject(project.name)
        project = null
        const [next] = await api.projects()
        if (!next) await api.create('Untitled')
        await open(next?.name ?? 'Untitled')
      } }) },
    ])
  } catch (x) { fail(x) }
}

// ---------------------------------------------------------------- toolbar, keys, panes

$('#compile').onclick = () => build()
$('#status').onclick = () => problems($('#problems').hidden)
$('#auto').checked = store.get('auto') !== 'off'
$('#auto').onchange = (e) => { store.set('auto', e.target.checked ? 'on' : 'off'); if (e.target.checked) build() }
$('#to-pdf').onclick = findInPdf
$('#download').onclick = async (e) => {
  const b = e.currentTarget
  b.disabled = true
  try {
    await save()
    const a = h('a', { href: URL.createObjectURL(await api.export(project.name)), download: `${project.name}.pdf` })
    a.click()
    setTimeout(() => URL.revokeObjectURL(a.href), 10000)
  } catch (x) { fail(x) } finally { b.disabled = false }
}
for (const b of document.querySelectorAll('[data-wrap]')) b.onclick = () => (b.dataset.wrap === '$' ? editor.wrap('$', '$') : editor.wrap(`\\${b.dataset.wrap}{`, '}'))
$('[data-list]').onclick = () => editor.wrap('\\begin{itemize}\n  \\item ', '\n\\end{itemize}')
$('#heading').onchange = (e) => { editor.wrap(`\\${e.target.value}{`, '}'); e.target.value = '' }

addEventListener('keydown', (e) => {
  if (!(e.metaKey || e.ctrlKey) || e.target.closest?.('.cm-editor, input, dialog')) return
  const key = e.key.toLowerCase()
  if (key === 's' || key === 'enter') { e.preventDefault(); build() }
  if (key === 'z' && docs.has(active)) { e.preventDefault(); step(e.shiftKey ? redo : undo); later(50) }
})

for (const split of document.querySelectorAll('.split')) {
  const key = split.dataset.split
  const main = $('#panes')
  const set = (px) => main.style.setProperty(`--${key}`, `${px}px`)
  const saved = Number(store.get(`pane.${key}`))
  if (saved) set(Math.min(saved, innerWidth * (key === 'files' ? 0.3 : 0.6)))
  split.addEventListener('pointerdown', (e) => {
    e.preventDefault()
    const pane = $(`#${key}`)
    const from = e.clientX - pane.getBoundingClientRect().width
    split.classList.add('on')
    split.setPointerCapture(e.pointerId)
    const move = (ev) => { const px = Math.max(key === 'files' ? 120 : 260, Math.min(ev.clientX - from, innerWidth * (key === 'files' ? 0.35 : 0.72))); set(px); store.set(`pane.${key}`, px) }
    split.addEventListener('pointermove', move)
    split.addEventListener('pointerup', () => { split.removeEventListener('pointermove', move); split.classList.remove('on') }, { once: true })
  })
}

addEventListener('visibilitychange', () => { if (document.hidden && project) save().catch(() => {}) })
addEventListener('beforeunload', (e) => { if ([...docs.values()].some((d) => d.dirty)) { save().catch(() => {}); e.preventDefault() } })
addEventListener('focus', () => { if (project && !building) refresh().catch(() => {}) })

api.projects().then((all) => {
  const last = store.get('project')
  if (all.length) return open(all.some((p) => p.name === last) ? last : all[0].name)
}).catch(fail)

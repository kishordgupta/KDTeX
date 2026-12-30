// Direct manipulation: select, resize, and drag images and tables on the page.
// This file only works out what the gesture means; `act` turns it into source edits.
import { $, h, icon } from './ui.js'

const BP = 72 / 72.27 // TeX points -> page units
const CM = 28.45274
const STOPS = [0.25, 1 / 3, 0.5, 2 / 3, 0.75, 1]
const clamp = (v, a, b) => Math.min(b, Math.max(a, v))

export class Objects {
  constructor(preview, act) {
    this.preview = preview
    this.act = act
    this.objects = []
    this.gaps = []
    this.selected = null
    this.page = 0 // where the selected object was last touched; long tables are on several
    this.drag = null
    const el = preview.el
    el.addEventListener('pointerdown', (e) => this.down(e))
    el.addEventListener('dblclick', (e) => { if (!e.target.closest('.tools')) { const at = preview.at(e.clientX, e.clientY); if (at) act.toSource(at) } })
    addEventListener('keydown', (e) => this.key(e))
  }

  // ------------------------------------------------------------ data

  set({ objects, blocks }) {
    this.objects = objects
    this.blocks = blocks
    this.wait?.remove()
    this.wait = null
    if (this.drag) return
    if (this.selected) this.selected = this.objects.find((o) => o.id === this.selected.id && o.kind === this.selected.kind) ?? null
    this.render()
  }

  select(object, quiet) {
    this.selected = object
    this.render()
    if (object && !quiet) this.act.reveal(object)
  }

  render() {
    if (this.drag) return
    const k = this.preview.scale
    this.tools?.remove()
    for (const p of this.preview.pages) p.layer.replaceChildren()
    for (const o of this.objects) {
      for (const s of o.spots) {
        const p = this.preview.pages[s.page - 1]
        if (!p) continue
        const on = o === this.selected
        const el = h('div', {
          class: `obj${on ? ' on' : ''}${o.nested ? ' fixed' : ''}`,
          style: { left: `${s.x * k}px`, top: `${s.y * k}px`, width: `${s.w * k}px`, height: `${s.h * k}px`, zIndex: on ? 5 : o.nested ? 2 : 1 },
        })
        el.object = o
        el.spot = s
        if (on) this.grips(el, o, s, k)
        p.layer.append(el)
      }
    }
    if (this.selected) this.toolbar(this.selected)
  }

  grips(el, o, s, k) {
    const names = o.resize === 'none' ? [] : o.placement.mode === 'free' ? ['se'] : ['nw', 'ne', 'sw', 'se']
    // Side handles stretch a picture. Leave them out on small ones, or there is nothing left to grab.
    if (o.stretch && o.placement.mode === 'flow') names.push(...(s.w * k > 90 ? ['n', 's'] : []), ...(s.h * k > 70 ? ['e', 'w'] : []))
    else if (o.long) names.push(...(o.resize === 'reflow' ? ['e', 'w'] : []))
    else if (o.resize === 'reflow') names.splice(0, 4, 'e', 'w')
    for (const n of names) {
      el.append(h('div', { class: `grip ${n}`, 'data-grip': n, style: { left: n.includes('w') ? '0' : n.includes('e') ? '100%' : '50%', top: n.includes('n') ? '0' : n.includes('s') ? '100%' : '50%' } }))
    }
    s.columns?.forEach((c, i) => {
      if (c.resizable) el.append(h('div', { class: 'col', 'data-col': i, title: 'Drag to change the column width', style: { left: `${(c.x - s.x) * k}px` } }))
    })
  }

  toolbar(o) {
    const s = o.spots.find((x) => x.page === this.page) ?? o.spots[0]
    const page = this.preview.pages[s.page - 1]
    if (!page) return
    const k = this.preview.scale
    const { mode, align, side } = o.placement
    const pick = (label, name, on, run) => h('button', { title: label, 'aria-label': label, 'aria-pressed': String(on), onclick: run }, icon(name))
    const word = (label, on, title, run) => h('button', { title, 'aria-pressed': String(on), onclick: run }, label)
    const { base } = s
    const width = h('input', { type: 'text', inputmode: 'decimal', value: String(Math.round((s.ctx.width / base) * 100)), 'aria-label': 'Width as a percentage of the text width' })
    const setWidth = () => {
      const v = parseFloat(width.value)
      const to = Math.max((v / 100) * base, s.least ?? 0)
      if (v >= 2 && v <= 200 && Math.abs(to - s.ctx.width) > 0.4) this.act.resize(o, { width: to })
    }
    width.addEventListener('keydown', (e) => { e.stopPropagation(); if (e.key === 'Enter') setWidth(); if (e.key === 'Escape') this.preview.el.focus() })
    width.addEventListener('blur', setWidth)

    const parts = []
    if (o.long) {
      // A table stretched to fill the line has nowhere to go.
      const stretched = o.resize === 'none' && s.ctx.width > base * 0.98
      if (!stretched) {
        for (const a of ['left', 'center', 'right']) parts.push(pick(`Align ${a}`, `${a}-align`, align === a, () => align !== a && this.act.place(o, { mode: 'flow', align: a })))
        parts.push(h('span', { class: 'rule' }))
      }
      parts.push(
        h('button', { title: 'Smaller text', 'aria-label': 'Smaller text', disabled: o.step <= -4, onclick: () => this.act.textSize(o, -1) }, 'A−'),
        h('button', { title: 'Larger text', 'aria-label': 'Larger text', disabled: o.step >= 3, onclick: () => this.act.textSize(o, 1) }, 'A+'),
        h('span', { class: 'rule' }),
      )
    } else if (!o.nested) {
      parts.push(
        word('In text', mode === 'flow', 'Sits between paragraphs', () => mode !== 'flow' && this.act.place(o, { mode: 'flow', align: 'center', pin: true }, mode === 'free' ? this.nearest(o) : null)),
        word('Wrap', mode === 'wrap', 'Text flows around it', () => mode !== 'wrap' && this.act.place(o, { mode: 'wrap', side: align === 'left' ? 'left' : 'right' }, this.nearest(o, true))),
        word('Free', mode === 'free', 'Stays exactly where you put it on the page', () => mode !== 'free' && this.act.place(o, { mode: 'free', x: s.x / BP, y: s.y / BP }, this.anchorFor(s.page, o))),
        h('span', { class: 'rule' }),
      )
      if (mode === 'flow') for (const a of ['left', 'center', 'right']) parts.push(pick(`Align ${a}`, `${a}-align`, align === a, () => this.act.place(o, { mode: 'flow', align: a })))
      if (mode === 'wrap') for (const a of ['left', 'right']) parts.push(pick(`Text wraps around, ${a} side`, `wrap-${a}`, side === a, () => this.act.place(o, { mode: 'wrap', side: a })))
      if (mode === 'flow' && o.placement.float !== undefined) {
        parts.push(word('Keep here', !o.placement.float, 'On: stays at this point in the text. Off: LaTeX picks the best spot nearby.', () => this.act.place(o, { mode: 'flow', align, pin: o.placement.float })))
      }
      if (mode !== 'free') parts.push(h('span', { class: 'rule' }))
    }
    if (o.resize !== 'none') parts.push(h('label', { title: 'Width, as a share of the text width' }, width, '%'))
    if (!o.long) parts.push(h('button', { title: 'Natural size', 'aria-label': 'Natural size', onclick: () => this.act.natural(o) }, icon('reset')))
    if (o.resize !== 'none' || !o.long) parts.push(h('span', { class: 'rule' }))
    parts.push(
      h('button', { title: 'Show in source', 'aria-label': 'Show in source', onclick: () => this.act.reveal(o, true) }, icon('code')),
      h('button', { title: 'Delete', 'aria-label': 'Delete', onclick: () => this.act.remove(o) }, icon('trash')),
    )
    this.tools = h('div', { class: 'tools', role: 'toolbar', 'aria-label': `${o.kind} tools` }, parts)
    page.layer.append(this.tools)
    const { offsetWidth: w, offsetHeight: ht } = this.tools
    const view = this.preview.el
    const pageLeft = page.el.offsetLeft
    const left = clamp((s.x + s.w / 2) * k - w / 2, view.scrollLeft - pageLeft + 6, view.scrollLeft - pageLeft + view.clientWidth - w - 12)
    const above = s.y * k - ht - 12
    const seen = view.scrollTop - page.el.offsetTop // first visible point of this page
    const roomAbove = above > seen
    const below = (s.y + s.h) * k + 12
    // A long table can fill the whole view; then the tools go over it.
    const roomBelow = below + ht < seen + view.clientHeight
    this.tools.style.left = `${left}px`
    this.tools.style.top = `${roomAbove ? above : roomBelow || !o.long ? below : Math.max(seen, 0) + 10}px`
  }

  // ------------------------------------------------------------ where things can go

  /** Places between blocks, each with the strip of page it stands for. */
  findGaps(file, unitStart, textOnly, long) {
    const floats = new Set(this.objects.filter((o) => o.placement.float || o.placement.mode === 'free').map((o) => `${o.file}:${o.unit}`))
    const gaps = []
    const files = new Map()
    for (const b of this.blocks) {
      if (b.kind === 'include' || (long && b.narrow) || floats.has(`${b.file}:${b.start}`) || (b.file === file && b.start === unitStart)) continue
      ;(files.get(b.file) ?? files.set(b.file, []).get(b.file)).push(b)
    }
    for (const list of files.values()) {
      list.forEach((b, i) => {
        const first = b.segments[0]
        const before = list[i - 1]?.segments.at(-1)
        const joined = before && before.page === first.page && before.bottom <= first.top + 6 && before.x0 < first.x1 && first.x0 < before.x1
        const isText = b.kind === 'text'
        if (!textOnly || isText) gaps.push({ file: b.file, offset: b.start, page: first.page, from: joined ? Math.min(before.bottom, first.top) : first.top - 4, to: first.top, x0: first.x0, x1: first.x1 })
        const next = list[i + 1]?.segments[0]
        const last = b.segments.at(-1)
        const nextJoins = next && last.page === next.page && last.bottom <= next.top + 6 && next.x0 < last.x1 && last.x0 < next.x1
        if (!nextJoins && !textOnly) gaps.push({ file: b.file, offset: b.end, page: last.page, from: last.bottom, to: last.bottom + 4, x0: last.x0, x1: last.x1 })
      })
    }
    return gaps
  }

  nearestGap(gaps, at) {
    let best = null
    for (const g of gaps) {
      if (g.page !== at.page) continue
      const dy = Math.max(g.from - at.y, at.y - g.to, 0)
      const dx = Math.max(g.x0 - 24 - at.x, at.x - g.x1 - 24, 0)
      const d = dy + dx * 4
      if (!best || d < best.d) best = { ...g, d }
    }
    return best
  }

  nearest(o, textOnly = false) {
    const s = o.spots[0]
    const g = this.nearestGap(this.findGaps(o.file, o.unit, textOnly), { page: s.page, x: s.x + s.w / 2, y: s.y + s.h / 2 })
    return g && { file: g.file, offset: g.offset }
  }

  /**
   * Source position that is certain to be typeset on a page. Null: stay put.
   * TeX reads ahead, so right after a heading or a page break it may still be filling
   * the page before; a paragraph in the middle of the page is safe.
   */
  anchorFor(page, o) {
    const others = this.blocks.filter((b) => !(b.file === o.file && b.start === o.unit))
    const ends = (b) => b.segments.at(-1).page === page
    const before = others.filter((b) => b.file === o.file && b.kind !== 'env' && b.end <= o.unit).at(-1)
    if (before && ends(before) && (page === 1 || before.kind === 'text')) return null
    const here = others.filter(ends)
    const text = here.filter((b) => b.kind === 'text')
    const b = text.length ? text[text.length >> 1] : here.at(-1)
    return b ? { file: b.file, offset: b.end } : null
  }

  // ------------------------------------------------------------ gestures

  down(e) {
    if (e.button !== 0 || e.target.closest('.tools')) return
    const el = e.target.closest('.obj')
    if (!el) { if (this.selected && e.target.closest('.page')) this.select(null); return }
    const o = el.object
    const grip = e.target.closest('.grip')?.dataset.grip
    const col = e.target.closest('.col')?.dataset.col
    if (o !== this.selected || (o.long && this.page !== el.spot.page)) { this.page = el.spot.page; this.select(o) }
    this.preview.el.focus({ preventScroll: true })
    const s = o.spots.find((x) => x === el.spot) ?? o.spots[0]
    const start = { x: e.clientX, y: e.clientY }
    const g = grip ? this.resizer(o, s, grip) : col !== undefined ? this.columner(o, s, Number(col)) : o.nested ? null : this.mover(o, s, start)
    if (!g) return
    e.preventDefault()

    let live = false
    const begin = () => { live = true; this.drag = g; this.tools?.remove(); document.body.classList.add('dragging'); document.body.style.cursor = g.cursor; g.begin?.() }
    const move = (ev) => {
      const dx = ev.clientX - start.x
      const dy = ev.clientY - start.y
      if (!live && Math.hypot(dx, dy) < 4) return
      if (!live) begin()
      g.last = ev
      g.move(ev, dx, dy)
    }
    const stop = (commit) => {
      removeEventListener('pointermove', move)
      removeEventListener('pointerup', up)
      removeEventListener('pointercancel', cancel)
      removeEventListener('keydown', esc, true)
      if (!live) return
      document.body.classList.remove('dragging')
      document.body.style.cursor = ''
      this.drag = null
      const kept = commit ? g.commit() : null
      g.end?.(Boolean(kept))
      if (!kept) this.render()
    }
    const up = (ev) => { if (live) move(ev); stop(true) }
    const cancel = () => stop(false)
    const esc = (ev) => { if (ev.key === 'Escape') { ev.preventDefault(); ev.stopPropagation(); stop(false) } }
    addEventListener('pointermove', move)
    addEventListener('pointerup', up)
    addEventListener('pointercancel', cancel)
    addEventListener('keydown', esc, true)
  }

  boxAt(page, cls) {
    const el = h('div', { class: cls })
    this.preview.pages[page - 1].layer.append(el)
    return el
  }

  put(el, { x, y, w, h: ht }) {
    const k = this.preview.scale
    Object.assign(el.style, { left: `${x * k}px`, top: `${y * k}px`, width: `${w * k}px`, height: `${ht * k}px` })
  }

  /** Keep the dropped picture on the page until the new PDF arrives. */
  hold(ghost) {
    ghost.classList.add('waiting')
    this.wait = ghost
  }

  resizer(o, s, grip) {
    const k = this.preview.scale
    const free = o.placement.mode === 'free'
    const align = free || o.steady ? 'left' : o.placement.mode === 'wrap' ? (o.placement.side === 'left' ? 'left' : 'right') : o.placement.align
    const { base } = s
    const corner = grip.length === 2
    const sx = grip.includes('w') ? -1 : grip.includes('e') ? 1 : 0
    const sy = grip.includes('n') ? -1 : grip.includes('s') ? 1 : 0
    // A centred object grows on both sides, so the edge under the pointer moves half as fast.
    const kx = align === 'center' ? 2 : 1
    const reflow = o.resize === 'reflow'
    let ghost, tag, size, lines, widthsAt
    return {
      cursor: getComputedStyle($(`.grip.${grip}`, this.preview.el)).cursor,
      begin: () => {
        ghost = this.boxAt(s.page, 'ghost')
        tag = this.boxAt(s.page, 'tag')
        if (o.long) {
          // The text will re-wrap, not stretch, so show where the columns go instead of a picture.
          ghost.classList.add('frame')
          widthsAt = this.act.reflow(o)
          lines = s.columns.slice(1).map(() => ghost.appendChild(h('div', { class: 'line' })))
          return
        }
        ghost.append(this.preview.snapshot(s.page, s))
        for (const el of this.preview.el.querySelectorAll('.obj')) if (el.object === o) el.classList.add('away')
      },
      move: (ev, dx, dy) => {
        let w = s.w + (sx * dx * kx) / k
        let ht = s.h + (sy * dy) / k
        if (corner && !reflow) {
          const viaY = (s.w * ht) / s.h
          if (Math.abs(viaY - s.w) > Math.abs(w - s.w)) w = viaY
        }
        if (!corner && sx === 0) w = s.w
        const least = o.long ? s.least * BP : 12
        // A long table wider than the line would run off to the right.
        const line = base * BP
        w = clamp(w, least, o.long ? Math.max(line, least) : this.preview.pages[s.page - 1].w)
        let share = w / BP / base
        if (!ev.altKey && sx !== 0) {
          const stop = STOPS.find((v) => Math.abs(v - share) * base * BP * k < 6)
          share = stop ? (Math.abs(stop * 3 - Math.round(stop * 3)) < 1e-9 && stop < 1 ? Math.round(stop * 1000) / 1000 : stop) : Math.round(share * 100) / 100
          w = Math.max(share * base * BP, least)
        }
        ht = reflow ? s.h : corner ? (s.h * w) / s.w : Math.max(8, sy ? ht : s.h)
        size = { width: w / BP, height: corner || reflow ? undefined : ht / BP }
        const x = align === 'center' ? s.x + ((o.long ? Math.min(s.w, line) : s.w) - w) / 2 : align === 'right' ? s.x + s.w - w : s.x
        this.put(ghost, { x, y: s.y, w, h: ht })
        if (lines) {
          let at = 0
          const now = widthsAt(w / BP)
          lines.forEach((el, i) => { at += s.columns[i].x - (s.columns[i - 1]?.x ?? s.x) + (now[i] - s.columns[i].width) * BP; el.style.left = `${at * k}px` })
        }
        tag.textContent = sx ? `${Math.round(share * 100)}% of text width, ${(w / BP / CM).toFixed(1)} cm` : `${(ht / BP / CM).toFixed(1)} cm tall`
        tag.classList.toggle('over', share > 1.001)
        tag.style.left = `${x * k}px`
        // Next to the pointer on a long table, whose lower edge may be out of sight.
        tag.style.top = o.long ? `${this.preview.at(ev.clientX, ev.clientY).y * k + 18}px` : `${(s.y + ht) * k + 8}px`
      },
      commit: () => size && Math.abs(size.width - s.ctx.width) + Math.abs((size.height ?? s.ctx.height) - s.ctx.height) > 0.5 && this.act.resize(o, size),
      end: (kept) => { tag?.remove(); if (kept) this.hold(ghost); else ghost?.remove() },
    }
  }

  columner(o, s, i) {
    const k = this.preview.scale
    const c = s.columns[i]
    // A centred table grows on both sides until it fills the line, and from there only to the right.
    const line = s.ctx.linewidth * BP
    const centred = o.placement.mode === 'flow' && !o.steady && o.placement.align === 'center'
    const room = line - s.w
    const growth = (dx) => (!centred ? dx : room >= 0 ? Math.min(2 * dx, dx + room / 2) : Math.min(dx, 2 * dx - room))
    const shift = (d) => (centred ? (Math.min(s.w + d, line) - Math.min(s.w, line)) / 2 : 0)
    let guide, tag, width
    return {
      cursor: 'col-resize',
      begin: () => {
        guide = this.boxAt(s.page, 'guide')
        tag = this.boxAt(s.page, 'tag')
      },
      move: (ev, dx) => {
        width = Math.max(8, c.width + growth(dx / k) / BP / c.scale)
        if (!ev.altKey) width = Math.round((width / CM) * 10) / 10 * CM
        const wider = (width - c.width) * c.scale * BP
        const x = c.x + wider - shift(wider)
        this.put(guide, { x: x - 1 / k, y: s.y - 6, w: 2 / k, h: s.h + 12 })
        tag.textContent = `Column ${i + 1}: ${(width / CM).toFixed(1)} cm`
        tag.classList.toggle('over', wider > 0 && s.w + wider > line * 1.001)
        tag.style.left = `${x * k + 8}px`
        tag.style.top = `${o.long ? this.preview.at(ev.clientX, ev.clientY).y * k - 26 : s.y * k - 26}px`
      },
      commit: () => width && Math.abs(width - c.width) > 0.5 && this.act.column(o, i, width, (width - c.width) * c.scale),
      end: (kept) => { tag?.remove(); if (kept) this.hold(guide); else guide?.remove() },
    }
  }

  mover(o, s, start) {
    const mates = this.objects.filter((x) => x.file === o.file && x.unit === o.unit && !x.nested).flatMap((x) => x.spots.filter((p) => p.page === s.page))
    const all = mates.length ? mates : [s]
    const x = Math.min(...all.map((m) => m.x))
    const y = Math.min(...all.map((m) => m.y))
    const box = { x, y, w: Math.max(...all.map((m) => m.x + m.w)) - x, h: Math.max(...all.map((m) => m.y + m.h)) - y }
    // Slides have no text positions to drop between, so there everything is placed freely.
    const mode = this.blocks.length || o.long ? o.placement.mode : 'free'
    const from = this.preview.at(start.x, start.y)
    const grab = { x: from.x - box.x, y: from.y - box.y }
    // Carry just the first rows of a long table, hanging below the pointer, so the page stays visible.
    const cut = o.long && box.h > 130
    if (cut) { box.h = 130; grab.y = Math.min(grab.y, 14) }
    let ghost, tag, slot, guides, drop
    const gaps = mode === 'free' ? [] : this.findGaps(o.file, o.unit, mode === 'wrap', o.long)
    const scroller = this.autoScroll()

    return {
      cursor: 'grabbing',
      begin: () => {
        ghost = h('div', { class: `ghost floating${cut ? ' cut' : ''}` }, this.preview.snapshot(s.page, box))
        tag = h('div', { class: 'tag floating' })
        document.body.append(ghost, tag)
        for (const el of this.preview.el.querySelectorAll('.obj')) if (mates.includes(el.spot)) el.classList.add('away')
        scroller.start(() => this.drag?.last && this.drag.move(this.drag.last))
      },
      move: (ev) => {
        scroller.at(ev)
        const k = this.preview.scale
        const at = this.preview.at(ev.clientX, ev.clientY)
        const pageEl = this.preview.pages[at.page - 1]
        let left = at.x - grab.x
        let top = at.y - grab.y
        slot?.remove()
        guides?.forEach((g) => g.remove())
        slot = guides = null
        const pane = this.preview.el.getBoundingClientRect()
        const outside = ev.clientX < pane.left - 10 || ev.clientX > pane.right + 10 || ev.clientY < pane.top - 30 || ev.clientY > pane.bottom + 30
        if (outside) {
          drop = null
          tag.textContent = 'Release to cancel'
        } else if (mode === 'free') {
          guides = []
          if (!ev.altKey) ({ left, top } = this.snap(at.page, { ...box, x: left, y: top }, guides))
          left = clamp(left, -box.w / 2, pageEl.w - box.w / 2)
          top = clamp(top, 0, pageEl.h - 10)
          drop = { page: at.page, x: left, y: top }
          tag.textContent = `${(left / BP / CM).toFixed(1)} cm from left, ${(top / BP / CM).toFixed(1)} cm from top`
        } else {
          const gap = this.nearestGap(gaps, at)
          drop = null
          if (gap) {
            const column = gap.x1 - gap.x0
            const middle = (left + box.w / 2 - gap.x0) / column
            const side = middle < 0.5 ? 'left' : 'right'
            const align = mode === 'wrap' ? side : box.w > column * 0.8 ? o.placement.align : middle < 0.34 ? 'left' : middle > 0.66 ? 'right' : 'center'
            drop = { gap, align }
            slot = this.boxAt(gap.page, 'slot')
            this.put(slot, { x: gap.x0, y: (gap.from + gap.to) / 2, w: column, h: 0 })
            slot.style.height = ''
            const w = Math.min(100, (box.w / column) * 100)
            slot.style.setProperty('--w', `${w}%`)
            slot.style.setProperty('--l', `${align === 'left' ? 0 : align === 'right' ? 100 - w : (100 - w) / 2}%`)
            tag.textContent = mode === 'wrap' ? `Wrap text, ${align} side` : { left: 'Place here, left', center: 'Place here, centered', right: 'Place here, right' }[align]
          }
        }
        tag.hidden = !drop && !outside
        const r = pageEl.el.getBoundingClientRect()
        Object.assign(ghost.style, { left: `${r.left + left * k}px`, top: `${r.top + top * k}px`, width: `${box.w * k}px`, height: `${box.h * k}px` })
        Object.assign(tag.style, { left: `${ev.clientX + 14}px`, top: `${ev.clientY + 16}px` })
      },
      commit: () => {
        if (!drop) return null
        if (mode === 'free') {
          const anchor = this.anchorFor(drop.page, o)
          if (drop.page !== s.page && !this.blocks.some((b) => b.segments.at(-1).page === drop.page)) return this.act.say('There is no text on that page to attach this to.')
          if (o.placement.mode !== 'free') return this.act.place(o, { mode, x: drop.x / BP, y: drop.y / BP }, anchor, { page: drop.page })
          return this.act.shift(o, { x: (drop.x - box.x) / BP, y: (drop.y - box.y) / BP }, anchor, drop.page)
        }
        const target = { file: drop.gap.file, offset: drop.gap.offset }
        return this.act.place(o, mode === 'wrap' ? { mode, side: drop.align } : { mode, align: drop.align, pin: true }, target, { page: drop.gap.page })
      },
      end: (kept) => {
        scroller.stop()
        tag?.remove()
        slot?.remove()
        guides?.forEach((g) => g.remove())
        if (!kept || !drop) return ghost?.remove()
        ghost.classList.remove('floating')
        const page = drop.gap?.page ?? drop.page
        this.preview.pages[page - 1].layer.append(ghost)
        const g = drop.gap
        const px = g ? (drop.align === 'left' ? g.x0 : drop.align === 'right' ? g.x1 - box.w : (g.x0 + g.x1 - box.w) / 2) : drop.x
        this.put(ghost, { ...box, x: px, y: g ? (g.from + g.to) / 2 : drop.y })
        this.hold(ghost)
      },
    }
  }

  /** Line a free object up with the text block and the page centre. */
  snap(page, box, guides) {
    const k = this.preview.scale
    const p = this.preview.pages[page - 1]
    const segs = this.blocks.flatMap((b) => b.segments).filter((s) => s.page === page)
    const near = 5 / k
    let { x: left, y: top } = box
    const xs = [p.w / 2]
    if (segs.length) xs.push(Math.min(...segs.map((s) => s.x0)), Math.max(...segs.map((s) => s.x1)))
    const ys = segs.map((s) => s.top)
    const tryX = [[left, 0], [left + box.w / 2, box.w / 2], [left + box.w, box.w]].flatMap(([v, off]) => xs.map((g) => ({ g, off, d: Math.abs(g - v) }))).sort((a, b) => a.d - b.d)[0]
    if (tryX.d < near) { left = tryX.g - tryX.off; const el = this.boxAt(page, 'guide'); this.put(el, { x: tryX.g, y: 0, w: 1 / k, h: p.h }); guides.push(el) }
    const tryY = ys.map((g) => ({ g, d: Math.abs(g - top) })).sort((a, b) => a.d - b.d)[0]
    if (tryY && tryY.d < near) { top = tryY.g; const el = this.boxAt(page, 'guide'); this.put(el, { x: 0, y: tryY.g, w: p.w, h: 1 / k }); guides.push(el) }
    return { left, top }
  }

  autoScroll() {
    const el = this.preview.el
    let speed = 0
    let frame = 0
    return {
      start: (again) => { const tick = () => { if (speed) { el.scrollTop += speed; again() } frame = requestAnimationFrame(tick) }; tick() },
      at: (ev) => { const r = el.getBoundingClientRect(); const edge = 50; speed = ev.clientY < r.top + edge ? -((r.top + edge - ev.clientY) / 4) : ev.clientY > r.bottom - edge ? (ev.clientY - r.bottom + edge) / 4 : 0; speed = clamp(speed, -16, 16) },
      stop: () => cancelAnimationFrame(frame),
    }
  }

  // ------------------------------------------------------------ dropping new pictures in

  hint(ev) {
    this.unhint()
    const at = this.preview.at(ev.clientX, ev.clientY)
    const gap = at && this.nearestGap(this.findGaps(null, null, false), at)
    if (!gap) return null
    this.hinted = this.boxAt(gap.page, 'slot')
    this.put(this.hinted, { x: gap.x0, y: (gap.from + gap.to) / 2, w: gap.x1 - gap.x0, h: 0 })
    this.hinted.style.height = ''
    this.hinted.style.setProperty('--w', '60%')
    this.hinted.style.setProperty('--l', '20%')
    return { file: gap.file, offset: gap.offset }
  }

  unhint() { this.hinted?.remove(); this.hinted = null }

  key(e) {
    if (e.target.closest?.('input, textarea, select, .cm-editor, dialog, .menu') || this.drag) return
    if (!this.selected) return
    if (e.key === 'Escape') this.select(null)
    if (e.key === 'Delete' || e.key === 'Backspace') { e.preventDefault(); this.act.remove(this.selected) }
  }
}

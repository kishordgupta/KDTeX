// Shows the PDF: page canvases, zoom, and the overlay layer other code draws on.
import { readPdf } from './pdf.js'
import { $, h } from './ui.js'

export class Preview {
  constructor(el, { onLayout, onZoom }) {
    this.el = el
    this.onLayout = onLayout
    this.onZoom = onZoom
    this.pages = []
    this.zoom = 'fit'
    this.scale = 1
    this.doc = null
    this.seer = new IntersectionObserver((entries) => {
      for (const e of entries) {
        const p = this.pages.find((x) => x.el === e.target)
        if (!p) continue
        p.near = e.isIntersecting
        if (p.near) this.paint(p)
      }
    }, { root: el, rootMargin: '800px 0px' })
    let timer
    new ResizeObserver(() => { if (this.zoom === 'fit') { clearTimeout(timer); timer = setTimeout(() => this.rescale(), 60) } }).observe(el)
    el.addEventListener('wheel', (e) => {
      if (!e.ctrlKey) return
      e.preventDefault()
      this.setZoom(this.scale * Math.exp(-e.deltaY / 150), e)
    }, { passive: false })
  }

  async load(data) {
    const doc = await readPdf(data)
    const proxies = await Promise.all(Array.from({ length: doc.numPages }, (_, i) => doc.getPage(i + 1)))
    const sizes = proxies.map((p) => p.getViewport({ scale: 1 }))
    const old = this.doc
    this.doc = doc
    // Draw what is on screen before swapping it in, so the page never blinks.
    const fresh = proxies.map((proxy, i) => ({ proxy, w: sizes[i].width, h: sizes[i].height }))
    this.fit(fresh)
    const visible = this.pages.length ? fresh.filter((_, i) => this.pages[i]?.near) : fresh.slice(0, 2)
    const drawn = new Map(await Promise.all(visible.map(async (p) => [p, await this.draw(p)])))
    if (this.doc !== doc) return false

    $('.empty', this.el)?.remove()
    fresh.forEach((f, i) => {
      let p = this.pages[i]
      if (!p) {
        p = { el: h('div', { class: 'page', 'data-page': i + 1 }), layer: h('div', { class: 'layer' }), near: false }
        p.el.append(p.layer)
        this.pages.push(p)
        this.el.append(p.el)
        this.seer.observe(p.el)
      }
      Object.assign(p, f, { painted: null })
      if (drawn.has(f)) this.swap(p, drawn.get(f))
    })
    for (const p of this.pages.splice(fresh.length)) { this.seer.unobserve(p.el); p.el.remove() }
    this.size()
    for (const p of this.pages) if (p.near) this.paint(p)
    old?.loadingTask.destroy()
    return true
  }

  clear() {
    for (const p of this.pages.splice(0)) { this.seer.unobserve(p.el); p.el.remove() }
    this.doc?.loadingTask.destroy()
    this.doc = null
  }

  fit(pages = this.pages) {
    if (this.zoom !== 'fit' || !pages.length) return
    const widest = Math.max(...pages.map((p) => p.w))
    this.scale = Math.max(0.2, (this.el.clientWidth - 40) / widest)
  }

  async draw(p) {
    const scale = this.scale
    const viewport = p.proxy.getViewport({ scale: scale * Math.min(devicePixelRatio || 1, 3) })
    const canvas = document.createElement('canvas')
    canvas.width = Math.ceil(viewport.width)
    canvas.height = Math.ceil(viewport.height)
    await p.proxy.render({ canvas, viewport }).promise
    return { canvas, scale }
  }

  swap(p, { canvas, scale }) {
    p.canvas?.remove()
    p.canvas = canvas
    p.painted = scale
    p.el.prepend(canvas)
  }

  async paint(p) {
    if (p.painted === this.scale || p.drawing === this.scale) return
    p.drawing = this.scale
    const proxy = p.proxy
    try {
      const d = await this.draw(p)
      if (p.proxy === proxy && d.scale === this.scale) this.swap(p, d)
    } catch { /* the document was replaced while drawing */ } finally { p.drawing = null }
  }

  size() {
    for (const p of this.pages) { p.el.style.width = `${p.w * this.scale}px`; p.el.style.height = `${p.h * this.scale}px` }
    this.onZoom(this.scale, this.pages.length)
    this.onLayout()
  }

  rescale() {
    if (!this.pages.length) return
    const before = this.scale
    const ratio = this.el.scrollTop / before
    this.fit()
    if (Math.abs(this.scale - before) < 0.0005) return
    this.size()
    this.el.scrollTop = ratio * this.scale
    for (const p of this.pages) if (p.near) this.paint(p)
  }

  setZoom(zoom, at) {
    const before = this.scale
    this.zoom = zoom
    if (zoom === 'fit') return this.rescale()
    this.scale = Math.min(5, Math.max(0.25, zoom))
    const r = this.el.getBoundingClientRect()
    const dx = at ? at.clientX - r.left : r.width / 2
    const dy = at ? at.clientY - r.top : r.height / 2
    const k = this.scale / before
    const left = (this.el.scrollLeft + dx) * k - dx
    const top = (this.el.scrollTop + dy) * k - dy
    this.size()
    this.el.scrollLeft = left
    this.el.scrollTop = top
    clearTimeout(this.repaint)
    this.repaint = setTimeout(() => { for (const p of this.pages) if (p.near) this.paint(p) }, 120)
  }

  /** The page under a screen point (or the nearest one), and the point in page units. */
  at(clientX, clientY) {
    let best = null
    for (const [i, p] of this.pages.entries()) {
      const r = p.el.getBoundingClientRect()
      const off = Math.max(r.top - clientY, clientY - r.bottom, 0)
      if (!best || off < best.off) best = { off, page: i + 1, x: (clientX - r.left) / this.scale, y: (clientY - r.top) / this.scale }
      if (off === 0) break
    }
    return best
  }

  /** A copy of part of a page, for dragging around. */
  snapshot(page, rect) {
    const src = this.pages[page - 1]?.canvas
    const c = document.createElement('canvas')
    if (!src) return c
    const k = src.width / this.pages[page - 1].w
    c.width = Math.max(1, Math.round(rect.w * k))
    c.height = Math.max(1, Math.round(rect.h * k))
    c.getContext('2d').drawImage(src, rect.x * k, rect.y * k, rect.w * k, rect.h * k, 0, 0, c.width, c.height)
    return c
  }

  reveal(page, y) {
    const p = this.pages[page - 1]
    if (!p) return
    const top = p.el.offsetTop + y * this.scale
    if (top < this.el.scrollTop + 60 || top > this.el.scrollTop + this.el.clientHeight - 80) this.el.scrollTo({ top: top - this.el.clientHeight / 3, behavior: 'smooth' })
  }
}

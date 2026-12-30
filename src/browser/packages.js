// The LaTeX packages and fonts, as files the engine can open. A small core is always there. Everything
// else in the package set is listed, and fetched when it is first opened. Packages the set
// lacks come from a second source, by name.
import { crc32 } from './zip.js'

export const TAIL = 4096
const ROOT = '/texlive/'
const TREE = 'texmf-dist/'
const LIST = `${TREE}ls-R`
const MAP = `${TREE}texmf-var/fonts/map/pdftex/updmap/pdftex.map`
const UNICODE = 'icudt78l.dat'
const CONF = '/texlive/fonts.conf'
const LINKS = '/fonts'
const CHUNK = 2048
const FOLDER = 250000 // small folders are fetched whole, since one package's files are used together
const text = (b) => new TextDecoder('latin1').decode(b)
const bytes = (s) => Uint8Array.from(s, (c) => c.charCodeAt(0))

/** Read a bundle made by make-engine.js. */
export function unbundle(b) {
  const start = 4 + new DataView(b.buffer, b.byteOffset, b.length).getUint32(0, true)
  const head = JSON.parse(new TextDecoder().decode(b.subarray(4, start)))
  let at = start
  return { ...head, files: new Map(head.files.map(([n, size]) => [n, b.subarray(at, at += size)])) }
}

/** The files in a tar archive, without the packaging folder TeX Live puts in. */
export function untar(b) {
  const files = []
  const field = (at, n) => text(b.subarray(at, at + n)).replace(/\0.*$/s, '')
  let long = null
  for (let at = 0; at + 512 <= b.length && b[at];) {
    const size = parseInt(field(at + 124, 12).trim() || '0', 8)
    const type = field(at + 156, 1)
    const prefix = field(at + 257, 5) === 'ustar' ? field(at + 345, 155) : ''
    const name = long ?? (prefix ? `${prefix}/` : '') + field(at, 100)
    const data = b.subarray(at + 512, at + 512 + size)
    long = type === 'L' ? text(data).replace(/\0.*$/s, '') : null
    if (type === '0' || type === '') files.push([name.replace(/^(\.\/)?(texmf-dist\/)?/, ''), data.slice()])
    at += 512 + Math.ceil(size / 512) * 512
  }
  return files.filter(([n]) => !/^(tlpkg|doc|source)\//.test(n))
}

/** Files a run stopped on because they are not there. */
export function missingFiles(log) {
  const out = new Set()
  const add = (n) => { if (/^[\w@.+-]+$/.test(n) && !/\.(png|jpe?g|pdf|eps|svg|aux|bbl|toc|bib)$/i.test(n)) out.add(n) }
  for (const m of log.matchAll(/(?:File|can't find file|couldn't open style file) [`']?([^\s'`]+?)'?(?: not found|\.?$)/gm)) add(m[1].split('/').pop())
  for (const m of log.matchAll(/Font [^=\n]+=([\w.+-]+)[^\n]* not loadable: Metric/g)) add(`${m[1]}.tfm`)
  return [...out]
}

/** Packages and classes named in the sources. */
export function namedPackages(texts) {
  const out = new Set()
  for (const t of texts) {
    for (const m of t.replace(/(^|[^\\])%.*$/gm, '$1').matchAll(/\\(usepackage|RequirePackage|documentclass|LoadClass)\s*(?:\[[^\]]*\])?\s*\{([^}]*)\}/g)) {
      const ext = /class/i.test(m[1]) ? 'cls' : 'sty'
      for (const n of m[2].split(',')) if (/^\s*[\w@.+-]+\s*$/.test(n)) out.add(`${n.trim()}.${ext}`)
    }
  }
  return [...out]
}

export class Packages {
  /**
   * `range(from, to)` returns part of the package set at once, `fetchJson` and `fetchTar` read from the second
   * source, `keep(id, value)` stores what was downloaded and `saved` is what was stored before.
   */
  constructor({ index, core, range, fetchJson, fetchTar, keep = () => {}, saved = [], say = () => {} }) {
    Object.assign(this, { range, fetchJson, fetchTar, keep, say })
    this.core = core.files
    const c = index.files.get('chunks')
    this.count = c.length / 2
    this.sizes = new Array(this.count)
    this.offsets = new Array(this.count)
    this.packed = new Array(this.count)
    let at = 0
    for (let i = 0; i < this.count; i++) {
      const n = c[i * 2] | (c[i * 2 + 1] << 8)
      this.offsets[i] = at
      this.packed[i] = n & 0x8000 ? 0 : 1
      at += this.sizes[i] = n & 0x7fff
    }
    this.end = at
    this.tail = index.tail
    this.files = new Map()
    this.has = new Set()
    let start = 0
    for (const [dir, ...rest] of index.folders) {
      const folder = { from: start, to: 0, small: false }
      for (let i = 0; i < rest.length; i += 2) {
        const f = { name: dir === '.' ? rest[i] : `${dir}/${rest[i]}`, start, end: start += rest[i + 1], folder }
        if (dir[0] === '/') continue // outside the package tree
        this.files.set(f.name, f)
        this.has.add(rest[i])
      }
      folder.to = start
      const [a, b] = this.span(folder.from, folder.to)
      folder.small = !dir.includes('/fonts') && this.offsets[b] - this.offsets[a] < FOLDER
    }
    this.byStart = new Map([...this.files.values()].filter((f) => f.end > f.start).map((f) => [f.start, f]))
    this.fonts = index.fonts
    this.got = new Map() // where a chunk starts in the package set -> its bytes
    this.added = new Map() // package from the second source -> its files
    this.absent = new Set()
    this.failed = new Set()
    this.downloaded = 0
    for (const s of saved) if (s.files) this.added.set(s.name, s.files); else this.store(s.from, s.to, s.data)
    for (const files of this.added.values()) for (const [n] of files) this.has.add(n.split('/').pop())
  }

  span(start, end) { return [Math.floor(start / CHUNK), Math.floor(Math.max(start, end - 1) / CHUNK)] }

  store(a, b, data) {
    const base = this.offsets[a]
    if (data.length !== this.offsets[b] + this.sizes[b] - base) throw new Error('The package site sent something unexpected.')
    for (let i = a; i <= b; i++) this.got.set(this.offsets[i], data.subarray(this.offsets[i] - base, this.offsets[i] - base + this.sizes[i]))
  }

  /** A package set that was rebuilt would give the wrong files, so look at its end before the first download. */
  check() {
    this.right ??= crc32(this.range(this.end - TAIL, this.end)) === this.tail
    if (!this.right) throw new Error('The package site has a newer version than this copy of KDTeX, which needs to be rebuilt.')
  }

  /** Make sure a file is here before it is read. */
  need(f) {
    let [a, b] = f.folder.small ? this.span(f.folder.from, f.folder.to) : this.span(f.start, f.end)
    while (a <= b && this.got.has(this.offsets[a])) a++
    while (b >= a && this.got.has(this.offsets[b])) b--
    if (a > b) return
    this.say({ downloading: f.name.split('/').pop() })
    this.check()
    const data = this.range(this.offsets[a], this.offsets[b] + this.sizes[b])
    this.store(a, b, data)
    this.downloaded += data.length
    this.keep(`${a}-${b}`, { from: a, to: b, data })
  }

  /** Put everything in the engine's file system. */
  mount(M) {
    this.M = M
    const { FS, LZ4 } = M
    const lazy = [...this.files.values()].filter((f) => !this.core.has(f.name) && ROOT + f.name !== CONF)
    this.pack = {
      data: { subarray: (a, b) => (a >= this.end ? new Uint8Array(b - a) : this.got.get(a)) },
      cachedOffset: this.end, cachedIndexes: [-1, -1], cachedChunks: [null, null], offsets: this.offsets, sizes: this.sizes, successes: this.packed,
    }
    LZ4.loadPackage({ metadata: { files: lazy.map((f) => ({ filename: ROOT + f.name, start: f.start, end: f.end })) }, compressedData: this.pack }, false)
    const { read } = LZ4.stream_ops
    const ready = new WeakSet()
    LZ4.stream_ops.read = (stream, buffer, offset, length, position) => {
      const c = stream.node.contents
      if (!ready.has(c) && c.end > c.start && position < c.end - c.start) {
        const f = this.byStart.get(c.start)
        try { this.need(f) } catch (e) { this.failed.add(f.name.split('/').pop()); this.reason = e.message; throw new FS.ErrnoError(29) }
        ready.add(c)
      }
      return read(stream, buffer, offset, length, position)
    }
    for (const [n, data] of this.core) this.write(ROOT + n, data)
    this.unicode = 'small'
    this.list = text(this.core.get(LIST))
    this.map = text(this.core.get(MAP))
    for (const files of this.added.values()) this.install(files)
    FS.mkdir(LINKS)
  }

  write(file, data) {
    const { FS } = this.M
    const k = file.lastIndexOf('/')
    FS.createPath('/', file.slice(1, k), true, true)
    FS.writeFile(file, data)
  }

  /** Add the files of one package, where LaTeX looks for them. */
  install(files) {
    const folders = new Map()
    let maps = ''
    for (const [n, data] of files) {
      const k = n.lastIndexOf('/')
      if (k < 0) continue
      this.has.add(n.slice(k + 1))
      // The package set may have it already, and those files are read-only.
      if (this.files.has(TREE + n)) continue
      this.write(ROOT + TREE + n, data)
      folders.set(n.slice(0, k), [...(folders.get(n.slice(0, k)) ?? []), n.slice(k + 1)])
      if (/^fonts\/map\/(dvips|pdftex)\/.*\.map$/.test(n)) maps += `${text(data)}\n`
    }
    this.list += [...folders].map(([dir, names]) => `\n./${dir}:\n${names.join('\n')}\n`).join('')
    this.write(ROOT + LIST, bytes(this.list))
    if (maps) { this.map += maps; this.write(ROOT + MAP, bytes(this.map)) }
  }

  /** Look for files in the second source. Returns true if anything new was added. */
  async find(names) {
    const wanted = names.filter((n) => !this.has.has(n) && !this.absent.has(n))
    if (!wanted.length) return false
    let owner = {}
    try { owner = this.owners ??= await this.fetchJson() } catch (e) { for (const n of wanted) this.failed.add(n); this.reason = e.message; return false }
    const packages = new Set(wanted.map((n) => owner[n] ?? owner[`${n}.sty`] ?? n.replace(/\.\w+$/, '').toLowerCase()))
    let any = false
    await Promise.all([...packages].filter((p) => !this.added.has(p) && !this.absent.has(p)).map(async (name) => {
      this.say({ downloading: name })
      let tar
      try { tar = await this.fetchTar(name) } catch (e) { this.failed.add(name); this.reason = e.message; return }
      if (!tar) { this.absent.add(name); return }
      const files = untar(tar)
      this.added.set(name, files)
      this.downloaded += tar.length
      if (this.M) this.install(files)
      this.keep(`tl:${name}`, { name, files })
      any = true
    }))
    if (!this.failed.size) for (const n of wanted) if (!this.has.has(n)) this.absent.add(n)
    return any
  }

  /** Offer only the fonts the sources name: XeTeX would open every font it can see. */
  offerFonts(texts, own) {
    const { FS } = this.M
    for (const n of FS.readdir(LINKS)) if (n[0] !== '.') FS.unlink(`${LINKS}/${n}`)
    const used = new Set()
    for (const t of texts) {
      for (const m of t.matchAll(/[{"]\s*([^{}"\\\n/[\]:]{3,60}?)\s*(?=[}":/])/g)) {
        const name = m[1].toLowerCase()
        if (Object.hasOwn(this.fonts.names, name)) for (const i of this.fonts.names[name]) used.add(this.fonts.files[i])
      }
    }
    for (const n of used) FS.symlink(ROOT + n, `${LINKS}/${n.split('/').pop()}`)
    const dirs = new Set([LINKS, ...own])
    for (const files of this.added.values()) for (const [n] of files) if (/\.(otf|ttf)$/i.test(n)) dirs.add(ROOT + TREE + n.slice(0, n.lastIndexOf('/')))
    FS.writeFile(CONF, `<?xml version="1.0"?><!DOCTYPE fontconfig SYSTEM "fonts.dtd"><fontconfig>${[...dirs].map((d) => `<dir>${d.replace(/&/g, '&amp;').replace(/</g, '&lt;')}</dir>`).join('')}</fontconfig>`)
  }

  /** Most documents need little Unicode data. Some scripts and old encodings need all of it. */
  offerUnicode(texts) {
    const want = texts.some((t) => /XeTeX(linebreaklocale|inputencoding|defaultencoding)|\b(thai|lao|khmer|burmese)\b/i.test(t)) ? 'full' : 'small'
    if (want === this.unicode) return
    const { FS, LZ4 } = this.M
    FS.unlink(ROOT + UNICODE)
    if (want === 'small') this.write(ROOT + UNICODE, this.core.get(UNICODE))
    else { const { start, end } = this.files.get(UNICODE); LZ4.createNode(FS.analyzePath(ROOT.slice(0, -1)).object, UNICODE, LZ4.FILE_MODE, 0, { compressedData: this.pack, start, end }) }
    this.unicode = want
  }
}

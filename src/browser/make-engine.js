// Prepares browser/engine: the LaTeX engine and a small core of packages and fonts.
// Reads only the pieces it needs from the full 342 MB package set. Run: npm run engine
import fs from 'node:fs/promises'
import path from 'node:path'
import zlib from 'node:zlib'
import { createHash } from 'node:crypto'
import { bundle } from './bundle.js'
import { uncompress } from './lz4.js'
import { crc32 } from './zip.js'
import { TAIL } from './packages.js'

const HERE = import.meta.dirname
const OUT = path.join(HERE, 'engine')
const { packages: DATA } = JSON.parse(await fs.readFile(path.join(HERE, 'config.json'), 'utf8'))
const FROM = 'https://texlyre.github.io/texlyre-busytex/core/busytex/'
// The versions this was tested with. A different file is refused.
const PINNED = JSON.parse(await fs.readFile(path.join(HERE, 'engine-pins.json'), 'utf8').catch(() => '{}'))
const CHUNK = 2048

const sha = (b) => createHash('sha256').update(b).digest('hex')
const mb = (b) => `${(b.length / 1e6).toFixed(2)} MB`
const get = async (url, headers) => { const r = await fetch(url, { headers }); if (!r.ok) throw new Error(`${url} gave ${r.status}`); return Buffer.from(await r.arrayBuffer()) }
const pins = {}
async function pinned(name) {
  const b = await get(FROM + name)
  pins[name] = sha(b)
  if (PINNED[name] && PINNED[name] !== pins[name]) throw new Error(`${name} is not the version KDTeX was tested with. Delete browser/engine-pins.json to accept the new one.`)
  return b
}

const [script, wasm, listing] = await Promise.all(['busytex.js', 'busytex.wasm', 'texlive-extra.js'].map(pinned))

// ---- where each file is inside the package set

const js = listing.toString('utf8')
const numbers = (key) => { const i = js.indexOf(`${key}:[`) + key.length + 2; return js.slice(i, js.indexOf(']', i)).split(',').map(Number) }
const sizes = numbers('sizes')
const packed = numbers('successes')
const size = Number(/remote_package_size:(\d+)/.exec(js)[1])
const offsets = []
sizes.reduce((at, n, i) => { offsets[i] = at; return at + n }, 0)
const files = new Map()
let end = 0
for (const m of js.matchAll(/\{filename:"([^"]+)",start:([\d.e]+),end:([\d.e]+)/g)) {
  // The list only keeps sizes, so the files must follow each other without gaps.
  if (Number(m[2]) !== end) throw new Error(`${m[1]} does not start where the last file ends.`)
  end = Number(m[3])
  files.set(m[1].replace(/^\/texlive\//, ''), { start: Number(m[2]), end })
}

const spanOf = ({ start, end }) => [Math.floor(start / CHUNK), Math.floor(Math.max(start, end - 1) / CHUNK)]
/** Fetch files from the package set, joining neighbours into one request. */
async function read(names) {
  const spans = []
  for (const [a, b] of names.map((n) => { if (!files.has(n)) throw new Error(`${n} is not in the package set`); return spanOf(files.get(n)) }).sort((x, y) => x[0] - y[0])) {
    const last = spans.at(-1)
    if (last && offsets[a] - offsets[last[1]] < 60000) last[1] = Math.max(last[1], b)
    else spans.push([a, b])
  }
  const raw = new Map()
  const job = async () => {
    for (let s = spans.pop(); s; s = spans.pop()) {
      const [a, b] = s
      const from = offsets[a]
      const data = await get(DATA, { range: `bytes=${from}-${offsets[b] + sizes[b] - 1}` })
      if (data.length !== offsets[b] + sizes[b] - from) throw new Error('The package site did not return the part that was asked for.')
      for (let i = a; i <= b; i++) {
        const c = data.subarray(offsets[i] - from, offsets[i] - from + sizes[i])
        raw.set(i, packed[i] ? uncompress(c, new Uint8Array(CHUNK)) : c)
      }
    }
  }
  await Promise.all(Array.from({ length: 6 }, job))
  return new Map(names.map((n) => {
    const f = files.get(n)
    const [a, b] = spanOf(f)
    const all = Buffer.concat(Array.from({ length: b - a + 1 }, (_, k) => raw.get(a + k)))
    return [n, all.subarray(f.start - a * CHUNK, f.end - a * CHUNK)]
  }))
}

// ---- the core

/** The Unicode data without currencies, time zones, translations and dictionaries, which LaTeX rarely needs. */
function trimUnicode(b) {
  const v = new DataView(b.buffer, b.byteOffset, b.length)
  const head = v.getUint16(0, true)
  const count = v.getUint32(head, true)
  const items = Array.from({ length: count }, (_, i) => {
    const at = head + v.getUint32(head + 4 + i * 8, true)
    const end = i + 1 < count ? v.getUint32(head + 16 + i * 8, true) : b.length - head
    return [b.subarray(at, b.indexOf(0, at) + 1), b.subarray(head + v.getUint32(head + 8 + i * 8, true), head + end)]
  }).filter(([n]) => /\/brkitr\/[^/]+\.(brk|res)\0$|^[^/]+\/[^/]+\.(icu|nrm)\0$/.test(n.toString('latin1')))
  const toc = Buffer.alloc(4 + items.length * 8)
  toc.writeUInt32LE(items.length)
  let at = toc.length
  items.forEach(([n], i) => { toc.writeUInt32LE(at, 4 + i * 8); at += n.length })
  const parts = [b.subarray(0, head), toc, ...items.map((x) => x[0])]
  items.forEach(([, d], i) => {
    const gap = (16 - (at % 16)) % 16
    parts.push(Buffer.alloc(gap), d)
    toc.writeUInt32LE(at + gap, 8 + i * 8)
    at += gap + d.length
  })
  return Buffer.concat(parts)
}

/** Every name a font goes by, from its name table. */
function fontNames(b) {
  const v = new DataView(b.buffer, b.byteOffset, b.length)
  const names = new Set()
  for (let i = 0; i < v.getUint16(4); i++) {
    const row = 12 + i * 16
    if (b.toString('latin1', row, row + 4) !== 'name') continue
    const at = v.getUint32(row + 8)
    for (let k = 0; k < v.getUint16(at + 2); k++) {
      const r = at + 6 + k * 12
      if (![1, 4, 6, 16].includes(v.getUint16(r + 6))) continue
      const from = at + v.getUint16(at + 4) + v.getUint16(r + 10)
      const text = b.subarray(from, from + v.getUint16(r + 8))
      names.add((v.getUint16(r) === 1 ? text.toString('latin1') : Buffer.from(text).swap16().toString('utf16le')).trim().toLowerCase())
    }
  }
  return names
}

const MAP = 'texmf-dist/texmf-var/fonts/map/pdftex/updmap/pdftex.map'
const UNICODE = 'icudt78l.dat'
// One file per line, or a whole folder as `folder/*`, leaving out anything large.
const wanted = [...new Set((await fs.readFile(path.join(HERE, 'core-files.txt'), 'utf8')).split('\n').filter(Boolean).flatMap((l) => (
  l.endsWith('/*') ? [...files].filter(([n, f]) => path.dirname(n) === l.slice(0, -2) && f.end - f.start < 200000 && !/\.(ltx|tex|ist)$/.test(n)).map(([n]) => n) : [l])))]
const fontFiles = [...files.keys()].filter((n) => /\.(otf|ttf)$/.test(n))
const [core, fonts] = await Promise.all([read([...wanted, UNICODE]), read(fontFiles)])

core.set(UNICODE, trimUnicode(core.get(UNICODE)))
// The font map lists all of TeX Live and is read on every run. Keep the fonts that are in the set.
const have = new Set([...files.keys()].map((n) => path.basename(n)))
core.set(MAP, Buffer.from(core.get(MAP).toString('latin1').split('\n').filter((l) => {
  const needs = [...l.matchAll(/<<?\[?\s*([\w.-]+\.(?:pfb|pfa|ttf|otf|t1|t3))/g)].map((m) => m[1])
  return needs.length && l[0] !== '%' && needs.every((n) => have.has(n))
}).join('\n') + '\n', 'latin1'))

const byName = {}
for (const [file, b] of fonts) for (const n of fontNames(b)) (byName[n] ??= []).push(fontFiles.indexOf(file))

const folders = []
for (const [n, f] of files) {
  const dir = path.dirname(n)
  if (folders.at(-1)?.[0] !== dir) folders.push([dir])
  folders.at(-1).push(path.basename(n), f.end - f.start)
}
const chunks = Buffer.alloc(sizes.length * 2)
sizes.forEach((n, i) => chunks.writeUInt16LE(n | (packed[i] ? 0 : 0x8000), i * 2))

// The end of the package set moves when anything in it changes, so it tells whether this list still fits.
const last = offsets.at(-1) + sizes.at(-1)
if (last + 2 * CHUNK !== size) throw new Error(`The list covers ${last} of ${size} bytes.`) // two empty chunks follow
const tail = crc32(await get(DATA, { range: `bytes=${last - TAIL}-${last - 1}` }))

const made = {
  'busytex.js': script,
  'busytex.wasm.gz': zlib.gzipSync(wasm, { level: 9 }),
  'core.gz': bundle([...core]),
  'index.gz': bundle([['chunks', chunks]], { tail, folders, fonts: { files: fontFiles, names: byName } }),
}
await fs.rm(OUT, { recursive: true, force: true })
await fs.mkdir(OUT, { recursive: true })
for (const [n, b] of Object.entries(made)) { await fs.writeFile(path.join(OUT, n), b); console.log(n.padEnd(16), mb(b)) }
const version = sha(Buffer.concat(Object.values(made))).slice(0, 12)
await fs.writeFile(path.join(OUT, 'engine.json'), JSON.stringify({ version, set: pins['texlive-extra.js'].slice(0, 12), files: Object.fromEntries(Object.entries(made).map(([n, b]) => [n, b.length])) }, null, 1))
await fs.writeFile(path.join(HERE, 'engine-pins.json'), `${JSON.stringify(pins, null, 2)}\n`)
console.log(`${core.size} core files, ${files.size} in the full set, ${Object.keys(byName).length} font names. Engine ${version}`)

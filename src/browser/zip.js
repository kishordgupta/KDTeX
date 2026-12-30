const TABLE = Uint32Array.from({ length: 256 }, (_, n) => { for (let k = 0; k < 8; k++) n = n & 1 ? 0xedb88320 ^ (n >>> 1) : n >>> 1; return n >>> 0 })
export function crc32(b) { let c = -1; for (const x of b) c = TABLE[(c ^ x) & 255] ^ (c >>> 8); return (c ^ -1) >>> 0 }

/** A .zip of `[name, bytes, time]` rows, stored without compression. */
export function zip(rows) {
  const parts = []
  const list = []
  let at = 0
  for (const [name, data, time] of rows) {
    const n = new TextEncoder().encode(name)
    const d = new Date(time)
    const stamp = [(d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1), (Math.max(0, d.getFullYear() - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate()]
    const about = [20, 0x800, 0, ...stamp] // 0x800: names are UTF-8
    const head = new DataView(new ArrayBuffer(30))
    const entry = new DataView(new ArrayBuffer(46))
    const sum = crc32(data)
    const fill = (v, from) => {
      about.forEach((x, i) => v.setUint16(from + i * 2, x, true))
      v.setUint32(from + 10, sum, true)
      v.setUint32(from + 14, data.length, true)
      v.setUint32(from + 18, data.length, true)
      v.setUint16(from + 22, n.length, true)
    }
    head.setUint32(0, 0x04034b50, true)
    fill(head, 4)
    entry.setUint32(0, 0x02014b50, true)
    entry.setUint16(4, 20, true)
    fill(entry, 6)
    entry.setUint32(42, at, true)
    parts.push(head, n, data)
    list.push(entry, n)
    at += 30 + n.length + data.length
  }
  const size = list.reduce((s, x) => s + x.byteLength, 0)
  const end = new DataView(new ArrayBuffer(22))
  end.setUint32(0, 0x06054b50, true)
  end.setUint16(8, rows.length, true)
  end.setUint16(10, rows.length, true)
  end.setUint32(12, size, true)
  end.setUint32(16, at, true)
  return new Blob([...parts, ...list, end], { type: 'application/zip' })
}

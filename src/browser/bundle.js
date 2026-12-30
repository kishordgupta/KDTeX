import zlib from 'node:zlib'

/** `[name, bytes]` rows as one gzipped file: a list of what is inside, then the contents. packages.js reads it. */
export function bundle(entries, extra) {
  const head = Buffer.from(JSON.stringify({ ...extra, files: entries.map(([n, b]) => [n, b.length]) }))
  const length = Buffer.alloc(4)
  length.writeUInt32LE(head.length)
  return zlib.gzipSync(Buffer.concat([length, head, ...entries.map((e) => e[1])]), { level: 9 })
}

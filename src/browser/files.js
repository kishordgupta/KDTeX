// What build.js packed into kdtex.js ahead of the app: text as it is, everything else as base64.
export const packed = globalThis.KDTEX_FILES

/** A page opened from disk may not start a worker from a file, but may from memory. */
export function startWorker(...scripts) {
  const url = URL.createObjectURL(new Blob(scripts.map((s) => `${packed[s]}\n`), { type: 'text/javascript' }))
  const worker = new Worker(url)
  setTimeout(() => URL.revokeObjectURL(url), 60000)
  return worker
}

export function decode(base64) {
  if (Uint8Array.fromBase64) return Uint8Array.fromBase64(base64)
  const s = atob(base64)
  const b = new Uint8Array(s.length)
  for (let i = 0; i < s.length; i++) b[i] = s.charCodeAt(i)
  return b
}

/** Everything a stream gives. */
export const whole = async (stream) => new Uint8Array(await new Response(stream).arrayBuffer())
export function unzip(bytes) {
  // Not through a Blob: Safari does not read those back on a page opened from disk.
  const { readable, writable } = new DecompressionStream('gzip')
  const to = writable.getWriter()
  to.write(bytes).then(() => to.close()).catch(() => {}) // reading reports it
  return whole(readable)
}

/** Unpack one LZ4 block into `out`, and return the part that was filled. */
export function uncompress(src, out) {
  let i = 0
  let o = 0
  while (i < src.length) {
    const token = src[i++]
    let n = token >> 4
    if (n === 15) for (let b = 255; b === 255;) n += b = src[i++]
    for (const end = i + n; i < end;) out[o++] = src[i++]
    if (i >= src.length) break
    const back = src[i++] | (src[i++] << 8)
    n = (token & 15) + 4
    if (n === 19) for (let b = 255; b === 255;) n += b = src[i++]
    if (!back || back > o) throw new Error('Damaged package data.')
    for (; n; n--, o++) out[o] = out[o - back]
  }
  return out.subarray(0, o)
}

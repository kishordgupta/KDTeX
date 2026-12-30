/** Rewrite TeX's own log as `error: file:line: text` lines, the way Tectonic reports. */
export function report(log) {
  const out = []
  const stack = []
  const rows = log.split('\n')
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i]
    const at = /^(?:\.\/)?([^\s:()]+\.\w+):(\d+): (.*)$/.exec(row)
    if (at || /^! /.test(row)) {
      const text = at ? at[3] : row.slice(2)
      if (/^(Emergency stop|==> Fatal error)/.test(text) || /^ ==> /.test(text)) {
        // A missing package is reported without its place, which only this line has.
        const last = out.at(-1)
        if (at && /^error: (?!\S+:\d+: )/.test(last ?? '')) out[out.length - 1] = last.replace('error: ', `error: ${at[1]}:${at[2]}: `)
        else if (!out.some((l) => l.startsWith('error'))) out.push(`error: ${at ? `${at[1]}:${at[2]}: ` : ''}LaTeX stopped here and could not go on.`)
      } else out.push(`error: ${at ? `${at[1]}:${at[2]}: ` : ''}${text.replace(/\.$/, '')}`)
      continue
    }
    if (/^(Over|Under)full \\[hv]box/.test(row)) {
      const line = /lines? (\d+)/.exec(row)
      const file = stack.findLast((f) => f)
      if (line && file) out.push(`warning: ${file}:${line[1]}: ${row}`)
      // The text of the box follows, which may hold brackets of its own.
      while (i + 1 < rows.length && rows[i + 1] !== '' && !/^(Over|Under)full/.test(rows[i + 1])) i++
      continue
    }
    for (const m of row.matchAll(/\(((?:\.\/|\/)?[^\s()<>{}"',]+\.\w+)?|\)/g)) {
      if (m[0] === ')') stack.pop()
      else stack.push(m[1] ? (m[1].startsWith('/') ? null : m[1].replace(/^\.\//, '')) : stack.at(-1) ?? null)
    }
  }
  return out.join('\n')
}

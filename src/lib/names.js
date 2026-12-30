// Rules for project and file names, and which file to compile. Shared by the server and the browser-only version.
export const PROJECT_RULE = 'Use letters, numbers, spaces and dashes in project names.'
export const FILE_RULE = 'That is not a valid file name.'
export const projectName = (n) => /^[\p{L}\p{N}][\p{L}\p{N} _.()&+-]{0,80}$/u.test(n) && !n.endsWith('.')
export const fileName = (n) => Boolean(n) && !/[\0\\]/.test(n) && !n.split('/').some((p) => p.startsWith('.') || !p)

/** The file to compile: the chosen one, or the one that has a \documentclass line. */
export async function mainOf(paths, read, chosen) {
  if (chosen && paths.includes(chosen)) return chosen
  const roots = []
  for (const f of paths) if (/\.tex$/i.test(f) && /^[^%\n]*\\documentclass/m.test(await read(f))) roots.push(f)
  return roots.find((f) => f === 'main.tex') ?? roots[0] ?? null
}
export const byName = (a, b) => a.path.localeCompare(b.path, undefined, { numeric: true })
export const NO_MAIN = { ok: false, hasPdf: false, messages: [{ level: 'error', file: null, line: null, text: 'No file here has a \\documentclass line, so there is nothing to compile.' }], log: '', objects: [], blocks: [], lines: [] }

// The compiler, away from the page so typing and dragging stay smooth. The page starts it with
// everything it needs, and stores what it downloads.
import { XzReadableStream } from 'xz-decompress'
import { Packages, unbundle } from './packages.js'
import { decode, unzip, whole } from './files.js'
import { Tex } from './tex.js'

const LOST = 'The package site could not be reached. Check your internet connection.'
const keep = (id, value) => postMessage({ keep: [id, value] })

async function begin({ files, from, saved }) {
  const [index, core, wasm] = await Promise.all([
    unzip(decode(files['index.gz'])).then(unbundle), unzip(decode(files['core.gz'])).then(unbundle),
    unzip(decode(files['busytex.wasm.gz'])).then((b) => WebAssembly.compile(b)),
  ])
  const packages = new Packages({
    index, core, keep, saved: saved.filter((s) => !s.owners), say: ({ downloading }) => postMessage({ downloading }),
    // TeX reads files in the middle of a run, so this has to wait for the answer.
    range(a, b) {
      const x = new XMLHttpRequest()
      x.open('GET', from.packages, false)
      x.responseType = 'arraybuffer'
      x.setRequestHeader('Range', `bytes=${a}-${b - 1}`)
      try { x.send() } catch { throw new Error(LOST) }
      if (x.status !== 206) throw new Error(`The package site answered ${x.status}.`)
      return new Uint8Array(x.response)
    },
    fetchJson: async () => {
      const known = saved.find((s) => s.owners)
      if (known) return known.owners
      const r = await fetch(`${from.more}/bundles/file-to-package.json`).catch(() => null)
      if (!r?.ok) throw new Error(r ? `The package site answered ${r.status}.` : LOST)
      const owners = await r.json()
      keep('owners', { owners })
      return owners
    },
    fetchTar: async (name) => {
      const r = await fetch(`${from.more}/api/texlive/${encodeURIComponent(name)}?tlYear=2026`).catch(() => { throw new Error(LOST) })
      if (r.status === 404 || r.status === 400) return null
      if (!r.ok) throw new Error(`The package site answered ${r.status}.`)
      return whole(new XzReadableStream(r.body))
    },
  })
  return Tex.start(self.busytex, wasm, packages)
}

let give
let engine = new Promise((resolve) => { give = resolve }).then(begin)
engine.catch(() => {}) // the first job reports it
const jobs = {
  compile: (tex, what) => tex.compile(what),
  export: (tex, what) => tex.export(what),
  forget: (tex, project) => { tex.forget(project) },
}
let last = Promise.resolve()
onmessage = ({ data: { begin: what, id, job, input } }) => {
  if (what) return give(what)
  last = last.then(async () => {
    let tex
    try {
      tex = await engine
      postMessage({ id, value: await jobs[job](tex, input) })
    } catch (e) {
      // Running out of memory or crashing inside TeX leaves it unusable, and the page starts a new one.
      const crashed = e instanceof WebAssembly.RuntimeError || e?.name === 'ExitStatus'
      postMessage({ id, error: crashed ? 'LaTeX crashed on this document. Undo your last change and compile again.' : e?.message || String(e), broken: crashed || !tex })
    }
  })
}

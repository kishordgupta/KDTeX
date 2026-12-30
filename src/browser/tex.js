// Runs XeTeX in WebAssembly: as many passes as the document needs, BibTeX, and the PDF step.
import { missingFiles, namedPackages } from './packages.js'
import { report } from './texlog.js'
import { prepare, parseMessages, compileWith, isSource } from '../lib/page.js'

const PROJECT = '/home/web_user/project_dir'
const FORMAT = '/texlive/texmf-dist/texmf-var/web2c/xetex/xelatex.fmt'
const HEAP = 2 ** 26
const INCH = 4736287 // in TeX's smallest unit
const PASSES = 5
const MADE = /\.(pdf|xdv|log|blg|synctex|lxpos)$/i
const ENV = {
  TEXMFDIST: '/texlive/texmf-dist', TEXMFVAR: '/texlive/texmf-dist/texmf-var', TEXMFCACHE: '/texlive/texmf-dist/texmf-var', TEXMFCNF: '/texlive/texmf-dist/web2c',
  FONTCONFIG_PATH: '/texlive', FONTCONFIG_FILE: '/texlive/fonts.conf', ICU_DATA: '/texlive/', TEXLIVE_REMOTE_ENDPOINT: '',
  max_print_line: '9999', error_line: '254', half_error_line: '238', // BibTeX refuses lines of 20000 or more
}
// A clear pixel, to stand in for a picture that is missing.
const BLANK = Uint8Array.from(atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg=='), (c) => c.charCodeAt(0))
const latin = (b) => (b ? new TextDecoder('latin1').decode(b) : '')
const same = (a, b) => a.length === b.length && a.every((x, i) => x === b[i])

export class Tex {
  /** `factory` is what busytex.js defines and `wasm` the compiled module. */
  static async start(factory, wasm, packages) {
    const tex = new Tex()
    tex.packages = packages
    tex.said = ''
    tex.kept = new Map() // project -> the .aux and similar files of its last run
    const config = {
      thisProgram: '/bin/busytex', noInitialRun: true, print: (t) => { tex.said += `${t}\n` }, printErr: (t) => { tex.said += `${t}\n` },
      preRun: [() => { Object.assign(config.ENV, ENV); config.FS.createPath('/', PROJECT.slice(1), true, true); config.FS.createPath('/', 'bin', true, true); config.FS.writeFile('/bin/busytex', ''); packages.mount(config) }],
      instantiateWasm: (imports, done) => { WebAssembly.instantiate(wasm, imports).then(done, tex.failed); return {} },
    }
    tex.M = await new Promise((resolve, reject) => { tex.failed = reject; factory(config).then(resolve, reject) })
    tex.clean = tex.M.HEAPU8.slice(0, HEAP)
    return tex
  }

  run(...args) {
    const { M } = this
    this.said = ''
    const open = new Set(M.FS.streams.filter(Boolean).map((s) => s.fd))
    try {
      const code = M.callMain(args)
      M._flush_streams()
      return code
    } finally {
      for (const s of M.FS.streams) if (s && !open.has(s.fd)) M.FS.close(s)
      // Every program expects to start with fresh memory.
      M.HEAPU8.fill(0)
      M.HEAPU8.set(this.clean)
    }
  }

  file(name) { const { FS } = this.M; return FS.analyzePath(`${PROJECT}/${name}`).exists ? FS.readFile(`${PROJECT}/${name}`) : null }

  /** Everything LaTeX wrote for its own next run. */
  leftovers(inputs) {
    const { FS } = this.M
    const out = new Map()
    const walk = (dir) => {
      for (const n of FS.readdir(PROJECT + (dir && `/${dir}`))) {
        if (n === '.' || n === '..') continue
        const rel = dir ? `${dir}/${n}` : n
        if (FS.isDir(FS.stat(`${PROJECT}/${rel}`).mode)) walk(rel)
        else if (!inputs.has(rel) && !MADE.test(rel)) out.set(rel, this.file(rel))
      }
    }
    walk('')
    return out
  }

  open(files, kept) {
    const { FS } = this.M
    FS.chdir('/')
    if (FS.lookupPath(PROJECT).node.mounted || this.mounted) FS.unmount(PROJECT)
    FS.mount(FS.filesystems.MEMFS, {}, PROJECT)
    this.mounted = true
    for (const [name, data] of [...files, ...kept]) this.put(name, data)
    FS.chdir(PROJECT)
  }

  put(name, data) {
    const { FS } = this.M
    const k = name.lastIndexOf('/')
    if (k > 0) FS.createPath(PROJECT, name.slice(0, k), true, true)
    FS.writeFile(`${PROJECT}/${name}`, data)
  }

  async build({ project, main, files }, tracked) {
    const { packages } = this
    const key = `${project}\n${main}\n${tracked}`
    const texts = files.filter(([n]) => isSource(n)).map(([n, d]) => [n, typeof d === 'string' ? d : new TextDecoder().decode(d)])
    const { sources, written } = prepare(texts, main, tracked)
    const inputs = new Map([...files, ...written])
    const words = files.filter(([n]) => isSource(n) || /\.(sty|cls)$/i.test(n)).map(([, d]) => (typeof d === 'string' ? d : new TextDecoder().decode(d)))
    packages.failed.clear()
    const mine = new Set([...inputs.keys()].map((n) => n.split('/').pop()))
    await packages.find(namedPackages(words).filter((n) => !mine.has(n)))
    packages.offerUnicode(words)
    this.open(inputs, this.kept.get(key) ?? [])
    packages.offerFonts(words, new Set([...inputs.keys()].filter((n) => /\.(otf|ttf)$/i.test(n)).map((n) => (n.includes('/') ? `${PROJECT}/${n.slice(0, n.lastIndexOf('/'))}` : PROJECT))))

    const job = main.split('/').pop().replace(/\.[^.]+$/, '')
    let log = ''
    let references = ''
    const latex = () => {
      this.run('xelatex', ...(tracked ? ['-synctex=-1'] : []), '-no-shell-escape', '-interaction=batchmode', '-file-line-error', '-no-pdf', `-fmt=${FORMAT}`, main)
      log = latin(this.file(`${job}.log`))
    }
    const settle = async () => {
      let before = this.leftovers(inputs)
      for (let pass = 1; pass <= PASSES; pass++) {
        latex()
        // Packages can ask for more packages, so this may take a few turns.
        for (let turn = 0; turn < 20 && !packages.failed.size && (await packages.find(missingFiles(log).filter((n) => !mine.has(n)))); turn++) latex()
        if (packages.failed.size) return
        const problem = this.bibliography(job, inputs, references)
        if (problem !== null) references = problem
        const after = this.leftovers(inputs)
        if (after.size === before.size && [...after].every(([n, d]) => before.has(n) && same(d, before.get(n)))) return
        before = after
      }
    }
    await settle()
    const broken = () => !this.file(`${job}.xdv`)
    if (broken() && this.kept.has(key) && !packages.failed.size) {
      // Files from an earlier version of the document can stop a run. Start over without them.
      this.kept.delete(key)
      this.open(inputs, [])
      await settle()
    }
    if (packages.failed.size) {
      const names = [...packages.failed].join(', ')
      throw new Error(`Couldn’t download ${names}. ${packages.reason}`)
    }
    if (broken()) this.kept.delete(key)
    else this.kept.set(key, this.leftovers(inputs))

    let pdf = null
    for (let tries = 0; tries < 30 && !pdf && !broken(); tries++) {
      this.run('xdvipdfmx', '-q', '-o', `${job}.pdf`, `${job}.xdv`)
      const made = this.file(`${job}.pdf`)
      if (made && /%%EOF\s*$/.test(latin(made.subarray(-32)))) pdf = made
      // A missing picture is reported as an error already. It should not cost the whole PDF.
      const gone = /Could not find file: (.+)/.exec(this.said)?.[1]
      if (!pdf && (!gone || this.file(gone))) break
      if (gone) this.put(gone, BLANK)
    }
    const extra = this.file(`${job}.bcf`) ? '\nerror: This bibliography needs Biber, which the browser version doesn’t have. Use \\usepackage[backend=bibtex]{biblatex}' : ''
    const said = report(log) + extra
    const output = said + (pdf || broken() || /^error/m.test(said) ? '' : '\nerror: The pages could not be turned into a PDF. An image may be damaged or in a format LaTeX can’t use.')
    const messages = parseMessages(output, log, files.map(([n]) => n))
    const known = new Set(texts.map(([n]) => n))
    return {
      output, log, pdf, messages, errors: messages.filter((m) => m.level === 'error').length,
      sources, origin: INCH, marks: latin(this.file(`${job}.lxpos`)), sync: latin(this.file(`${job}.synctex`)),
      resolve: (p) => { const n = p.replace(`${PROJECT}/`, '').replace(/^(\.\/)+/, ''); return known.has(n) ? n : null },
    }
  }

  /** Run BibTeX when the citations or the references changed. Returns what it worked from, or null. */
  bibliography(job, inputs, last) {
    const aux = latin(this.file(`${job}.aux`))
    if (!/\\bibdata\{/.test(aux)) return null
    const cites = [...aux.matchAll(/^\\(?:citation|bibdata|bibstyle|@input)\{.*$/gm)].map((m) => m[0]).join('\n')
    const from = cites + [...inputs].filter(([n]) => /\.bib$/i.test(n)).map(([n, d]) => `${n} ${typeof d === 'string' ? d : latin(d)}`).join('\n')
    if (from === last) return null
    this.run('bibtex8', '--8bit', job)
    return from
  }

  compile(what) { return compileWith((tracked) => this.build(what, tracked), what.main) }

  /** A build with no position marks at all, for the PDF you keep. */
  async export(what) { return (await this.build(what, false)).pdf }

  forget(project) { for (const k of this.kept.keys()) if (k.startsWith(`${project}\n`)) this.kept.delete(k) }
}

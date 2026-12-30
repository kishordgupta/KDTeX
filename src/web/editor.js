// The source editor: CodeMirror set up for LaTeX.
import { basicSetup } from 'codemirror'
import { EditorState, StateEffect, StateField, Prec } from '@codemirror/state'
import { EditorView, Decoration, keymap } from '@codemirror/view'
import { StreamLanguage, HighlightStyle, syntaxHighlighting } from '@codemirror/language'
import { stex } from '@codemirror/legacy-modes/mode/stex'
import { indentWithTab } from '@codemirror/commands'
import { snippetCompletion } from '@codemirror/autocomplete'
import { tags as t } from '@lezer/highlight'

const colors = HighlightStyle.define([
  { tag: [t.tagName, t.keyword], color: 'light-dark(#b50e29, #ff8d9b)' },
  { tag: t.comment, color: 'light-dark(#7a7471, #8f8986)', fontStyle: 'italic' },
  { tag: [t.atom, t.string], color: 'light-dark(#7d5800, #f6d57a)' },
  { tag: t.number, color: 'light-dark(#333f48, #c9c3c1)' },
  { tag: [t.special(t.variableName), t.standard(t.variableName)], color: 'light-dark(#3d5a34, #a9c79f)' },
  { tag: t.bracket, color: 'light-dark(#7a7471, #9a9491)' },
  { tag: t.invalid, color: 'light-dark(#a80c25, #ff8d9b)', textDecoration: 'underline' },
])

const flash = StateEffect.define({ map: (v, m) => v && { from: m.mapPos(v.from), to: m.mapPos(v.to) } })
const flashField = StateField.define({
  create: () => Decoration.none,
  update(deco, tr) {
    deco = deco.map(tr.changes)
    for (const e of tr.effects) {
      if (!e.is(flash)) continue
      if (!e.value) { deco = Decoration.none; continue }
      const marks = []
      const doc = tr.state.doc
      for (let n = doc.lineAt(e.value.from).number, last = doc.lineAt(e.value.to).number; n <= last && marks.length < 400; n++) marks.push(Decoration.line({ class: 'cm-flash' }).range(doc.line(n).from))
      deco = Decoration.set(marks)
    }
    return deco
  },
  provide: (f) => EditorView.decorations.from(f),
})

const ENVS = ['figure', 'table', 'equation', 'equation*', 'align', 'align*', 'itemize', 'enumerate', 'description', 'center', 'abstract', 'quote', 'verbatim', 'minipage', 'tikzpicture', 'theorem', 'proof', 'frame']
const PLAIN = ['maketitle', 'tableofcontents', 'centering', 'newpage', 'clearpage', 'item', 'linewidth', 'textwidth', 'hline', 'toprule', 'midrule', 'bottomrule', 'noindent', 'appendix', 'today', 'ldots', 'quad', 'left', 'right', 'infty', 'partial', 'nabla', 'times', 'cdot', 'leq', 'geq', 'neq', 'approx', 'alpha', 'beta', 'gamma', 'delta', 'epsilon', 'theta', 'lambda', 'mu', 'pi', 'sigma', 'phi', 'omega', 'Delta', 'Sigma', 'Omega', 'rightarrow', 'Rightarrow']
const SNIPPETS = [
  ['section', '\\section{${title}}'], ['subsection', '\\subsection{${title}}'], ['subsubsection', '\\subsubsection{${title}}'],
  ['textbf', '\\textbf{${text}}'], ['textit', '\\textit{${text}}'], ['emph', '\\emph{${text}}'], ['texttt', '\\texttt{${text}}'], ['underline', '\\underline{${text}}'],
  ['ref', '\\ref{${label}}'], ['eqref', '\\eqref{${label}}'], ['cite', '\\cite{${key}}'], ['label', '\\label{${name}}'], ['caption', '\\caption{${text}}'], ['footnote', '\\footnote{${text}}'],
  ['frac', '\\frac{${a}}{${b}}'], ['sqrt', '\\sqrt{${x}}'], ['sum', '\\sum_{${i=1}}^{${n}}'], ['int', '\\int_{${a}}^{${b}}'], ['mathbf', '\\mathbf{${x}}'], ['mathrm', '\\mathrm{${x}}'],
  ['includegraphics', '\\includegraphics[width=${0.8}\\linewidth]{${file}}'], ['usepackage', '\\usepackage{${name}}'], ['input', '\\input{${file}}'], ['href', '\\href{${url}}{${text}}'], ['url', '\\url{${url}}'],
  ['begin', '\\begin{${name}}\n\t${}\n\\end{${name}}'],
]
const commands = [
  ...SNIPPETS.map(([label, s]) => snippetCompletion(s, { label: `\\${label}`, type: 'keyword', boost: 1 })),
  ...PLAIN.map((c) => ({ label: `\\${c}`, type: 'keyword' })),
  ...ENVS.map((e) => snippetCompletion(`\\begin{${e}}\n\t\${}\n\\end{${e}}`, { label: `\\begin{${e}}`, type: 'type' })),
]

function completions(info) {
  return (cx) => {
    const arg = cx.matchBefore(/\\(?:\w*ref|\w*cite\w*|includegraphics|input|include|bibliography|addbibresource|begin|end)\*?(?:\[[^\]\n]*\])?\{[^{}\n]*/)
    if (arg) {
      const name = /^\\(\w+)/.exec(arg.text)[1]
      const typed = /[^{,\s]*$/.exec(arg.text)[0]
      const list = /ref$/.test(name) ? info('labels') : /cite/.test(name) ? info('cites') : name === 'includegraphics' ? info('images') : /^bib|bibres/.test(name) ? info('bibs') : /^in/.test(name) ? info('tex') : ENVS
      return { from: cx.pos - typed.length, options: list.map((label) => ({ label, type: 'variable' })), validFor: /^[^{},]*$/ }
    }
    const word = cx.matchBefore(/\\[a-zA-Z]*(\{[a-z*]*)?/)
    return word ? { from: word.from, options: commands, validFor: /^\\[a-zA-Z]*(\{[a-z*]*\}?)?$/ } : null
  }
}

export class Editor {
  constructor(parent, { onChange, info, keys }) {
    const language = StreamLanguage.define(stex)
    this.extensions = [
      Prec.high(keymap.of(keys)),
      basicSetup,
      keymap.of([indentWithTab]),
      EditorView.lineWrapping,
      syntaxHighlighting(colors),
      flashField,
      EditorView.updateListener.of((u) => { if (u.docChanged) onChange(u.changes) }),
    ]
    this.tex = [language, language.data.of({ autocomplete: completions(info), commentTokens: { line: '%' } })]
    this.view = new EditorView({ parent, state: this.state('', '') })
  }

  state(text, path) {
    return EditorState.create({ doc: text, extensions: /\.(tex|ltx|sty|cls|bib)$/i.test(path) ? [this.extensions, this.tex] : this.extensions })
  }

  /** Bring a range into view and tint it for a moment. */
  reveal(from, to, focus) {
    const { view } = this
    const max = view.state.doc.length
    from = Math.min(from, max)
    to = Math.min(to, max)
    view.dispatch({ effects: [EditorView.scrollIntoView(from, { y: 'center' }), flash.of({ from, to })], ...(focus ? { selection: { anchor: from } } : {}) })
    if (focus) view.focus()
    clearTimeout(this.timer)
    this.timer = setTimeout(() => view.dispatch({ effects: flash.of(null) }), focus ? 1600 : 2600)
  }

  wrap(before, after) {
    const { view } = this
    const { from, to } = view.state.selection.main
    view.dispatch({ changes: [{ from, insert: before }, { from: to, insert: after }], selection: { anchor: from + before.length, head: to + before.length }, userEvent: 'input' })
    view.focus()
    return true
  }
}

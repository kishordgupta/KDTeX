export const $ = (s, el = document) => el.querySelector(s)

export function h(tag, props = {}, ...kids) {
  const el = document.createElement(tag)
  for (const [k, v] of Object.entries(props)) {
    if (v === undefined || v === null || v === false) continue
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v)
    else if (k === 'class') el.className = v
    else if (k === 'style') Object.assign(el.style, v)
    else el.setAttribute(k, v === true ? '' : v)
  }
  el.append(...kids.flat().filter((k) => k !== null && k !== undefined && k !== false))
  return el
}

export function icon(name) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
  svg.setAttribute('class', 'i')
  const use = document.createElementNS('http://www.w3.org/2000/svg', 'use')
  use.setAttribute('href', `#i-${name}`)
  svg.append(use)
  return svg
}

let toastTimer
export function toast(text, ms = 4500) {
  const el = $('#toast')
  el.textContent = text
  el.hidden = false
  clearTimeout(toastTimer)
  toastTimer = setTimeout(() => { el.hidden = true }, ms)
}

let openMenu = null
export function closeMenu() { openMenu?.remove(); openMenu = null }
/** items: { label, run, current, danger } | '-' | Node */
export function menu(anchor, items) {
  const again = openMenu?.anchor === anchor
  closeMenu()
  if (again) return
  const el = h('div', { class: 'menu', role: 'menu' }, items.map((it) => {
    if (it === '-') return h('hr')
    if (it instanceof Node) return it
    return h('button', { role: 'menuitem', class: it.danger && 'danger', 'aria-current': it.current && 'true', onclick: () => { closeMenu(); it.run() } }, it.label)
  }))
  el.anchor = anchor
  document.body.append(el)
  const r = anchor.getBoundingClientRect()
  el.style.left = `${Math.max(8, Math.min(r.left, innerWidth - el.offsetWidth - 8))}px`
  el.style.top = `${r.bottom + 4 + el.offsetHeight > innerHeight ? Math.max(8, r.top - el.offsetHeight - 4) : r.bottom + 4}px`
  openMenu = el
  $('button', el)?.focus({ preventScroll: true })
}
document.addEventListener('pointerdown', (e) => { if (openMenu && !openMenu.contains(e.target) && !openMenu.anchor.contains(e.target)) closeMenu() })
document.addEventListener('keydown', (e) => {
  if (!openMenu) return
  if (e.key === 'Escape') { const a = openMenu.anchor; closeMenu(); a.focus() }
  if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
    e.preventDefault()
    const all = [...openMenu.querySelectorAll('button')]
    all[(all.indexOf(document.activeElement) + (e.key === 'ArrowDown' ? 1 : -1) + all.length) % all.length]?.focus()
  }
})

/** Ask for a name, or just for a yes. `run` may throw; its message is shown in the dialog. */
export function ask({ title, text, value, action, danger, run }) {
  const input = value === undefined ? null : h('input', { type: 'text', value, 'aria-label': title, spellcheck: 'false' })
  const err = h('p', { class: 'err', role: 'alert' })
  err.hidden = true
  const go = h('button', { class: `btn ${danger ? 'danger' : 'primary'}` }, action)
  const form = h('form', { method: 'dialog' }, h('h3', {}, title), text && h('p', {}, text), input, err,
    h('div', { class: 'actions' }, h('button', { class: 'btn', type: 'button', onclick: () => box.close() }, 'Cancel'), go))
  const box = h('dialog', { onclose: () => box.remove() }, form)
  form.addEventListener('submit', async (e) => {
    e.preventDefault()
    try { await run(input?.value.trim()); box.close() } catch (x) { err.textContent = x.message; err.hidden = false }
  })
  document.body.append(box)
  box.showModal()
  if (input) { input.focus(); const dot = value.lastIndexOf('.'); input.setSelectionRange(value.lastIndexOf('/') + 1, dot > 0 ? dot : value.length) } else go.focus()
}

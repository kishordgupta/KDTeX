async function call(method, path, body) {
  let r
  try { r = await fetch(`/api/${path}`, { method, body, headers: { 'x-galley': '1' }, keepalive: method === 'PUT' && (body?.length ?? body?.size ?? 0) < 60000 }) } catch { throw new Error('KDTeX’s server is not running. Start it again with npm start.') }
  if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error ?? `Request failed (${r.status}).`)
  return r
}
const p = (name) => `projects/${encodeURIComponent(name)}`
const f = (name, file) => `${p(name)}/file?path=${encodeURIComponent(file)}`
const body = JSON.stringify

export const api = {
  projects: () => call('GET', 'projects').then((r) => r.json()),
  create: (name, template) => call('POST', 'projects', body({ name, template })).then((r) => r.json()),
  open: (name) => call('GET', p(name)).then((r) => r.json()),
  change: (name, what) => call('PATCH', p(name), body(what)),
  removeProject: (name) => call('DELETE', p(name)),
  read: (name, file) => call('GET', f(name, file)).then((r) => r.text()),
  write: (name, file, data, fresh) => call('PUT', f(name, file) + (fresh ? '&new' : ''), data).then((r) => r.json()),
  rename: (name, file, to) => call('PATCH', f(name, file), body({ to })),
  remove: (name, file) => call('DELETE', f(name, file)),
  compile: (name) => call('POST', `${p(name)}/compile`).then((r) => r.json()),
  pdf: (name) => call('GET', `${p(name)}/pdf`).then((r) => r.arrayBuffer()),
  export: (name) => call('GET', `${p(name)}/export`).then((r) => r.blob()),
  url: async (name, file) => `/api/${f(name, file)}&t=${Date.now()}`,
  /** What happens to things you delete. */
  deleted: 'It moves to the .trash folder next to your projects.',
  /** Set by the page, to show what a compile is waiting for. */
  progress: () => {},
  /** More items for the project menu. */
  extras: () => [],
}

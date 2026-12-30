// The browser's own storage: projects and their files, and packages that were downloaded.
const opened = new Promise((resolve, reject) => {
  const r = indexedDB.open('galley', 1) // the app's first name, kept so older projects are still found
  r.onupgradeneeded = () => {
    r.result.createObjectStore('projects') // name -> { main }
    r.result.createObjectStore('info') // [project, path] -> { size, mtime }
    r.result.createObjectStore('files') // [project, path] -> Uint8Array
    r.result.createObjectStore('packages') // id -> what was downloaded
  }
  r.onsuccess = () => { r.result.onversionchange = () => r.result.close(); resolve(r.result) }
  r.onerror = () => reject(new Error('This browser is not letting KDTeX store files. Private windows often block it.'))
})
opened.catch(() => {})

const done = (r) => new Promise((resolve, reject) => { r.onsuccess = () => resolve(r.result); r.onerror = () => reject(r.error) })

/** Do several things in one step: either all of them happen or none. */
export async function transact(stores, mode, work) {
  const t = (await opened).transaction(stores, mode)
  const finished = new Promise((resolve, reject) => {
    t.oncomplete = resolve
    t.onabort = t.onerror = () => reject(t.error?.name === 'QuotaExceededError' ? new Error('The browser has no room left for this. Delete some files or projects first.') : t.error ?? new Error('That could not be saved.'))
  })
  finished.catch(() => {})
  let result
  try { result = await work(Object.fromEntries([stores].flat().map((s) => [s, t.objectStore(s)])), done) } catch (e) { try { t.abort() } catch { /* already over */ } throw e }
  await finished
  return result
}

/** All keys that belong to one project. */
export const inProject = (name) => IDBKeyRange.bound([name], [name, []])

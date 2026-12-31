// Keeps a copy of the online page in the browser, so that KDTeX also opens without internet.
// build.js fills in the files and their fingerprints, so every new version of KDTeX is a new copy.
const FILES = {
  "./": "sha256-Q+z7nAUpj2Cyf7XarupEe4cZ/7OcbqadwtDtzhbJEMo=",
  "index.html": "sha256-Q+z7nAUpj2Cyf7XarupEe4cZ/7OcbqadwtDtzhbJEMo=",
  "kdtex.html": "sha256-hY34JZ0h3dSApnzFd0x1h/z6z7+uJXJEys6jOvuTh80=",
  "kdtex.js": "sha256-byc08P7ZW3EbJiZgyG5rQ4yTL9noGkfbHzsqVgPW7rU="
}
const NAME = 'kdtex-page-'
const COPY = NAME + Object.values(FILES).map((print) => print.slice(7, 17)).join('.')
const at = (name) => new URL(name, self.registration.scope).href

// 'no-cache' asks the site whether the file the page just loaded is still right, instead of downloading it twice.
// The fingerprint refuses a file from another version, which can happen in the minutes after an update.
async function save() {
  const copy = await caches.open(COPY)
  await Promise.all(Object.entries(FILES).map(async ([name, integrity]) => {
    const r = await fetch(at(name), { cache: 'no-cache', integrity })
    if (!r.ok) throw new Error(`${name}: ${r.status}`)
    await copy.put(at(name), r)
  }))
  await self.skipWaiting()
}

// Other pages on the same site have copies of their own, so only older ones of KDTeX are removed.
async function tidy() {
  for (const k of await caches.keys()) if (k.startsWith(NAME) && k !== COPY) await caches.delete(k)
}

async function answer(url, request) {
  return (await (await caches.open(COPY)).match(url)) ?? fetch(request)
}

self.addEventListener('install', (e) => e.waitUntil(save()))
self.addEventListener('activate', (e) => e.waitUntil(tidy()))
self.addEventListener('fetch', (e) => {
  const url = e.request.url.split(/[?#]/)[0]
  if (e.request.method === 'GET' && Object.keys(FILES).some((name) => at(name) === url)) e.respondWith(answer(url, e.request))
})

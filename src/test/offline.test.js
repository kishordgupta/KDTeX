// The online page's saved copy (browser/sw.js), with a pretend browser around it.
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import path from 'node:path'
import vm from 'node:vm'

const SITE = 'https://example.org/KDTeX/'
const source = await fs.readFile(path.join(import.meta.dirname, '../browser/sw.js'), 'utf8')
const FILES = { './': 'sha256-forward11111', 'index.html': 'sha256-forward11111', 'kdtex.html': 'sha256-page11111111', 'kdtex.js': 'sha256-app111111111' }

function browser(files = FILES, { site = () => ({ ok: true }), copies = new Map() } = {}) {
  const on = {}, asked = [], did = []
  const caches = {
    open: async (n) => { if (!copies.has(n)) copies.set(n, new Map()); const c = copies.get(n); return { put: async (k, v) => { c.set(k, v) }, match: async (k) => c.get(k) } },
    keys: async () => [...copies.keys()],
    delete: async (n) => copies.delete(n),
  }
  const fetch = async (url, options) => { asked.push([url, options]); return { url, ...await site(url, options) } }
  const self = { registration: { scope: SITE }, skipWaiting: async () => { did.push('ready') }, addEventListener: (n, f) => { on[n] = f } }
  vm.runInNewContext(source.replace('const FILES = {}', `const FILES = ${JSON.stringify(files)}`), { self, caches, fetch, URL, Error, Promise, Object })
  const send = (name, event = {}) => { let wait; on[name]({ ...event, waitUntil: (p) => { wait = p }, respondWith: (p) => { wait = p } }); return wait }
  return { copies, asked, did, send, open: (url, method = 'GET') => send('fetch', { request: { url, method } }) }
}

test('the first visit saves every file and checks its fingerprint', async () => {
  const b = browser()
  await b.send('install')
  assert.deepEqual(b.asked.map(([url, o]) => [url, o.integrity, o.cache]).sort(), Object.entries(FILES).map(([n, i]) => [new URL(n, SITE).href, i, 'no-cache']).sort())
  assert.deepEqual(b.did, ['ready'])
  b.asked.length = 0
  for (const u of ['', 'index.html', 'kdtex.html', 'kdtex.js', '?from=a-link', 'kdtex.html#top']) assert.equal((await b.open(SITE + u)).url, new URL(u.split(/[?#]/)[0], SITE).href)
  assert.deepEqual(b.asked, [], 'nothing should come from the internet')
})

test('a file that is missing or from another version is not used', async () => {
  for (const site of [() => { throw new TypeError('fingerprint') }, () => ({ ok: false, status: 404 })]) {
    const b = browser(FILES, { site: (url) => (url.endsWith('kdtex.js') ? site() : { ok: true }) })
    await assert.rejects(b.send('install'))
    assert.deepEqual(b.did, [])
  }
})

test('a new version replaces the old copy and leaves other pages alone', async () => {
  const old = browser()
  await old.send('install')
  old.copies.set('another-page', new Map())
  const [first] = old.copies.keys()
  const b = browser({ ...FILES, 'kdtex.html': 'sha256-page22222222' }, { copies: old.copies })
  await b.send('install')
  assert.equal(b.copies.size, 3, 'the old copy stays until the new one is complete')
  await b.send('activate')
  assert.equal(b.copies.has(first), false)
  assert.equal(b.copies.has('another-page'), true)
  assert.equal(b.copies.size, 2)
})

test('everything else goes to the internet as usual', () => {
  const b = browser()
  for (const u of [`${SITE}media/kdtex.gif`, 'https://example.org/', 'https://packages.example/KDTeX/kdtex.js']) assert.equal(b.open(u), undefined)
  assert.equal(b.open(`${SITE}kdtex.js`, 'POST'), undefined)
})

// Fills browser/engine from a finished kdtex.js, so the app can be rebuilt with exactly the engine it has now.
// Run: npm run engine:unpack, or with the path of another kdtex.js after `--`.
import fs from 'node:fs/promises'
import path from 'node:path'

const HERE = import.meta.dirname
const OUT = path.join(HERE, 'engine')
const from = path.resolve(process.argv[2] ?? path.join(HERE, '../../kdtex.js'))
const START = 'window.KDTEX_FILES = '

const line = (await fs.readFile(from, 'utf8')).split('\n').find((l) => l.startsWith(START))
if (!line) throw new Error(`${from} is not a kdtex.js`)
const files = JSON.parse(line.slice(START.length, -1))

await fs.mkdir(OUT, { recursive: true })
await fs.writeFile(path.join(OUT, 'busytex.js'), files['busytex.js'])
for (const n of ['busytex.wasm.gz', 'core.gz', 'index.gz']) await fs.writeFile(path.join(OUT, n), files[n], 'base64')
await fs.writeFile(path.join(OUT, 'engine.json'), JSON.stringify({ set: files.set }))
console.log(`browser/engine is ready, from ${from}`)

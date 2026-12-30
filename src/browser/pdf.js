// The browser-only stand-in for web/pdf.js: the viewer's worker, fonts and decoders come out of kdtex.js.
import * as pdfjs from 'pdfjs-dist'
import { packed, startWorker, decode, unzip } from './files.js'
import { unbundle } from './packages.js'

let data
class Included {
  async fetch({ filename }) {
    data ??= unzip(decode(packed['pdf.gz'])).then((b) => unbundle(b).files)
    const file = (await data).get(filename)
    if (!file) throw new Error(`${filename} is not included.`)
    return file.slice()
  }
}
let port
export function readPdf(bytes) {
  port ??= pdfjs.GlobalWorkerOptions.workerPort = startWorker('pdf.worker.js')
  return pdfjs.getDocument({ data: bytes, BinaryDataFactory: Included, cMapUrl: 'cmaps/', cMapPacked: true, standardFontDataUrl: 'fonts/', wasmUrl: 'wasm/' }).promise
}

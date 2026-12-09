#!/usr/bin/env node
// Stands in for the aligner program in tests: same commands and outputs, no speech model.
// Each chapter is assumed to be read in its own track, sentences spread evenly over 10 seconds.
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate'
import { appendFileSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'

const args = process.argv.slice(2)
const cmd = args[0]
const flag = (name) => args[args.indexOf(name) + 1]
const positional = args.slice(1).filter((a, i, all) => !a.startsWith('--') && !(all[i - 1] ?? '').startsWith('--'))
if (process.env.FAKE_STALIGN_LOG) appendFileSync(process.env.FAKE_STALIGN_LOG, `${cmd}\n`)
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
if (process.env.FAKE_STALIGN_DELAY) await sleep(Number(process.env.FAKE_STALIGN_DELAY))
if (process.env.FAKE_STALIGN_FAIL === cmd) {
  console.error(`fake ${cmd} failure`)
  process.exit(3)
}

const chapterDocs = (files) => Object.keys(files).filter((f) => /c\d+\.xhtml$/.test(f)).sort()

if (cmd === 'emit') {
  const [input, output] = positional
  mkdirSync(output, { recursive: true })
  for (const f of readdirSync(input).sort()) {
    writeFileSync(path.join(output, `${f}.emissions`), 'x')
    console.log(`INFO: Transcription Timing Report for ${f}`)
  }
} else if (cmd === 'markup') {
  const [input, output] = positional
  const files = unzipSync(readFileSync(input))
  for (const f of chapterDocs(files)) {
    const base = path.basename(f, '.xhtml')
    let n = 0
    const html = strFromU8(files[f])
      .replace(/<h1>(.*?)<\/h1>/, (_m, t) => `<h1><span id="${base}-s${n++}">${t}</span></h1>`)
      .replace(/<p>(.*?)<\/p>/, (_m, t) => `<p>${t.split(/(?<=\.) /).map((s) => `<span id="${base}-s${n++}">${s}</span>`).join(' ')}</p>`)
    files[f] = strToU8(html)
  }
  writeFileSync(output, zipSync(files))
} else if (cmd === 'align') {
  const files = unzipSync(readFileSync(flag('--epub')))
  const audio = readdirSync(flag('--audiobook')).sort()
  const gnp = { 'manifest.json': strToU8(JSON.stringify({ readingOrder: chapterDocs(files).map((f) => ({ href: `GND/${path.basename(f, '.xhtml')}.json` })) })) }
  const spine = []
  chapterDocs(files).forEach((f, i) => {
    const ids = [...strFromU8(files[f]).matchAll(/id="([^"]+-s\d+)"/g)].map((m) => m[1])
    const step = 10 / ids.length
    const children = ids.map((id, k) => ({
      textref: `${f}#${id}`,
      audioref: `OEBPS/Audio/${audio[i]}#t=${(k * step).toFixed(2)},${((k + 1) * step).toFixed(2)}`,
      role: [k === 1 ? 'vocab:interpolated' : 'vocab:matched']
    }))
    gnp[`GND/${path.basename(f, '.xhtml')}.json`] = strToU8(JSON.stringify({ guided: [{ role: ['chapter'], textref: f, children }] }))
    spine.push({ href: path.basename(f), title: `Chapter ${i + 1}`, status: 'aligned', sentenceCount: ids.length, matchedSentenceCount: ids.length - 1, score: 90 })
  })
  writeFileSync(flag('--output'), zipSync(gnp))
  writeFileSync(flag('--reports'), JSON.stringify({ version: 4, spine }))
} else {
  console.error(`fake: unknown command ${cmd}`)
  process.exit(2)
}

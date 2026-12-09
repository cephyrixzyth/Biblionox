import { mkdirSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { AlignerService } from './service.js'

const workDir = process.env.ALIGNER_WORK_DIR ?? path.join(os.tmpdir(), 'biblionox-aligner')
mkdirSync(workDir, { recursive: true })
if (!process.env.ALIGNER_TOKEN) console.warn('ALIGNER_TOKEN is not set: anyone who can reach this port can start jobs.')

// The alignment program installs its command as "align".
const service = new AlignerService({
  workDir,
  token: process.env.ALIGNER_TOKEN || undefined,
  stalign: { bin: process.env.STALIGN_BIN ?? 'align', node: process.env.STALIGN_NODE || undefined },
  device: process.env.ALIGNER_DEVICE ?? 'auto',
  ctcServerUrl: process.env.ALIGNER_CTC_SERVER_URL || undefined,
  ffprobe: process.env.FFPROBE_PATH ?? 'ffprobe',
  version: process.env.npm_package_version,
  log: (line) => console.log(line)
})

const port = Number(process.env.PORT ?? 3334)
await service.listen(port)
console.log(`Biblionox aligner listening on port ${port}, working in ${workDir}`)

for (const signal of ['SIGINT', 'SIGTERM'] as const) process.on(signal, () => process.exit(0))

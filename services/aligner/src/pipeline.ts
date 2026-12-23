import type { AlignRequest, AlignResult, AlignStage } from '@biblionox/sdk'
import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { copyFile, mkdir, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { buildSyncMap } from './syncmap.js'

export interface PipelineOptions {
  /** Where each job keeps its intermediate files; a re-run with the same inputs resumes there. */
  workDir: string
  /** The aligner command line program, and optionally a Node binary to run it with. */
  stalign: { bin: string; node?: string }
  /** Inference device: auto, cpu, cuda, webgpu, dml or mlx. */
  device?: string
  /** A remote inference server for the emit stage, if any. */
  ctcServerUrl?: string
  ffprobe?: string
  log?: (line: string) => void
}

export type ProgressFn = (stage: AlignStage, fraction: number) => void

/** Share of the total time each stage takes; listening to the audio dominates. */
const WEIGHTS: Record<AlignStage, number> = { prepare: 0.02, emit: 0.8, markup: 0.03, align: 0.13, map: 0.02 }

export function overallProgress(stage: AlignStage, fraction: number): number {
  let done = 0
  for (const [s, w] of Object.entries(WEIGHTS) as [AlignStage, number][]) {
    if (s === stage) return Math.min(1, done + w * Math.max(0, Math.min(1, fraction)))
    done += w
  }
  return done
}

// Languages with a small, fast model; the rest use the multilingual one.
const FAST_MODEL_LANGUAGES = new Set(['ar', 'ca', 'de', 'en', 'es', 'fo', 'fr', 'hy', 'is', 'kk', 'mt', 'pl', 'pt', 'ru', 'zh', 'ja'])

export function pickModel(language: string, requested?: string): string {
  if (requested && requested !== 'auto') return requested
  return FAST_MODEL_LANGUAGES.has(language.toLowerCase().split('-')[0]) ? 'quartznet15x5' : 'mms'
}

export function jobDirName(id: string): string {
  return id.replace(/[^A-Za-z0-9_.-]/g, '_').slice(0, 120)
}

async function fingerprint(req: AlignRequest, model: string): Promise<string> {
  const h = createHash('sha256')
  h.update(JSON.stringify({ language: req.language, model }))
  for (const p of [req.epubPath, ...req.audioPaths]) {
    const s = await stat(p)
    h.update(`${p}\0${s.size}\0${s.mtimeMs}\n`)
  }
  return h.digest('hex')
}

/** Runs a program, streaming its output lines to onLine; aborting kills it. */
export function run(cmd: string, args: string[], signal: AbortSignal, onLine?: (line: string) => void): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) return reject(new Error('Cancelled'))
    const child = spawn(cmd, args, { stdio: ['ignore', 'pipe', 'pipe'] })
    const tail: string[] = []
    let buf = ''
    const take = (chunk: Buffer) => {
      buf += chunk.toString('utf8')
      const lines = buf.split(/\r?\n|\r/)
      buf = lines.pop() ?? ''
      for (const l of lines) {
        if (!l.trim()) continue
        tail.push(l)
        if (tail.length > 20) tail.shift()
        onLine?.(l)
      }
    }
    child.stdout.on('data', take)
    child.stderr.on('data', take)
    let killTimer: NodeJS.Timeout | undefined
    const onAbort = () => {
      child.kill('SIGTERM')
      // A program that ignores the polite request gets stopped after 30 seconds.
      killTimer = setTimeout(() => child.kill('SIGKILL'), 30_000)
    }
    signal.addEventListener('abort', onAbort, { once: true })
    child.on('error', (err) => {
      signal.removeEventListener('abort', onAbort)
      reject(err)
    })
    child.on('close', (code) => {
      signal.removeEventListener('abort', onAbort)
      if (killTimer) clearTimeout(killTimer)
      if (signal.aborted) return reject(new Error('Cancelled'))
      if (code === 0) resolve()
      else reject(new Error(`${path.basename(cmd)} ${args[0] ?? ''} exited with ${code}: ${tail.slice(-5).join(' | ')}`))
    })
  })
}

async function probeDuration(ffprobe: string, file: string, signal: AbortSignal): Promise<number | null> {
  // ffprobe also prints warnings about odd tags here, so the length is the line that is only a number.
  const lines: string[] = []
  try {
    await run(ffprobe, ['-v', 'error', '-show_entries', 'format=duration', '-of', 'default=nw=1:nk=1', file], signal, (l) => lines.push(l.trim()))
  } catch (err) {
    if (signal.aborted) throw err
    return null
  }
  const found = lines.filter((l) => /^\d+(\.\d+)?$/.test(l)).pop()
  return found ? Number(found) : null
}

interface Prepared {
  fingerprint: string
  model: string
  tracks: { name: string; duration: number | null }[]
}

async function stageInput(source: string, target: string): Promise<void> {
  try {
    await symlink(path.resolve(source), target)
  } catch (error) {
    // Windows can deny file symlinks to regular users.
    if (process.platform !== 'win32' || (error as NodeJS.ErrnoException).code !== 'EPERM') throw error
    await copyFile(source, target)
  }
}

/**
 * Aligns one book. Each stage leaves a marker in the job folder, so after a crash or restart the
 * same request continues from the first unfinished stage.
 */
export async function runPipeline(req: AlignRequest, opts: PipelineOptions, signal: AbortSignal, progress: ProgressFn): Promise<AlignResult> {
  const dir = path.join(opts.workDir, jobDirName(req.id))
  const marker = (s: AlignStage) => path.join(dir, `${s}.done`)
  const model = pickModel(req.language, req.model)
  const fp = await fingerprint(req, model)
  const language = req.language
  const stalign = (args: string[], onLine?: (l: string) => void) =>
    opts.stalign.node ? run(opts.stalign.node, [opts.stalign.bin, ...args], signal, onLine) : run(opts.stalign.bin, args, signal, onLine)
  const common = ['--no-progress', '--log-level', 'info']

  // prepare: link the inputs into the job folder under stable names, and measure the audio.
  progress('prepare', 0)
  let prepared: Prepared | null = existsSync(marker('prepare')) ? (JSON.parse(await readFile(marker('prepare'), 'utf8')) as Prepared) : null
  if (!prepared || prepared.fingerprint !== fp) {
    // Different inputs under the same id: start over.
    await rm(dir, { recursive: true, force: true })
    await mkdir(path.join(dir, 'audio'), { recursive: true })
    await stageInput(req.epubPath, path.join(dir, 'input.epub'))
    const tracks: Prepared['tracks'] = []
    for (const [i, p] of req.audioPaths.entries()) {
      const name = `${String(i + 1).padStart(4, '0')}${path.extname(p).toLowerCase()}`
      await stageInput(p, path.join(dir, 'audio', name))
      tracks.push({ name, duration: await probeDuration(opts.ffprobe ?? 'ffprobe', p, signal) })
      progress('prepare', (i + 1) / req.audioPaths.length)
    }
    prepared = { fingerprint: fp, model, tracks }
    await writeFile(marker('prepare'), JSON.stringify(prepared))
  }

  const stage = async (s: AlignStage, args: string[], onLine?: (l: string) => void) => {
    if (existsSync(marker(s))) return progress(s, 1)
    progress(s, 0)
    opts.log?.(`${req.id}: ${s}`)
    await stalign(args, (l) => {
      opts.log?.(`${req.id} ${s}: ${l}`)
      onLine?.(l)
    })
    await writeFile(marker(s), new Date().toISOString())
    progress(s, 1)
  }

  // emit: listen to the audio. The slow part; one report line appears per finished track.
  let tracksDone = 0
  const device = opts.device && opts.device !== 'auto' ? ['--device', opts.device] : []
  const server = opts.ctcServerUrl ? ['--server-url', opts.ctcServerUrl] : []
  await stage('emit', ['emit', '--model', model, '--language', language, ...device, ...server, ...common, path.join(dir, 'audio'), path.join(dir, 'emissions')], (l) => {
    if (/Timing Report for/i.test(l)) progress('emit', ++tracksDone / prepared!.tracks.length)
  })

  // markup: put an element with an id around every sentence.
  await stage('markup', ['markup', '--language', language, '--autoupgrade', ...common, path.join(dir, 'input.epub'), path.join(dir, 'marked.epub')])

  // align: match sentences to audio; the output holds only the timings, not a copy of the audio.
  await stage('align', [
    'align',
    '--ctc',
    '--emissions',
    path.join(dir, 'emissions'),
    '--audiobook',
    path.join(dir, 'audio'),
    '--epub',
    path.join(dir, 'marked.epub'),
    '--out-format',
    'gnp',
    '--output',
    path.join(dir, 'alignment.gnp'),
    '--reports',
    path.join(dir, 'report.json'),
    '--language',
    language,
    '--autoupgrade',
    ...common
  ])

  // map: Biblionox's own format, which the server keeps.
  progress('map', 0)
  const resultPath = path.join(dir, 'result.json')
  if (existsSync(marker('map')) && existsSync(resultPath)) {
    progress('map', 1)
    return JSON.parse(await readFile(resultPath, 'utf8')) as AlignResult
  }
  const reportPath = path.join(dir, 'report.json')
  const result = buildSyncMap({
    gnp: await readFile(path.join(dir, 'alignment.gnp')),
    markedEpub: await readFile(path.join(dir, 'marked.epub')),
    originalEpub: await readFile(path.join(dir, 'input.epub')),
    tracks: prepared.tracks,
    language,
    model,
    report: existsSync(reportPath) ? JSON.parse(await readFile(reportPath, 'utf8')) : null
  })
  if (!result.map.sentences.length) throw new Error('No sentence could be matched to the audio. Check that the ebook and audiobook are the same book and language.')
  await writeFile(resultPath, JSON.stringify(result))
  await writeFile(marker('map'), new Date().toISOString())
  progress('map', 1)
  return result
}

export async function removeJobDir(workDir: string, id: string) {
  await rm(path.join(workDir, jobDirName(id)), { recursive: true, force: true })
}

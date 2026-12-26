import type { Sequelize } from 'sequelize'
import type { JobQueue, StageContext } from '../jobs/queue.js'
import { buildSilenceMap, mergeToM4b, probeHolding, restoreKept, splitByChapter, suggestChapters, writeChaptersToFile, type ChapterMark } from './tools.js'

export const AUDIO_JOBS = {
  probe: 'audio.probe',
  merge: 'audio.merge',
  split: 'audio.split',
  detectChapters: 'audio.detect-chapters',
  writeChapters: 'audio.write-chapters',
  silences: 'audio.silences',
  restore: 'audio.restore'
} as const

type Payload = { holdingId: string; set?: string; keepOriginals?: boolean; bitrate?: string; noiseDb?: number; minSec?: number; minChapterSec?: number }
type State = { result?: unknown; chapters?: ChapterMark[] }

/** Audio tools run as jobs, since an audiobook can take minutes to read, join or cut. */
export function defineAudioJobs(queue: JobQueue, sequelize: Sequelize) {
  const one = (type: string, run: (ctx: StageContext<Payload, State>) => Promise<void>) => queue.define<Payload, State>(type, { maxAttempts: 1, stages: [{ name: type.split('.')[1], run }] })

  one(AUDIO_JOBS.probe, async (ctx) => {
    ctx.state.result = await probeHolding(ctx.payload.holdingId, ctx.progress)
  })
  one(AUDIO_JOBS.merge, async (ctx) => {
    ctx.state.result = await mergeToM4b(sequelize, ctx.payload.holdingId, { bitrate: ctx.payload.bitrate, keepOriginals: ctx.payload.keepOriginals })
  })
  one(AUDIO_JOBS.split, async (ctx) => {
    ctx.state.result = await splitByChapter(sequelize, ctx.payload.holdingId, { keepOriginals: ctx.payload.keepOriginals, signal: ctx.signal, onProgress: ctx.progress })
  })
  one(AUDIO_JOBS.detectChapters, async (ctx) => {
    ctx.state.chapters = await suggestChapters(ctx.payload.holdingId, { noiseDb: ctx.payload.noiseDb, minSec: ctx.payload.minSec, minChapterSec: ctx.payload.minChapterSec, signal: ctx.signal, onProgress: ctx.progress })
  })
  one(AUDIO_JOBS.writeChapters, async (ctx) => {
    ctx.state.result = await writeChaptersToFile(sequelize, ctx.payload.holdingId, ctx.payload.keepOriginals !== false, ctx.signal)
  })
  one(AUDIO_JOBS.restore, async (ctx) => {
    ctx.state.result = await restoreKept(sequelize, ctx.payload.holdingId, ctx.payload.set ?? '')
  })
  one(AUDIO_JOBS.silences, async (ctx) => {
    const silences = await buildSilenceMap(ctx.payload.holdingId, { signal: ctx.signal, onProgress: ctx.progress })
    ctx.state.result = { pauses: silences.length }
  })
}

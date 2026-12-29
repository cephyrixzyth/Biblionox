import { statSync } from 'node:fs'
import path from 'node:path'
import type { Sequelize } from 'sequelize'
import { freeName } from '../acquisition/import.js'
import { recordCopy } from '../discovery/add.js'
import type { JobQueue } from '../jobs/queue.js'
import { copyIntoPlace } from '../library/place.js'
import { Edition, File, Holding, Library, Work } from '../model/index.js'
import { converted, formatOf, type Target } from './index.js'

export const CONVERT_JOB = 'books.convert'

const refuse = (message: string, status = 400) => Object.assign(new Error(message), { status })

/** Keeps a converted book in the library, beside the file it was made from. */
export async function saveConverted(sequelize: Sequelize, fileId: string, to: Target): Promise<{ holdingId: string }> {
  const file = await File.findByPk(fileId, { include: [{ model: Holding, as: 'holding', include: [{ model: Edition, as: 'edition' }] }] })
  const holding = file?.get('holding') as Holding | undefined
  const edition = holding?.get('edition') as Edition | undefined
  const [work, library] = await Promise.all([edition && Work.findByPk(edition.get('workId') as string), holding?.get('libraryId') ? Library.findByPk(holding.get('libraryId') as string) : null])
  if (!file || !edition || !work || !library) throw refuse('Not found', 404)
  await refuseSecond(work.get('id') as string, to)
  const source = file.get('path') as string
  const made = await converted(source, to)
  const folder = path.dirname(source)
  const base = path.basename(source).replace(/(\.kepub)?\.[^.]+$/i, '')
  const target = freeName(folder, `${base}.${to === 'kepub' ? 'kepub.epub' : to}`)
  await copyIntoPlace(made, target)
  const copy = await recordCopy(sequelize, work, library, {
    folder,
    format: 'ebook',
    language: edition.get('language') as string | null,
    publisher: edition.get('publisher') as string | null,
    releaseDate: edition.get('releaseDate') as string | null,
    files: [{ path: target, size: statSync(target).size }]
  })
  return { holdingId: copy.holding.get('id') as string }
}

/** Two copies in one format would only be in each other's way. */
export async function refuseSecond(workId: string, to: Target) {
  const files = await File.findAll({ include: [{ model: Holding, as: 'holding', required: true, attributes: ['id'], include: [{ model: Edition, as: 'edition', required: true, attributes: ['id'], where: { workId } }] }], attributes: ['id', 'path'] })
  if (files.some((f) => formatOf(f.get('path') as string) === to)) throw refuse(`The library already has this book as ${to.toUpperCase()}`, 409)
}

export function defineConvertJobs(queue: JobQueue, sequelize: Sequelize) {
  queue.define<{ fileId: string; to: Target; userId: string }, { holdingId?: string }>(CONVERT_JOB, {
    // Someone is waiting for the answer; they can press the button again.
    maxAttempts: 1,
    stages: [
      {
        name: 'convert',
        async run(ctx) {
          ctx.state.holdingId = (await saveConverted(sequelize, ctx.payload.fileId, ctx.payload.to)).holdingId
        }
      }
    ]
  })
}

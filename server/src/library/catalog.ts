import type { Sequelize, Transaction } from 'sequelize'
import {
  Contributor,
  Edition,
  EditionContributor,
  File,
  Holding,
  Series,
  Work,
  WorkContributor,
  WorkSeries,
  type ContributorRole,
  type Format,
  type HoldingKind
} from '../model/index.js'
import { pathHash } from './paths.js'

export interface FileInput {
  path: string
  size?: number
  contentHash?: string
  mtime?: Date
  mime?: string
  trackIndex?: number
  durationSec?: number
  chapters?: { title: string; start: number; end: number }[]
}

export interface HoldingInput {
  id?: string
  kind: HoldingKind
  libraryId?: string
  folder?: string
  store?: string
  storeRef?: string
  room?: string
  shelf?: string
  shelfId?: string
  condition?: string
  files?: FileInput[]
}

export interface EditionInput {
  format: Format
  language?: string
  publisher?: string
  releaseDate?: string
  isbn?: string
  asin?: string
  abridged?: boolean
  durationSec?: number
  pageCount?: number
  contributors?: { name: string; role: ContributorRole }[]
  holdings?: HoldingInput[]
}

export interface WorkInput {
  title: string
  sortTitle?: string
  subtitle?: string
  description?: string
  language?: string
  externalIds?: Record<string, string>
  contributors?: { name: string; role: ContributorRole }[]
  series?: { name: string; position?: string }[]
  editions?: EditionInput[]
  createdAt?: Date
}

/** Finds a contributor by exact name, or creates one. */
async function contributor(name: string, transaction: Transaction) {
  const [c] = await Contributor.findOrCreate({ where: { name: name.trim() }, defaults: { name: name.trim() }, transaction })
  return c
}

async function series(name: string, transaction: Transaction) {
  const [s] = await Series.findOrCreate({ where: { name: name.trim(), kind: 'series' }, defaults: { name: name.trim() }, transaction })
  return s
}

/** Adds a work with its editions, holdings and files in one transaction. */
export async function addWork(sequelize: Sequelize, input: WorkInput, outer?: Transaction) {
  const run = async (transaction: Transaction) => {
    const work = await Work.create(
      {
        title: input.title,
        sortTitle: input.sortTitle ?? sortKey(input.title),
        subtitle: input.subtitle,
        description: input.description,
        language: input.language,
        externalIds: input.externalIds ?? {},
        ...(input.createdAt ? { createdAt: input.createdAt } : {})
      },
      { transaction }
    )
    const workId = work.get('id') as string
    for (const [position, c] of (input.contributors ?? []).entries()) {
      const person = await contributor(c.name, transaction)
      await WorkContributor.create({ workId, contributorId: person.get('id'), role: c.role, position }, { transaction })
    }
    for (const s of input.series ?? []) {
      const row = await series(s.name, transaction)
      await WorkSeries.create({ workId, seriesId: row.get('id'), position: s.position }, { transaction })
    }
    for (const e of input.editions ?? []) {
      const { contributors = [], holdings = [], ...fields } = e
      const edition = await Edition.create({ ...fields, workId }, { transaction })
      const editionId = edition.get('id') as string
      for (const [position, c] of contributors.entries()) {
        const person = await contributor(c.name, transaction)
        await EditionContributor.create({ editionId, contributorId: person.get('id'), role: c.role, position }, { transaction })
      }
      for (const h of holdings) {
        const { files = [], ...hFields } = h
        const holding = await Holding.create({ ...hFields, editionId }, { transaction })
        for (const f of files) {
          await File.create({ ...f, holdingId: holding.get('id'), pathHash: pathHash(f.path) }, { transaction })
        }
      }
    }
    return work
  }
  return outer ? run(outer) : sequelize.transaction(run)
}

const LEADING_ARTICLES = /^(the|a|an)\s+/i

/** Sort key that ignores a leading article: "The Brass Horizon" sorts under B. */
export function sortKey(title: string): string {
  return title.trim().replace(LEADING_ARTICLES, '')
}

import type { Sequelize, Transaction } from 'sequelize'
import {
  Edition,
  EditionContributor,
  File,
  Holding,
  Work,
  WorkContributor,
  WorkSeries,
  type ContributorRole,
  type Format,
  type HoldingKind
} from '../model/index.js'
import { pathHash } from './paths.js'
import { findOrCreateContributor, findOrCreateSeries } from './people.js'

export interface FileInput {
  path: string
  size?: number
  contentHash?: string
  mtime?: Date
  mime?: string
  trackIndex?: number
  durationSec?: number
  chapters?: { title: string; start: number; end: number }[]
  detailsMtime?: Date
  details?: unknown
  fingerprint?: string
  fingerprintMtime?: Date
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
const contributor = (name: string, transaction: Transaction) => findOrCreateContributor(name, transaction)

const series = (name: string, transaction: Transaction) => findOrCreateSeries(name, transaction)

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
    for (const e of input.editions ?? []) await createEdition(workId, e, transaction)
    return work
  }
  return outer ? run(outer) : sequelize.transaction(run)
}

async function createEdition(workId: string, e: EditionInput, transaction: Transaction) {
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
  return edition
}

/** Adds another edition (a format or copy) to a book that is already in the library. */
export async function addEdition(sequelize: Sequelize, workId: string, input: EditionInput) {
  return sequelize.transaction(async (transaction) => {
    const edition = await createEdition(workId, input, transaction)
    // The book changed: its cover address and sync clients go by this time.
    await Work.update({ updatedAt: new Date() }, { where: { id: workId }, transaction, silent: false })
    return edition
  })
}

const LEADING_ARTICLES = /^(the|a|an)\s+/i

/** Sort key that ignores a leading article: "The Brass Horizon" sorts under B. */
export function sortKey(title: string): string {
  return title.trim().replace(LEADING_ARTICLES, '')
}

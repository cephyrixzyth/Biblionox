import type { Transaction } from 'sequelize'
import { setState, upsertRead } from '../journal/service.js'
import { Read, WorkUserState, isRating, type ReadOutcome, type UserStatus } from '../model/index.js'

// Trackers and imports write the reading journal through its own service, after rounding
// ratings from other services to quarter stars.

export interface StateChange {
  status?: UserStatus | null
  rating?: number | null
  review?: string | null
  reviewSpoilers?: boolean
  favourite?: boolean
}

export async function journalState(userId: string, workId: string, transaction?: Transaction) {
  return WorkUserState.findOne({ where: { userId, workId }, transaction })
}

/** Sets status, rating and the rest on a book for a person. Bad ratings are dropped, not stored. */
export async function setJournalState(userId: string, workId: string, change: StateChange, transaction?: Transaction) {
  const patch: StateChange = { ...change }
  if (patch.rating !== undefined && patch.rating !== null && !isRating(patch.rating)) {
    const quarter = Math.round(patch.rating * 4) / 4
    if (isRating(quarter)) patch.rating = quarter
    else delete patch.rating
  }
  return setState(userId, workId, patch, transaction)
}

export interface ReadChange {
  userId: string
  workId: string
  outcome: ReadOutcome
  startedAt?: Date | null
  finishedAt?: Date | null
  source: string
  externalId: string
}

/** Adds a read-through, or updates the one this source added before (same external id). */
export async function upsertJournalRead(input: ReadChange, transaction?: Transaction) {
  return upsertRead({ ...input, externalId: input.externalId.slice(0, 120) }, transaction)
}

/** The person's read-throughs of a book, oldest first. */
export async function journalReads(userId: string, workId: string) {
  return Read.findAll({ where: { userId, workId }, order: [['createdAt', 'ASC']] })
}

export const toDate = (iso?: string | null) => {
  if (!iso) return null
  const d = new Date(iso.length === 10 ? `${iso}T12:00:00Z` : iso)
  return Number.isNaN(d.getTime()) ? null : d
}

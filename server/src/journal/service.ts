import { Op, type Transaction } from 'sequelize'
import { READ_OUTCOMES, Read, USER_STATUSES, WorkUserState, isRating, type ReadOutcome, type UserStatus } from '../model/index.js'

/** A readable input error; routes turn it into a 400. */
export class JournalInputError extends Error {
  name = 'BadInput'
}
const bad = (m: string) => new JournalInputError(m)

export interface StatePatch {
  status?: UserStatus | null
  rating?: number | null
  review?: string | null
  reviewSpoilers?: boolean
  favourite?: boolean
  private?: boolean
  finishBy?: string | null
}

/** Checks a state change from a request, keeping only what is given. */
export function cleanStatePatch(input: unknown): StatePatch {
  const raw = (input && typeof input === 'object' ? input : {}) as Record<string, unknown>
  const out: StatePatch = {}
  if ('status' in raw) {
    if (raw.status !== null && !(USER_STATUSES as readonly unknown[]).includes(raw.status)) throw bad(`status must be one of ${USER_STATUSES.join(', ')}, or null`)
    out.status = raw.status as UserStatus | null
  }
  if ('rating' in raw) {
    if (raw.rating !== null && !isRating(raw.rating)) throw bad('rating must be 0.25 to 5 in quarter stars, or null')
    out.rating = raw.rating as number | null
  }
  if ('review' in raw) {
    if (raw.review !== null && typeof raw.review !== 'string') throw bad('review must be text')
    const text = typeof raw.review === 'string' ? raw.review.trim().slice(0, 20_000) : ''
    out.review = text || null
  }
  for (const key of ['reviewSpoilers', 'favourite', 'private'] as const) {
    if (key in raw) {
      if (typeof raw[key] !== 'boolean') throw bad(`${key} must be true or false`)
      out[key] = raw[key] as boolean
    }
  }
  if ('finishBy' in raw) {
    const day = raw.finishBy
    if (day !== null && (typeof day !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(day) || Number.isNaN(Date.parse(day)))) throw bad('finishBy must be a date, or null')
    out.finishBy = day as string | null
  }
  return out
}

/** Sets part of one person's state for a work, creating the row on first use. */
export async function setState(userId: string, workId: string, patch: StatePatch, transaction?: Transaction) {
  const [row] = await WorkUserState.findOrCreate({ where: { userId, workId }, defaults: { userId, workId }, transaction })
  await row.update(patch, { transaction })
  return row
}

export interface ReadInput {
  userId: string
  workId: string
  outcome: ReadOutcome
  startedAt?: Date | null
  finishedAt?: Date | null
  note?: string | null
  /** manual, progress, or an importer / tracker id. */
  source?: string
  /** The id the read-through has at its source, so a re-import updates instead of duplicating. */
  externalId?: string | null
}

/** Adds a read-through, or updates the one with the same source and external id. */
export async function upsertRead(input: ReadInput, transaction?: Transaction) {
  if (!(READ_OUTCOMES as readonly string[]).includes(input.outcome)) throw bad(`outcome must be one of ${READ_OUTCOMES.join(', ')}`)
  const source = input.source ?? 'manual'
  const values = {
    userId: input.userId,
    workId: input.workId,
    outcome: input.outcome,
    startedAt: input.startedAt ?? null,
    finishedAt: input.outcome === 'reading' ? null : (input.finishedAt ?? null),
    source,
    externalId: input.externalId ?? null,
    // Left alone when an importer, which has none, updates a read.
    ...(input.note !== undefined && { note: input.note })
  }
  if (input.externalId) {
    const existing = await Read.findOne({ where: { userId: input.userId, source, externalId: input.externalId }, transaction })
    if (existing) return existing.update({ ...values, startedAt: input.startedAt === undefined ? existing.get('startedAt') : values.startedAt }, { transaction })
  }
  return Read.create(values, { transaction })
}

/** Checks a read-through from a request. */
export function cleanRead(input: unknown): Pick<ReadInput, 'outcome' | 'startedAt' | 'finishedAt' | 'note'> {
  const raw = (input && typeof input === 'object' ? input : {}) as Record<string, unknown>
  const outcome = (raw.outcome ?? 'finished') as ReadOutcome
  if (!(READ_OUTCOMES as readonly string[]).includes(outcome)) throw bad(`outcome must be one of ${READ_OUTCOMES.join(', ')}`)
  const date = (key: string) => {
    const v = raw[key]
    if (v === undefined || v === null || v === '') return null
    const d = new Date(String(v))
    if (Number.isNaN(d.getTime())) throw bad(`${key} isn't a date`)
    if (d.getTime() > Date.now() + 86_400_000) throw bad(`${key} is in the future`)
    return d
  }
  const startedAt = date('startedAt')
  const finishedAt = date('finishedAt')
  if (startedAt && finishedAt && finishedAt < startedAt) throw bad('The finish date is before the start date')
  if (outcome === 'reading' && finishedAt) throw bad('A read in progress has no finish date')
  if (raw.note !== undefined && raw.note !== null && typeof raw.note !== 'string') throw bad('note must be text')
  const note = typeof raw.note === 'string' ? raw.note.trim().slice(0, 2000) || null : null
  return { outcome, startedAt, finishedAt, note }
}

export const stateJson = (s: WorkUserState | null) => ({
  status: (s?.get('status') as string | null) ?? null,
  rating: (s?.get('rating') as number | null) ?? null,
  review: (s?.get('review') as string | null) ?? null,
  reviewSpoilers: !!s?.get('reviewSpoilers'),
  favourite: !!s?.get('favourite'),
  private: !!s?.get('private'),
  wantPrint: !!s?.get('wantPrint'),
  finishBy: (s?.get('finishBy') as string | null) ?? null
})

export const readJson = (r: Read) => ({
  id: r.get('id'),
  outcome: r.get('outcome'),
  startedAt: r.get('startedAt'),
  finishedAt: r.get('finishedAt'),
  source: r.get('source'),
  note: (r.get('note') as string | null) ?? null
})

/** One person's journal for one work: their state and every read-through, newest first. */
export async function journalFor(userId: string, workId: string) {
  const [state, reads] = await Promise.all([
    WorkUserState.findOne({ where: { userId, workId } }),
    Read.findAll({ where: { userId, workId }, order: [['createdAt', 'DESC']] })
  ])
  return { ...stateJson(state), timesRead: reads.filter((r) => r.get('outcome') === 'finished').length, reads: reads.map(readJson) }
}

/** The state for many works at once, for list cards. */
export async function statesFor(userId: string, workIds: string[]) {
  if (!workIds.length) return new Map<string, ReturnType<typeof stateJson>>()
  const rows = await WorkUserState.findAll({ where: { userId, workId: { [Op.in]: workIds } } })
  return new Map(rows.map((r) => [r.get('workId') as string, stateJson(r)]))
}

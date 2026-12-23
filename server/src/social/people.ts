import { Op } from 'sequelize'
import { Edition, Holding, Setting, SocialProfile, User, Work, WorkContributor, Contributor } from '../model/index.js'
import { latestEvents } from '../library/progress.js'
import { cleanZone } from '../journal/stats.js'

/**
 * Social features are between the people on one server: nothing here leaves it. An admin can
 * turn them off for everyone, and each person chooses whether their own reading is shared.
 */
const ENABLED = 'social.enabled'

export async function socialEnabled(): Promise<boolean> {
  return ((await Setting.findByPk(ENABLED))?.get('value') as string | undefined) !== 'false'
}

export async function setSocialEnabled(on: boolean) {
  await Setting.upsert({ key: ENABLED, value: on ? 'true' : 'false' })
}

export async function profileOf(userId: string) {
  const row = await SocialProfile.findByPk(userId)
  return { share: !!row?.get('share'), timeZone: (row?.get('timeZone') as string | null) ?? null }
}

export async function saveProfile(userId: string, patch: { share?: boolean; timeZone?: string }) {
  const values = { ...(patch.share === undefined ? {} : { share: patch.share }), ...(patch.timeZone ? { timeZone: cleanZone(patch.timeZone) } : {}) }
  const row = await SocialProfile.findByPk(userId)
  if (row) await row.update(values)
  else {
    try {
      await SocialProfile.create({ userId, ...values })
    } catch {
      // Two saves at once: the other one made the row.
      await SocialProfile.update(values, { where: { userId } })
    }
  }
  return profileOf(userId)
}

/** The ids of everyone who shares their reading and whose account is in use. */
export async function sharers(): Promise<Map<string, string>> {
  const rows = await SocialProfile.findAll({ where: { share: true }, attributes: ['userId'] })
  return usernames(rows.map((r) => r.get('userId') as string))
}

/** Usernames by id, leaving out accounts that are turned off. */
export async function usernames(ids: string[]): Promise<Map<string, string>> {
  const unique = [...new Set(ids)]
  if (!unique.length) return new Map()
  const users = await User.findAll({ where: { id: { [Op.in]: unique }, disabled: false }, attributes: ['id', 'username'] })
  return new Map(users.map((u) => [u.get('id') as string, u.get('username') as string]))
}

/** Everyone a person can recommend a book to or read with: every account in use but their own. */
export async function others(userId: string) {
  const users = await User.findAll({ where: { id: { [Op.ne]: userId }, disabled: false }, attributes: ['id', 'username'], order: [['username', 'ASC']] })
  return users.map((u) => ({ id: u.get('id') as string, username: u.get('username') as string }))
}

export interface BookLine {
  id: string
  title: string
  authors: string[]
  coverUrl: string
}

/** Title, authors and cover for a list of books, for feed lines and cards. */
export async function bookLines(workIds: string[]): Promise<Map<string, BookLine>> {
  const out = new Map<string, BookLine>()
  const ids = [...new Set(workIds)]
  for (let i = 0; i < ids.length; i += 500) {
    const works = await Work.findAll({
      attributes: ['id', 'title', 'updatedAt'],
      where: { id: { [Op.in]: ids.slice(i, i + 500) } },
      include: [{ model: WorkContributor, as: 'credits', include: [{ model: Contributor, as: 'contributor', attributes: ['id', 'name'] }] }]
    })
    for (const w of works) {
      const id = w.get('id') as string
      out.set(id, {
        id,
        title: w.get('title') as string,
        authors: ((w.get('credits') as WorkContributor[]) ?? [])
          .filter((c) => ['author', 'writer'].includes(c.get('role') as string))
          .map((c) => (c.get('contributor') as Contributor).get('name') as string),
        coverUrl: `/api/v2/works/${id}/cover?v=${new Date((w.get('updatedAt') as Date | undefined) ?? 0).getTime().toString(36)}`
      })
    }
  }
  return out
}

/** How far a person is into a book, over every copy of it: their furthest place. */
export async function placeIn(userId: string, workId: string): Promise<{ fraction: number; finished: boolean }> {
  const holdings = await Holding.findAll({ attributes: ['id'], include: [{ model: Edition, as: 'edition', attributes: [], where: { workId }, required: true }] })
  const events = await latestEvents(userId, { holdingIds: holdings.map((h) => h.get('id') as string) })
  let fraction = 0
  let finished = false
  for (const e of events) {
    fraction = Math.max(fraction, (e.get('fraction') as number) ?? 0)
    if (e.get('finished')) finished = true
  }
  return finished ? { fraction: 1, finished } : { fraction, finished }
}

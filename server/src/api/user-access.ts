import { Op, type Transaction } from 'sequelize'
import { UUID } from '../ids.js'
import { cleanTags } from '../library/tags.js'
import { Library, UserLibraryGrant, type User } from '../model/index.js'

/** Applies the access settings from the Admin page. Throws a readable message. */
export async function applyAccess(user: User, input: unknown, transaction?: Transaction) {
  if (input === undefined) return
  if (!input || typeof input !== 'object') throw new Error('access must be an object')
  const a = input as Record<string, unknown>
  const flag = (k: string) => {
    if (a[k] === undefined) return
    if (typeof a[k] !== 'boolean') throw new Error(`${k} must be true or false`)
    user.set(k, a[k])
  }
  for (const k of ['allLibraries', 'canDownload', 'includeUnrated', 'kidsMode']) flag(k)
  if (a.maxAgeRating !== undefined) {
    const v = a.maxAgeRating === null || a.maxAgeRating === '' ? null : Number(a.maxAgeRating)
    if (v !== null && (!Number.isInteger(v) || v < 0 || v > 21)) throw new Error('The age limit must be a whole number from 0 to 21')
    user.set('maxAgeRating', v)
  }
  if (a.hiddenTags !== undefined) user.set('hiddenTags', cleanTags(a.hiddenTags))
  if (a.clearKidsPin === true) user.set('kidsPinHash', null)
  if (a.libraryIds !== undefined) {
    if (!Array.isArray(a.libraryIds)) throw new Error('libraryIds must be a list')
    const ids = [...new Set(a.libraryIds.map(String))].filter((x) => UUID.test(x))
    const known = ids.length ? (await Library.findAll({ where: { id: { [Op.in]: ids } }, attributes: ['id'], transaction })).map((l) => l.get('id') as string) : []
    const userId = user.get('id') as string
    await UserLibraryGrant.destroy({ where: { userId, ...(known.length ? { libraryId: { [Op.notIn]: known } } : {}) }, transaction })
    const have = new Set((await UserLibraryGrant.findAll({ where: { userId }, attributes: ['libraryId'], transaction })).map((g) => g.get('libraryId') as string))
    for (const libraryId of known) if (!have.has(libraryId)) await UserLibraryGrant.create({ userId, libraryId, createdAt: new Date() }, { transaction })
  }
}

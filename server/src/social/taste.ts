import { Op } from 'sequelize'
import { filterVisibleWorkIds, type Access } from '../auth/access.js'
import { WorkUserState } from '../model/index.js'
import { bookLines, profileOf, sharers } from './people.js'

/** Ratings run from a quarter star to five. */
const WIDEST = 4.75
const LISTED = 12

/** Ratings of a person by book; private books only count for the person themselves. */
async function ratingsOf(userId: string, own: boolean): Promise<Map<string, number>> {
  const rows = await WorkUserState.findAll({ attributes: ['workId', 'rating', 'private'], where: { userId, rating: { [Op.ne]: null } } })
  return new Map(rows.filter((r) => own || !r.get('private')).map((r) => [r.get('workId') as string, Number(r.get('rating'))]))
}

/**
 * How alike two people's ratings are. Both have to share their reading, since it shows each of
 * them the other's ratings; books the person asking may not see are left out altogether.
 */
export async function taste(access: Access, otherId: string) {
  if (!(await profileOf(access.userId)).share) throw Object.assign(new Error('Share your own reading first'), { name: 'Forbidden' })
  const username = (await sharers()).get(otherId)
  if (!username || otherId === access.userId) throw Object.assign(new Error('Not found'), { name: 'NotFound' })
  // A private book of one's own would show in the other direction of the same comparison only there.
  const [mine, all] = [await ratingsOf(access.userId, true), await ratingsOf(otherId, false)]
  const visible = new Set(await filterVisibleWorkIds(access, [...all.keys()]))
  const theirs = new Map([...all].filter(([id]) => visible.has(id)))
  const both = [...theirs].filter(([id]) => mine.has(id)).map(([id, rating]) => ({ id, mine: mine.get(id)!, theirs: rating, apart: Math.abs(mine.get(id)! - rating) }))
  const agree = both.filter((b) => b.apart <= 0.5 && b.mine >= 4).sort((a, b) => b.mine + b.theirs - a.mine - a.theirs).slice(0, LISTED)
  const differ = both.filter((b) => b.apart >= 1.5).sort((a, b) => b.apart - a.apart).slice(0, LISTED)
  const favourites = [...theirs].filter(([id, rating]) => rating >= 4 && !mine.has(id)).sort((a, b) => b[1] - a[1]).slice(0, LISTED)
  const books = await bookLines([...agree, ...differ].map((b) => b.id).concat(favourites.map(([id]) => id)))
  const pair = (b: (typeof both)[number]) => ({ work: books.get(b.id)!, mine: b.mine, theirs: b.theirs })
  return {
    username,
    shared: both.length,
    match: both.length ? Math.round((1 - both.reduce((n, b) => n + b.apart, 0) / both.length / WIDEST) * 100) : null,
    agree: agree.map(pair),
    differ: differ.map(pair),
    theirFavourites: favourites.map(([id]) => books.get(id)!)
  }
}

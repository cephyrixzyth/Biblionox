import { Op, type Model, type ModelStatic } from 'sequelize'
import { filterVisibleWorkIds, type Access } from '../auth/access.js'
import { latestEvents } from '../library/progress.js'
import {
  Achievement,
  Annotation,
  BookDetails,
  BookImpression,
  BookRequest,
  Challenge,
  Edition,
  Holding,
  LibraryBook,
  WorkMedia,
  Playlist,
  PlaylistItem,
  Podcast,
  PodcastSubscription,
  Pronunciation,
  Read,
  ReadingGoal,
  ReadingHabits,
  ReadingSession,
  ReadingShelf,
  ReadingShelfItem,
  SocialComment,
  User,
  VocabularyWord,
  Work,
  WorkUserState
} from '../model/index.js'

// Named one by one: a table added later stays out until someone has looked at what it holds.
const TABLES: [string, ModelStatic<Model>, string[]][] = [
  ['books', WorkUserState, ['status', 'rating', 'review', 'reviewSpoilers', 'favourite', 'private', 'wantPrint', 'finishBy', 'createdAt', 'updatedAt']],
  ['reads', Read, ['startedAt', 'finishedAt', 'outcome', 'source', 'note']],
  ['sittings', ReadingSession, ['kind', 'device', 'startedAt', 'endedAt', 'seconds', 'fromFraction', 'toFraction', 'pages', 'mood']],
  ['highlights', Annotation, ['kind', 'text', 'note', 'locator', 'chapter', 'color', 'source', 'bookTitle', 'bookAuthor', 'data', 'createdAt']],
  ['impressions', BookImpression, ['aspects', 'moods', 'pace', 'contentNotes', 'updatedAt']],
  ['details', BookDetails, ['source', 'status', 'heat', 'tropes', 'fields', 'thoughts', 'updatedAt']],
  ['goals', ReadingGoal, ['metric', 'year', 'period', 'target', 'createdAt']],
  ['habits', ReadingHabits, ['remindAt', 'remindDays', 'restDays', 'tz']],
  ['challenges', Challenge, ['name', 'prompts', 'createdAt']],
  ['badges', Achievement, ['key', 'earnedAt']],
  ['words', VocabularyWord, ['word', 'term', 'language', 'context', 'definition', 'note', 'locator', 'state', 'lookups', 'createdAt']],
  ['pronunciations', Pronunciation, ['term', 'say']],
  ['comments', SocialComment, ['text', 'createdAt', 'editedAt']],
  ['borrowed', LibraryBook, ['title', 'author', 'place', 'note', 'dueOn', 'renewals', 'returnedAt', 'createdAt']],
  ['media', WorkMedia, ['kind', 'title', 'place', 'shared', 'file', 'seconds', 'createdAt']],
  ['requests', BookRequest, ['title', 'author', 'isbn', 'format', 'status', 'note', 'reply', 'createdAt']]
]

type Row = Record<string, unknown>
const chunks = <T>(list: T[]) => Array.from({ length: Math.ceil(list.length / 500) }, (_, i) => list.slice(i * 500, i * 500 + 500))

/** When a row is from, for putting the oldest first: databases keep them in no order of their own. */
const when = (r: Model) => {
  const has = r.constructor as ModelStatic<Model>
  const date = ['startedAt', 'finishedAt', 'createdAt', 'earnedAt', 'updatedAt'].filter((k) => k in has.getAttributes()).map((k) => r.get(k)).find(Boolean)
  return date ? new Date(date as string).getTime() : 0
}

/** Everything a person made here, to keep or take elsewhere: no files, no passwords, no keys. */
export async function ownExport(user: User, access: Access) {
  const userId = user.get('id') as string
  const found = new Map<string, Row[]>()
  for (const [name, model, keep] of TABLES) {
    const has = Object.keys(model.getAttributes())
    const rows = (await model.findAll({ where: { userId, ...(has.includes('deletedAt') ? { deletedAt: null } : {}) } as never })).sort((a, b) => when(a) - when(b))
    found.set(name, rows.map((r) => ({ workId: r.get('workId'), holdingId: r.get('holdingId'), ...Object.fromEntries(keep.map((k) => [k, r.get(k) ?? null])) })))
  }
  found.set('places', (await latestEvents(userId)).map((e) => ({ holdingId: e.get('holdingId'), fraction: e.get('fraction'), locator: e.get('locator') ?? null, finished: !!e.get('finished'), at: e.get('at') })))
  const listed = async (lists: Model[], items: ModelStatic<Model>, key: string) => {
    const rows = lists.length ? await items.findAll({ where: { [key]: { [Op.in]: lists.map((l) => l.get('id') as string) } } as never, order: [['createdAt', 'ASC']] }) : []
    return (id: unknown) => rows.filter((r) => r.get(key) === id).map((r) => r.get('workId') as string)
  }
  const shelves = await ReadingShelf.findAll({ where: { userId } })
  const onShelf = await listed(shelves, ReadingShelfItem, 'shelfId')
  const playlists = await Playlist.findAll({ where: { userId } })
  const inPlaylist = await listed(playlists, PlaylistItem, 'playlistId')

  // Titles go in beside each row, so the file means something without this server.
  const all = [...found.values()].flat()
  const ofHolding = new Map<string, string>()
  for (const ids of chunks([...new Set(all.map((r) => r.holdingId as string | null).filter((x): x is string => !!x))]))
    for (const h of await Holding.findAll({ attributes: ['id'], where: { id: { [Op.in]: ids } }, include: [{ model: Edition, as: 'edition', attributes: ['workId'] }] })) ofHolding.set(h.get('id') as string, (h.get('edition') as Edition).get('workId') as string)
  const workOf = (r: Row) => (r.workId as string | null) ?? ofHolding.get(r.holdingId as string) ?? null
  const workIds = [...new Set([...all.map(workOf), ...shelves.flatMap((s) => onShelf(s.get('id'))), ...playlists.flatMap((p) => inPlaylist(p.get('id')))].filter((x): x is string => !!x))]
  const titles = new Map<string, string>()
  for (const ids of chunks(await filterVisibleWorkIds(access, workIds))) for (const w of await Work.findAll({ attributes: ['id', 'title'], where: { id: { [Op.in]: ids } } })) titles.set(w.get('id') as string, w.get('title') as string)
  const named = (ids: string[]) => ids.map((id) => titles.get(id)).filter(Boolean)
  const plain = (rows: Row[]) =>
    rows.map((r) => {
      const about = workOf(r)
      const rest = Object.fromEntries(Object.entries(r).filter(([k]) => k !== 'workId' && k !== 'holdingId'))
      return about ? { title: titles.get(about) ?? null, ...rest } : rest
    })

  const followed = await PodcastSubscription.findAll({ where: { userId } })
  const shows = followed.length ? await Podcast.findAll({ attributes: ['id', 'title', 'feedUrl', 'ownerId'], where: { id: { [Op.in]: followed.map((f) => f.get('podcastId') as string) } } }) : []
  return {
    app: 'Biblionox',
    exportedAt: new Date().toISOString(),
    person: user.get('username'),
    ...Object.fromEntries([...found].map(([name, rows]) => [name, plain(rows)])),
    shelves: shelves.map((s) => ({ name: s.get('name'), kind: s.get('kind'), rules: s.get('rules') ?? null, books: named(onShelf(s.get('id'))) })),
    playlists: playlists.map((p) => ({ name: p.get('name'), description: p.get('description') ?? null, books: named(inPlaylist(p.get('id'))) })),
    // A feed's address can hold a subscriber's key, so only the show's name goes in; the OPML export has the addresses.
    podcasts: shows.map((s) => ({ title: s.get('title') }))
  }
}

import { Op } from 'sequelize'
import { say } from '../i18n/index.js'
import { UUID } from '../ids.js'
import { LibraryBook } from '../model/index.js'
import { publish } from '../notify/index.js'

const MOST_OUT = 200
const RETURNED_SHOWN = 100
/** How many days before a book is due its reminder goes out. */
const AHEAD = 3
const bad = (m: string) => Object.assign(new Error(m), { name: 'BadInput' })
const tidy = (v: unknown, max: number) => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().slice(0, max) : '')

function day(v: unknown): string | null {
  if (v === null || v === undefined || v === '') return null
  if (typeof v !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(v)) throw bad('A due date looks like 2026-03-31')
  const d = new Date(`${v}T00:00:00Z`)
  if (Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== v) throw bad('A due date looks like 2026-03-31')
  return v
}

const json = (b: LibraryBook) => ({
  id: b.get('id') as string,
  title: b.get('title') as string,
  author: (b.get('author') as string | null) ?? null,
  place: (b.get('place') as string | null) ?? null,
  note: (b.get('note') as string | null) ?? null,
  dueOn: (b.get('dueOn') as string | null) ?? null,
  renewals: b.get('renewals') as number,
  returnedAt: (b.get('returnedAt') as Date | null) ?? null
})

/** What someone has out, the soonest due first, and what went back lately. */
export async function libraryBooksOf(userId: string) {
  const out = await LibraryBook.findAll({ where: { userId, returnedAt: null } })
  const back = await LibraryBook.findAll({ where: { userId, returnedAt: { [Op.ne]: null } }, order: [['returnedAt', 'DESC'], ['id', 'ASC']], limit: RETURNED_SHOWN })
  // Without a date last, on every database.
  const late = (b: LibraryBook) => (b.get('dueOn') as string | null) ?? '9999'
  return {
    out: out.sort((a, b) => late(a).localeCompare(late(b)) || (a.get('title') as string).localeCompare(b.get('title') as string)).map(json),
    returned: back.map(json)
  }
}

type Input = Record<string, unknown>
function fields(input: Input): Input {
  const values: Input = {}
  if ('title' in input) {
    values.title = tidy(input.title, 300)
    if (!values.title) throw bad('A title is needed')
  }
  if ('author' in input) values.author = tidy(input.author, 300) || null
  if ('place' in input) values.place = tidy(input.place, 200) || null
  if ('note' in input) values.note = tidy(input.note, 500) || null
  if ('dueOn' in input) values.dueOn = day(input.dueOn)
  return values
}

export async function addLibraryBook(userId: string, input: Input) {
  const values = fields({ title: '', ...input })
  if ((await LibraryBook.count({ where: { userId, returnedAt: null } })) >= MOST_OUT) throw bad(`You can keep track of ${MOST_OUT} borrowed books at a time`)
  return json(await LibraryBook.create({ userId, ...values }))
}

const own = (userId: string, id: string) => (UUID.test(id) ? LibraryBook.findOne({ where: { id, userId } }) : null)

/** Changes one; null when this person has no such book. A new date given with `renewed` counts as a renewal. */
export async function changeLibraryBook(userId: string, id: string, input: Input) {
  const book = await own(userId, id)
  if (!book) return null
  const values = fields(input)
  if (input.renewed === true) {
    if (!values.dueOn) throw bad('A renewal needs the new due date')
    values.renewals = (book.get('renewals') as number) + 1
  }
  if (typeof input.returned === 'boolean' && input.returned !== !!book.get('returnedAt')) values.returnedAt = input.returned ? new Date() : null
  return json(await book.update(values))
}

export async function removeLibraryBook(userId: string, id: string): Promise<boolean> {
  const book = await own(userId, id)
  await book?.destroy()
  return !!book
}

/** Tells people which of their books are due in the next days, and once more when one is late. */
export async function remindLibraryBooks(now = new Date()): Promise<number> {
  const today = now.toISOString().slice(0, 10)
  const soon = new Date(now.getTime() + AHEAD * 86_400_000).toISOString().slice(0, 10)
  let sent = 0
  for (const book of await LibraryBook.findAll({ where: { returnedAt: null, dueOn: { [Op.lte]: soon } }, order: [['dueOn', 'ASC']] })) {
    const { title, dueOn, place } = json(book)
    const late = dueOn! < today
    const mark = `${dueOn}${late ? ' late' : ''}`
    if (book.get('reminded') === mark) continue
    await publish({
      event: 'library.due',
      title: late ? say('A library book is late') : say('A library book is due soon'),
      body: place
        ? say(late ? '{title} was due back at {place} on {date}.' : '{title} is due back at {place} on {date}.', { title, place, date: dueOn! })
        : say(late ? '{title} was due back on {date}.' : '{title} is due back on {date}.', { title, date: dueOn! }),
      level: late ? 'warning' : 'info',
      userIds: [book.get('userId') as string],
      link: '#/borrowed'
    })
    await book.update({ reminded: mark }, { silent: true })
    sent++
  }
  return sent
}

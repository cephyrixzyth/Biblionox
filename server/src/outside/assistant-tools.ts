/** Calls this server's own API (the path after /api/v2) as the signed-in person. Throws the API's own message when it says no. */
export type ToolCall = (method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE', path: string, body?: unknown) => Promise<unknown>

export interface AssistantTool {
  name: string
  title: string
  description: string
  /** JSON Schema properties of the arguments. */
  input: Record<string, object>
  required?: string[]
  /** Changes something, so a read-only key can't use it. */
  writes?: boolean
  /** Doing it twice is the same as doing it once. */
  idempotent?: boolean
  /** Reaches beyond this server (asks metadata sources, starts a search for a book). */
  openWorld?: boolean
  run: (args: Record<string, unknown>, api: ToolCall) => Promise<unknown>
}

type Json = Record<string, unknown>

const query = (params: Record<string, unknown>) => {
  const q = new URLSearchParams()
  for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== null && v !== '') q.set(k, String(v))
  const s = q.toString()
  return s ? `?${s}` : ''
}
const id = (v: unknown) => encodeURIComponent(String(v))
const percent = (fraction: unknown) => Math.round(Number(fraction ?? 0) * 100)

/** A book as an assistant needs it: who, what, which formats, and where the person is in it. */
function book(w: Json) {
  const progress = Object.values((w.progress ?? {}) as Record<string, Json>).sort((a, b) => String(b.at).localeCompare(String(a.at)))[0]
  const mine = (w.mine ?? {}) as Json
  const people = (w.contributors ?? []) as { name: string; role: string }[]
  const authors = people.filter((c) => c.role === 'author' || c.role === 'writer').map((c) => c.name)
  const narrators = people.filter((c) => c.role === 'narrator').map((c) => c.name)
  const series = ((w.series ?? []) as { id: string; name: string; position: string | null }[]).map((s) => ({ id: s.id, name: s.name, number: s.position }))
  return {
    id: w.id,
    title: w.title,
    ...(w.subtitle ? { subtitle: w.subtitle } : {}),
    authors,
    ...(narrators.length ? { narrators } : {}),
    ...(series.length ? { series } : {}),
    formats: w.formats,
    ...(w.language ? { language: w.language } : {}),
    added: String(w.addedAt ?? '').slice(0, 10),
    status: mine.status ?? (progress ? (progress.finished ? 'finished' : 'reading') : 'unread'),
    ...(progress ? { progressPercent: progress.finished ? 100 : percent(progress.fraction), lastOpened: String(progress.at ?? '').slice(0, 10) } : {}),
    ...(mine.rating != null ? { rating: mine.rating } : {}),
    ...(mine.favourite ? { favourite: true } : {})
  }
}

const paging = {
  limit: { type: 'integer', minimum: 1, maximum: 100, description: 'How many to return (default 25).' },
  offset: { type: 'integer', minimum: 0, description: 'How many to skip, for the next page.' }
}
const FORMATS = ['ebook', 'audiobook', 'comic', 'physical']
const STATUSES = ['unread', 'want', 'reading', 'paused', 'finished', 'dnf']

export const ASSISTANT_TOOLS: AssistantTool[] = [
  {
    name: 'search_library',
    title: 'Search the library',
    description: 'Finds books, authors, series, shelves and the person\'s own highlights by words in their names or text. When the server keeps the text of books, also finds passages inside them. Use list_books instead to filter by format, reading status, author or series.',
    input: { query: { type: 'string', description: 'Words to look for.' }, limit: { type: 'integer', minimum: 1, maximum: 50, description: 'Most books to return (default 12).' } },
    required: ['query'],
    run: async (a, api) => {
      const r = (await api('GET', `/search${query({ q: a.query, limit: a.limit })}`)) as Json
      return {
        totalBooks: r.totalWorks,
        books: ((r.works ?? []) as Json[]).map(book),
        authors: r.authors,
        series: r.series,
        shelves: r.shelves,
        highlights: ((r.highlights ?? []) as Json[]).map((h) => ({ bookId: h.workId, book: h.bookTitle, chapter: h.chapter, text: h.text, note: h.note })),
        passages: ((r.inside ?? []) as Json[]).map((h) => ({ bookId: h.workId, book: h.title, heading: h.heading, text: [h.before, h.match, h.after].filter(Boolean).join('') }))
      }
    }
  },
  {
    name: 'list_books',
    title: 'List books',
    description: 'Lists books in the library, filtered and sorted. Answers "what am I reading", "which audiobooks have I finished", "what did I add this month", "my five-star books" and the like. Gives the total, so it also counts.',
    input: {
      title: { type: 'string', description: 'Only books whose title has these words.' },
      format: { type: 'string', enum: FORMATS },
      status: { type: 'string', enum: STATUSES, description: 'The person\'s own reading status. dnf is "did not finish".' },
      authorId: { type: 'string', description: 'An author id from list_authors or search_library.' },
      seriesId: { type: 'string', description: 'A series id from list_series or search_library.' },
      libraryId: { type: 'string', description: 'A library id from list_libraries.' },
      favourite: { type: 'boolean', description: 'Only books the person marked as a favourite.' },
      minRating: { type: 'number', minimum: 0.25, maximum: 5, description: 'Only books the person rated at least this many stars.' },
      addedWithinDays: { type: 'integer', minimum: 1, description: 'Only books added in the last this many days.' },
      sort: { type: 'string', enum: ['title', 'author', 'added', 'rating', 'ddc', 'lcc'], description: 'title (default), author, added (newest first) or rating (the person\'s highest first), ddc or lcc (Dewey or Library of Congress shelf order).' },
      ...paging
    },
    run: async (a, api) => {
      const r = (await api('GET', `/works${query({ q: a.title, format: a.format, status: a.status, authorId: a.authorId, seriesId: a.seriesId, libraryId: a.libraryId, favourite: a.favourite === true ? 'true' : undefined, minRating: a.minRating, addedWithinDays: a.addedWithinDays, sort: a.sort, limit: a.limit ?? 25, offset: a.offset })}`)) as Json
      return { total: r.total, books: ((r.works ?? []) as Json[]).map(book) }
    }
  },
  {
    name: 'get_book',
    title: 'Get one book',
    description: 'Everything about one book: its description, editions and formats, and the person\'s own status, rating, review and dates read.',
    input: { bookId: { type: 'string', description: 'A book id from search_library or list_books.' } },
    required: ['bookId'],
    run: async (a, api) => {
      const [w, journal] = (await Promise.all([api('GET', `/works/${id(a.bookId)}`), api('GET', `/journal/works/${id(a.bookId)}`).catch(() => null)])) as [Json, Json | null]
      const state = (journal?.state ?? {}) as Json
      return {
        ...book(w),
        description: w.description ?? null,
        ageRating: w.ageRating ?? null,
        editions: ((w.editions ?? []) as Json[])
          .filter((e) => ((e.holdings ?? []) as unknown[]).length)
          .map((e) => ({
            format: e.format,
            language: e.language,
            publisher: e.publisher,
            released: e.releaseDate,
            isbn: e.isbn,
            ...(e.durationSec ? { hours: Math.round((Number(e.durationSec) / 3600) * 10) / 10 } : {}),
            copies: ((e.holdings ?? []) as Json[]).map((h) => ({ kind: h.kind, ...(h.store ? { store: h.store } : {}), ...(h.room || h.shelf ? { where: [h.room, h.shelf].filter(Boolean).join(', ') } : {}), files: ((h.files ?? []) as unknown[]).length }))
          })),
        review: state.review ?? null,
        reads: ((journal?.reads ?? []) as Json[]).map((r) => ({ started: r.startedAt, finished: r.finishedAt, outcome: r.outcome }))
      }
    }
  },
  {
    name: 'continue_reading',
    title: 'What is in progress',
    description: 'The books the person has started and not finished, most recently opened first.',
    input: {},
    run: async (_a, api) => ({ books: (((await api('GET', '/continue')) as Json).works as Json[]).map(book) })
  },
  ...(['authors', 'series'] as const).map(
    (kind): AssistantTool => ({
      name: `list_${kind}`,
      title: kind === 'authors' ? 'List authors' : 'List series',
      description: `${kind === 'authors' ? 'Authors' : 'Series'} in the library with how many books each has, by name. Pass an id to list_books to see the books${kind === 'series' ? ', or use get_series for them in reading order' : ''}.`,
      input: { name: { type: 'string', description: 'Only names with this text.' }, ...paging },
      run: async (a, api) => {
        const r = (await api('GET', `/${kind}${query({ q: a.name, limit: a.limit ?? 25, offset: a.offset })}`)) as Json
        return { total: r.total, [kind]: ((r[kind] ?? []) as Json[]).map((x) => ({ id: x.id, name: x.name, books: x.books })) }
      }
    })
  ),
  {
    name: 'get_series',
    title: 'Get one series',
    description: 'A series with its books in reading order, and where the person is in each. Answers "what comes next in this series".',
    input: { seriesId: { type: 'string', description: 'A series id from list_series or search_library.' } },
    required: ['seriesId'],
    run: async (a, api) => {
      const r = (await api('GET', `/series/${id(a.seriesId)}`)) as Json
      return { id: r.id, name: r.name, books: ((r.works ?? []) as Json[]).map(book) }
    }
  },
  {
    name: 'list_libraries',
    title: 'List libraries',
    description: 'The libraries this person can use, with what each holds (books, audiobooks, comics, manga, podcasts, physical books, periodicals).',
    input: {},
    run: (_a, api) => api('GET', '/libraries')
  },
  {
    name: 'list_shelves',
    title: 'List shelves',
    description: 'The person\'s own shelves (lists of books they keep, or saved filters) with how many books each has.',
    input: {},
    run: async (_a, api) => ({ shelves: (((await api('GET', '/shelves')) as Json).shelves as Json[]).map((s) => ({ id: s.id, name: s.name, kind: s.kind, books: s.books })) })
  },
  {
    name: 'get_shelf',
    title: 'Get one shelf',
    description: 'The books on one of the person\'s shelves.',
    input: { shelfId: { type: 'string', description: 'A shelf id from list_shelves.' }, ...paging },
    required: ['shelfId'],
    run: async (a, api) => {
      const r = (await api('GET', `/shelves/${id(a.shelfId)}${query({ limit: a.limit ?? 25, offset: a.offset })}`)) as Json
      return { id: r.id, name: r.name, kind: r.kind, total: r.total ?? r.books, books: ((r.works ?? []) as Json[]).map(book) }
    }
  },
  {
    name: 'reading_stats',
    title: 'Reading statistics',
    description: 'How much the person has read and listened to lately: time, days active, streaks, books finished, and their goals for the year.',
    input: { days: { type: 'integer', minimum: 1, maximum: 3660, description: 'How many days back to look (default 30).' }, timeZone: { type: 'string', description: 'The person\'s time zone, such as Europe/Madrid, so days start at their midnight.' } },
    run: async (a, api) => {
      const [stats, goals] = (await Promise.all([api('GET', `/journal/stats${query({ days: a.days ?? 30, tz: a.timeZone })}`), api('GET', `/journal/goals${query({ tz: a.timeZone })}`)])) as [Json, Json]
      // Day-by-day figures for a long stretch would drown the rest; the totals cover it.
      const { days, ...rest } = stats as { days?: unknown[] }
      return { ...rest, ...(days && days.length <= 62 ? { days } : {}), goals: goals.goals }
    }
  },
  {
    name: 'list_highlights',
    title: 'List highlights and notes',
    description: 'The person\'s own highlights, notes and bookmarks, newest first: from one book, or matching some words.',
    input: { bookId: { type: 'string', description: 'Only highlights from this book.' }, query: { type: 'string', description: 'Only highlights or notes with these words.' }, ...paging },
    run: async (a, api) => {
      const r = (await api('GET', `/annotations${query({ workId: a.bookId, q: a.query, limit: a.limit ?? 25, offset: a.offset })}`)) as Json
      return { highlights: ((r.annotations ?? []) as Json[]).map((h) => ({ bookId: h.workId, book: h.workTitle ?? h.bookTitle, kind: h.kind, chapter: h.chapter, text: h.text, note: h.note, colour: h.color, made: String(h.createdAt ?? '').slice(0, 10) })) }
    }
  },
  {
    name: 'search_inside_book',
    title: 'Search inside one book',
    description: 'Passages in one book\'s text with the given words. Only for ebooks, and only when the server keeps the text of books.',
    input: { bookId: { type: 'string', description: 'A book id.' }, query: { type: 'string', description: 'Words to look for.' } },
    required: ['bookId', 'query'],
    run: async (a, api) => {
      const r = (await api('GET', `/search/inside/${id(a.bookId)}${query({ q: a.query })}`)) as Json
      return { passages: ((r.hits ?? []) as Json[]).slice(0, 40).map((h) => ({ heading: h.heading, text: [h.before, h.match, h.after].filter(Boolean).join('') })) }
    }
  },
  {
    name: 'upcoming_releases',
    title: 'Upcoming releases',
    description: 'Books on the wanted list with a release date in the coming days: new books by followed authors and series, and books that were asked for.',
    input: { days: { type: 'integer', minimum: 1, maximum: 730, description: 'How many days ahead to look (default 90).' } },
    run: async (a, api) => {
      const to = new Date(Date.now() + (Number(a.days) || 90) * 86_400_000).toISOString().slice(0, 10)
      const r = (await api('GET', `/acquisition/calendar${query({ to })}`)) as Json
      return { releases: ((r.entries ?? []) as Json[]).map((e) => ({ bookId: e.workId, title: e.title, authors: e.authors, series: e.series, number: e.position, format: e.format, releases: e.releaseDate, status: e.status })) }
    }
  },
  {
    name: 'list_requests',
    title: 'List book requests',
    description: 'The books this person has asked the server to get, with where each request stands, and how many requests they have left.',
    input: {},
    run: async (_a, api) => {
      const r = (await api('GET', '/requests')) as Json
      return { requests: ((r.requests ?? []) as Json[]).map((q) => ({ id: q.id, title: q.title, author: q.author, format: q.format, status: q.status, reply: q.reply ?? undefined, asked: String(q.createdAt ?? '').slice(0, 10) })), quota: r.quota }
    }
  },
  {
    name: 'update_my_book',
    title: 'Update my status, rating or review',
    description: 'Sets the person\'s own reading status, star rating, review or favourite mark for a book. Only what is given changes. Ask before changing a review they wrote.',
    input: {
      bookId: { type: 'string', description: 'A book id.' },
      status: { type: ['string', 'null'], enum: ['want', 'reading', 'paused', 'finished', 'dnf', null], description: 'null goes back to what their progress says.' },
      rating: { type: ['number', 'null'], minimum: 0.25, maximum: 5, description: 'Stars, in quarters. null removes the rating.' },
      review: { type: ['string', 'null'], description: 'Their review. null removes it.' },
      favourite: { type: 'boolean' }
    },
    required: ['bookId'],
    writes: true,
    idempotent: true,
    run: async (a, api) => {
      const patch: Json = {}
      for (const k of ['status', 'rating', 'review', 'favourite']) if (k in a) patch[k] = a[k]
      if (!Object.keys(patch).length) throw new Error('Give a status, rating, review or favourite to set')
      return api('PATCH', `/journal/works/${id(a.bookId)}`, patch)
    }
  },
  {
    name: 'add_to_shelf',
    title: 'Add a book to a shelf',
    description: 'Puts a book on one of the person\'s own shelves (a shelf they fill by hand, not a saved filter).',
    input: { shelfId: { type: 'string', description: 'A shelf id from list_shelves.' }, bookId: { type: 'string', description: 'A book id.' } },
    required: ['shelfId', 'bookId'],
    writes: true,
    idempotent: true,
    run: async (a, api) => {
      await api('PUT', `/shelves/${id(a.shelfId)}/works/${id(a.bookId)}`)
      return { added: true }
    }
  },
  {
    name: 'remove_from_shelf',
    title: 'Take a book off a shelf',
    description: 'Takes a book off one of the person\'s own shelves. The book stays in the library.',
    input: { shelfId: { type: 'string', description: 'A shelf id from list_shelves.' }, bookId: { type: 'string', description: 'A book id.' } },
    required: ['shelfId', 'bookId'],
    writes: true,
    idempotent: true,
    run: async (a, api) => {
      await api('DELETE', `/shelves/${id(a.shelfId)}/works/${id(a.bookId)}`)
      return { removed: true }
    }
  },
  {
    name: 'request_book',
    title: 'Ask for a book',
    description: 'Asks the server to get a book that is not in the library. It counts against the person\'s request quota and may wait for an admin to approve it, so only use it when they ask for the book.',
    input: {
      title: { type: 'string' },
      author: { type: 'string' },
      isbn: { type: 'string' },
      format: { type: 'string', enum: ['ebook', 'audiobook', 'comic'] },
      note: { type: 'string', description: 'A note for the admin who decides.' }
    },
    required: ['title', 'format'],
    writes: true,
    openWorld: true,
    run: async (a, api) => {
      const r = (await api('POST', '/requests', { title: a.title, author: a.author, isbn: a.isbn, format: a.format, note: a.note })) as Json
      return { id: r.id, title: r.title, author: r.author, format: r.format, status: r.status }
    }
  }
]

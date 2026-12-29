import type { EpisodeSkips, ListeningSettings, Pause, SettingsResponse } from './listening.js'
import type { DiscoverySettings, DiscoveryShelfData, DiscoverySource, DiscoveryShelfId, HomeData, HomeLayout } from './discovery.js'
export interface About {
  name: string
  license: string
  source: string | null
  /** Set on a public demo server: its read-only account. */
  demo?: { username: string; password: string } | null
}

export interface Health {
  status: 'ok' | 'error'
  database: string
}

export interface SessionUser {
  id: string
  username: string
  role: string
  /** False when an admin turned off downloads (and e-reader sync) for this person. */
  canDownload?: boolean
  /** Only books rated for children show, and nothing can be changed. */
  kidsMode?: boolean
  /** A child's account: one with an age limit, which can have reading limits and stickers. */
  child?: boolean
  /** Two-step sign-in is on. */
  twoFactor?: boolean
}

export interface ReadingLimits {
  dailyMinutes: number | null
  quietFrom: string | null
  quietTo: string | null
  tz: string
}

export interface ReadingLimitNow {
  /** Why the books are shut, or null while they are open. */
  stop: 'time' | 'bedtime' | null
  dailyMinutes: number | null
  minutesLeft: number | null
  /** When bedtime ends, while it is bedtime. */
  until: string | null
}

export interface StickerGiven {
  id: string
  picture: string
  note: string | null
  from: string
  at: string
  isNew: boolean
}

export interface ChildReading {
  id: string
  username: string
  limits: ReadingLimits
  minutesToday: number
  minutesWeek: number
  finishedWeek: number
  reading: { workId: string; title: string; fraction: number }[]
  stickers: StickerGiven[]
}

/** What the sign-in screen offers. */
export interface SignInMethods {
  password: boolean
  /** Passwords kept in a directory (LDAP) work here. */
  directory?: boolean
  sso: { label: string } | null
  /** A link to choose a new password can be sent by mail. */
  reset?: boolean
  /** A trusted reverse proxy already knows who this is. */
  proxy: boolean
  /** Someone has a passkey for the address this server was asked at. */
  passkey?: boolean
}

export type LoginResult = { token: string; user: SessionUser } | { twoFactor: true; ticket: string }

/** A series or an author, with how many of the library's books they have. */
export interface PersonSummary {
  id: string
  name: string
  books: number
  /** Up to three of its books (a series in reading order), for showing their covers. */
  covers?: string[]
}

export interface PersonDetail {
  id: string
  name: string
  works: WorkSummary[]
  /** For a series: how far you are through it. */
  progress?: SeriesProgress
  /** For an author: who they are, once looked up. */
  profile?: AuthorProfile | null
  /** For a series: the bigger one it is part of. */
  parent?: SeriesFamily['parent']
  /** For a series: those that are part of it. */
  within?: SeriesFamily['within']
}

export interface SeriesFamily {
  parent: { id: string; name: string; place: string | null } | null
  within: { id: string; name: string; place: string | null; books: number; covers: string[] }[]
}

export interface AuthorProfile {
  life: string | null
  born: string | null
  died: string | null
  awards: { en: string | null; es: string | null; year: number | null }[]
  picture: boolean
  /** The page it came from. */
  source: string
}

export interface SeriesProgress {
  read: number
  /** Books of the series there are to read. */
  total: number
  /** The first one not finished, in reading order. */
  next: string | null
  /** Whole numbers with no book in the library. */
  gaps: number[]
}

/** A filter over the library, as the library list takes it and a smart shelf saves it. */
export interface WorkRules {
  q?: string
  libraryId?: string
  format?: 'ebook' | 'audiobook' | 'comic' | 'physical'
  status?: ReadingStatus
  authorId?: string
  seriesId?: string
  /** Any of these; likewise tags, publishers and languages. */
  genres?: string[]
  tags?: string[]
  publishers?: string[]
  languages?: string[]
  yearFrom?: number
  yearTo?: number
  /** Only books added in the last this many days. */
  addedWithinDays?: number
  /** Only books you marked as a favourite. */
  favourite?: boolean
  /** Only books you rated at least this. */
  minRating?: number
  /** The start of a Dewey number (82, 823.9), and a Library of Congress class (Q, QA, QA76). */
  ddc?: string
  lcc?: string
  sort?: 'title' | 'author' | 'added' | 'rating' | 'ddc' | 'lcc'
}

export interface LibraryFacet {
  value: string
  name: string
  books: number
}

export interface LibraryFacets {
  genres: LibraryFacet[]
  tags: LibraryFacet[]
  publishers: LibraryFacet[]
  languages: LibraryFacet[]
  years: { min: number; max: number } | null
}

export type PickReason = { code: 'reading' | 'paused' | 'want' | 'recent' | 'unread' } | { code: 'series'; series: string }

/** A letter (or # for the rest) and the place in the list where it starts. */
export interface LetterStart {
  letter: string
  offset: number
}

/** How one book of a selection went. */
export interface SelectionResult {
  workId: string
  ok: boolean
  title?: string
  error?: string
}

/** unread, reading and finished follow your progress unless you set a status; the rest you set yourself. */
export type ReadingStatus = 'unread' | 'want' | 'reading' | 'paused' | 'finished' | 'dnf'
/** A status you can set on a book by hand. */
export type UserStatus = 'want' | 'reading' | 'paused' | 'finished' | 'dnf'

/** Your own take on a book, as list cards show it. */
export interface MyTake {
  status: UserStatus | null
  /** 0.25 to 5 in quarter stars. */
  rating: number | null
  favourite: boolean
}

export interface ReadThrough {
  id: string
  outcome: 'reading' | 'finished' | 'dnf'
  startedAt: string | null
  finishedAt: string | null
  /** manual, progress, or where it was imported from. */
  source: string
  /** Why it was put down, or anything else about this read. */
  note?: string | null
}

/** How much a day gets a book finished by the chosen date. */
export interface FinishPlan {
  days: number
  percentLeft: number
  percentPerDay: number
  pagesPerDay: number | null
}

export interface WorkJournal extends MyTake {
  review: string | null
  reviewSpoilers: boolean
  private: boolean
  /** On this person's wishlist of books to buy in print. */
  wantPrint?: boolean
  /** The day this person wants it finished by, as YYYY-MM-DD. */
  finishBy?: string | null
  finishPlan?: FinishPlan | null
  timesRead: number
  reads: ReadThrough[]
  /** Other people on this server who rated or reviewed it. */
  others: { username: string | null; rating: number | null; review: string | null; reviewSpoilers: boolean; at: string }[]
}

export type JournalPatch = Partial<Pick<WorkJournal, 'status' | 'rating' | 'review' | 'reviewSpoilers' | 'favourite' | 'private' | 'finishBy'>>

export interface ReadingSpeedInfo {
  wordsPerMinute: number | null
  pagesPerHour: number | null
  /** Hours of reading it goes by. */
  hours: number
}

/** How a sitting felt. */
export const SITTING_MOODS = ['delighted', 'calm', 'amused', 'gripped', 'moved', 'puzzled', 'bored', 'sleepy'] as const
export type SittingMood = (typeof SITTING_MOODS)[number]

export interface Sitting {
  id: string
  seconds: number
  fromFraction: number | null
  toFraction: number | null
  pages: number | null
  mood: SittingMood | null
}

export interface ReadingSessionInfo {
  id: string
  kind: 'read' | 'listen'
  device: string | null
  startedAt: string
  endedAt: string
  seconds: number
  fromFraction: number | null
  toFraction: number | null
  mood?: SittingMood | null
  workId: string | null
  format: string | null
  title: string | null
}

export interface ReadingStats {
  timeZone: string
  from: string
  to: string
  totals: { readSeconds: number; listenSeconds: number; activeDays: number; finishedAllTime: number }
  streak: { current: number; longest: number }
  days: { date: string; readSeconds: number; listenSeconds: number }[]
  topBooks: { workId: string; title: string; authors: string[]; seconds: number }[]
  finishedByYear: { year: number; count: number }[]
}

/** Time and finished books for one name, such as a genre. */
export interface ReadingSlice {
  name: string
  seconds: number
  finished: number
}

/** Where reading time went between two days, and records of all time. */
export interface ReadingInsights {
  from: string
  to: string
  timeZone: string
  totals: { seconds: number; activeDays: number; finished: number }
  /** The month before a whole month, otherwise as many days again. */
  before: { seconds: number; activeDays: number; finished: number }
  groups: Record<'genre' | 'author' | 'language' | 'decade' | 'format', ReadingSlice[]>
  /** Seconds in each hour of the day, from midnight. */
  hours: number[]
  /** Seconds on each day of the week, from Monday. */
  weekdays: number[]
  finished: { workId: string; title: string; authors: string[]; date: string }[]
  records: {
    bestDay: { date: string; seconds: number } | null
    longestSitting: { seconds: number; date: string; workId: string | null; title: string } | null
    bestMonth: { month: string; finished: number } | null
  }
}

export interface YearInReview {
  year: number
  timeZone: string
  finished: { workId: string; title: string; authors: string[]; finishedAt: string; rating: number | null; favourite: boolean }[]
  totals: { books: number; readSeconds: number; listenSeconds: number; activeDays: number }
  longestStreak: number
  busiestMonth: number | null
  months: { month: number; seconds: number; finished: number }[]
  topAuthors: { name: string; books: number }[]
  averageRating: number | null
}

export interface ReadingGoal {
  id: string
  metric: 'books' | 'minutes' | 'pages' | 'days'
  period: 'day' | 'week' | 'month' | 'year'
  /** The year a book goal is for; null for a daily minutes goal. */
  year: number | null
  target: number
  progress: number
}

export interface ShelfSummary {
  id: string
  name: string
  kind: 'manual' | 'smart'
  /** The shelf this one stands in. */
  parentId: string | null
  /** A smart shelf's filter; null on a manual shelf. */
  rules: WorkRules | null
  books: number
  /** Up to three of its books, for showing their covers (left out when listed for one book). */
  covers?: string[]
  /** When listed for one book: whether this manual shelf holds it. */
  contains?: boolean
}

export interface ShelfPage extends ShelfSummary {
  total: number
  works: WorkSummary[]
}

export interface LibrarySummary {
  id: string
  name: string
  type: string
}

export interface Contribution {
  id: string
  name: string
  role: string
}

export interface FileInfo {
  id: string
  name: string
  format: string
  mime: string
  size: number | null
  trackIndex: number | null
  durationSec: number | null
  chapters: { title: string; start: number; end: number }[] | null
  url: string
  /** Set when the readers open another form of the file: CBR, CB7 and CBT come as a CBZ from here, documents as an EPUB. */
  readUrl?: string
  /** The formats the server can turn the file into. */
  convertsTo?: string[]
}

/** Where a place in a book is on OpenStreetMap. Opened only when someone asks, as the name goes to that site. */
export const placeOnMap = (name: string) => `https://www.openstreetmap.org/search?query=${encodeURIComponent(name)}`

/** Formats the server repacks as CBZ for reading. */
export const CONVERTED_COMIC_FORMATS = ['cbr', 'cb7', 'cbt']

/** Text, web pages and office documents, which the server makes into an EPUB for reading. */
export const CONVERTED_DOCUMENT_FORMATS = ['txt', 'md', 'html', 'htm', 'xhtml', 'docx', 'odt', 'rtf']

/**
 * The file as the readers should load and save it: a CBR, CB7 or CBT becomes the CBZ the server
 * makes from it, and a document becomes an EPUB. Its size is unknown until it has been fetched. Other files come back unchanged.
 */
export function forReading(file: FileInfo): FileInfo {
  if (!file.readUrl) return file
  const [format, mime] = file.readUrl.endsWith('/epub') ? ['epub', 'application/epub+zip'] : ['cbz', 'application/vnd.comicbook+zip']
  return { ...file, url: file.readUrl, readUrl: undefined, format, mime, name: `${file.name.replace(/\.[^.]+$/, '')}.${format}`, size: null }
}

export interface HoldingInfo {
  id: string
  kind: 'local' | 'store' | 'physical'
  libraryId: string | null
  store: string | null
  room: string | null
  shelf: string | null
  files?: FileInfo[]
}

export interface EditionInfo {
  id: string
  format: 'ebook' | 'audiobook' | 'comic' | 'physical'
  language: string | null
  publisher: string | null
  releaseDate: string | null
  isbn: string | null
  durationSec: number | null
  contributors: Contribution[]
  holdings: HoldingInfo[]
}

export interface ProgressInfo {
  fraction: number
  positionSec: number | null
  locator: string | null
  finished: boolean
  device: string | null
  at: string
}

export interface WorkSummary {
  id: string
  title: string
  subtitle: string | null
  sortTitle: string | null
  language: string | null
  contributors: Contribution[]
  series: { id: string; name: string; position: string | null }[]
  formats: string[]
  progress?: Record<string, ProgressInfo>
  /** Where the cover picture is; it answers 404 when the book has none. Add `&w=240|480|960` for a smaller one. */
  coverUrl?: string
  addedAt: string
  /** Your status, stars and favourite. */
  mine?: MyTake
}

/** A book like another one, and what the two share. */
export interface SimilarWork extends WorkSummary {
  shares: { author: string | null; tags: string[] }
}

export interface WorkDetail extends WorkSummary {
  description: string | null
  editions: EditionInfo[]
  /** Dewey and Library of Congress numbers. */
  ddc?: string | null
  lcc?: string | null
}

export interface TimeEstimate {
  holdingId: string
  workId: string
  format: string
  fraction: number
  finished: boolean
  /** The whole book at this person's pace (an audiobook at their playback speed). */
  secondsForBook: number
  secondsLeft: number
  /** Null when their recent reading doesn't say when they might finish. */
  finishInDays: number | null
  basis: 'book' | 'average' | 'audio'
}

export interface TimeToReadBook extends TimeEstimate {
  work: WorkSummary
}

/** This year's book goal. `workIds` are the books finished, newest first, at most 60. */
export interface GoalCard {
  goal: { year: number; target: number; progress: number; pace: number | null; workIds: string[] } | null
  works: WorkSummary[]
}

/** The last seven days, oldest first, and the time in the seven before. */
export interface WeekCard {
  seconds: number
  lastWeek: number
  days: { date: string; seconds: number; workIds: string[] }[]
  works: WorkSummary[]
}

/** Series you read from that have numbers missing. */
export interface SeriesGapsCard {
  series: { id: string; name: string; gaps: number[]; places: ({ workId: string } | { missing: number })[] }[]
  works: WorkSummary[]
}

export interface ProgressUpdate {
  holdingId: string
  fraction: number
  positionSec?: number
  locator?: string
  finished?: boolean
  device?: string
  /** Reading incognito: the server saves nothing. */
  incognito?: boolean
  /** When the position was reached (ISO time), for saves sent later from an offline queue. */
  at?: string
}

/** One pen or marker line. Points run x, y, x, y in PDF points from the page's top-left corner. */
export interface InkStroke {
  color: string
  width: number
  tool: 'pen' | 'marker'
  points: number[]
  /** How hard the pen pressed at each point, 0 to 1, when the pen reports it. The line is wider where it pressed harder. */
  pressure?: number[]
}

export type MarkStyleName = 'highlight' | 'underline' | 'squiggly' | 'strikethrough'

/** Where a mark sits on a PDF page, in PDF points from the top-left corner of the page as shown. */
export interface AnnotationData {
  /** How a highlight is drawn; left out for a plain one. */
  style?: MarkStyleName
  /** The page size the positions were measured on. */
  size?: [number, number]
  /** A highlight's boxes: x, y, width, height. */
  rects?: [number, number, number, number][]
  /** Where a note is pinned. */
  at?: [number, number]
  /** A drawing's lines. */
  strokes?: InkStroke[]
}

export interface Annotation {
  id: string
  workId: string
  holdingId: string | null
  /** EPUB CFI, or "page:<n>" for PDFs and comics. */
  locator: string
  kind: 'highlight' | 'note' | 'bookmark' | 'drawing'
  text: string | null
  note: string | null
  color: string | null
  /** Short tags the person put on it; sent with lists. */
  topics?: string[]
  /** Sent when the annotations of one work are listed. */
  data?: AnnotationData | null
  createdAt: string
  updatedAt: string
}

export interface DailyHighlight extends Omit<Annotation, 'workId' | 'locator' | 'data'> {
  workId: string | null
  locator: string | null
  chapter: string | null
  source: string
  bookTitle: string | null
  bookAuthor: string | null
  workTitle: string | null
  workAuthor: string | null
}

export type AnnotationInput = Pick<Annotation, 'workId' | 'locator' | 'kind'> &
  Partial<Pick<Annotation, 'holdingId' | 'text' | 'note' | 'color' | 'data'>> & {
    /** Saving again with the same key replaces the earlier annotation, as each page's drawing does. */
    externalKey?: string
  }

export type ReadAlongState = 'queued' | 'aligning' | 'paused' | 'failed' | 'cancelled' | 'ready' | 'stale'

export interface ReadAlongInfo {
  id: string
  workId: string
  /** The EPUB that was aligned. */
  textFileId: string
  /** The audiobook it was aligned with. */
  audioHoldingId: string
  audioFileIds: string[]
  language: string
  model: string | null
  state: ReadAlongState
  /** A sync map exists; an older one stays usable while a new one is made. */
  hasMap: boolean
  stage: string | null
  progress: number
  error: string | null
  stats: { sentences: number; matched: number; interpolated: number; unread: number; audioSeconds: number; alignedSeconds: number } | null
  updatedAt: string
}

export interface SyncSentence {
  id: string
  /** Chapter document, as a path inside the EPUB. */
  href: string
  text: string
  /** Index into audioFileIds. */
  track: number
  start: number
  end: number
  kind: 'matched' | 'interpolated' | 'unread'
}

export interface ReadAlongMap {
  id: string
  textFileId: string
  audioHoldingId: string
  audioFileIds: string[]
  map: {
    version: 1
    language: string
    tracks: { name: string; duration: number | null }[]
    chapters: { href: string; title: string | null; status: string; sentences: number; matched: number; score: number | null }[]
    sentences: SyncSentence[]
  }
}

export type RequestFormat = 'ebook' | 'audiobook' | 'comic'
export type RequestStatus = 'pending' | 'approved' | 'downloading' | 'available' | 'declined' | 'failed'

/** A book suggestion from a metadata provider. */
export interface BookCandidate {
  title: string
  authors?: string[]
  publisher?: string
  publishedDate?: string
  isbn?: string
  description?: string
  language?: string
  provider?: string
  series?: { name: string; position?: string }[]
}

export interface BookRequest {
  id: string
  userId: string
  username: string | null
  title: string
  author: string | null
  isbn: string | null
  format: RequestFormat
  candidate: BookCandidate | null
  status: RequestStatus
  note: string | null
  reply: string | null
  workId: string | null
  createdAt: string
}

export interface RequestQuota {
  limit: number
  days: number
  used: number
  left: number
}

export interface RequestInput {
  format: RequestFormat
  title?: string
  author?: string
  isbn?: string
  note?: string
  candidate?: BookCandidate
}

export interface PhysicalLoan {
  id: string
  borrower: string
  contact: string | null
  outAt: string
  dueAt: string | null
  returnedAt: string | null
}

export interface PhysicalCopy {
  id: string
  workId: string
  title: string
  isbn: string | null
  shelfId: string | null
  room: string | null
  shelf: string | null
  condition: string | null
  /** Year-month-day. */
  boughtOn: string | null
  price: number | null
  /** Three letters, such as USD. */
  currency: string | null
  signed: boolean
  firstEdition: boolean
  note: string | null
  loan: PhysicalLoan | null
}

export interface CodeLookup {
  /** "copy" is a scanned Biblionox shelf label; "other" is a code that is neither. */
  code: { kind: 'isbn' | 'copy' | 'other'; value: string }
  existing: { workId: string; title: string; format: string; physicalCopies: number }[]
  candidates: BookCandidate[]
  copy?: PhysicalCopy
}

export interface AddCopyInput {
  isbn?: string
  title?: string
  authors?: string[]
  candidate?: BookCandidate
  workId?: string
  shelfId?: string | null
  condition?: string
}

/** What to do with one code when books are scanned one after another. */
export type ScanStep =
  | { kind: 'add'; title: string; input: AddCopyInput }
  /** There is a printed copy already: another is only added when asked. */
  | { kind: 'owned'; title: string; input: AddCopyInput }
  /** A shelf label, so the book is in the catalogue by definition. */
  | { kind: 'label'; title: string }
  /** No details found: it has to be typed in. */
  | { kind: 'unknown'; code: string }
  | { kind: 'other'; code: string }

export function scanStep(lookup: CodeLookup): ScanStep {
  if (lookup.code.kind === 'copy') return lookup.copy ? { kind: 'label', title: lookup.copy.title } : { kind: 'other', code: lookup.code.value }
  if (lookup.code.kind !== 'isbn') return { kind: 'other', code: lookup.code.value }
  const isbn = lookup.code.value
  const owned = lookup.existing.find((e) => e.physicalCopies > 0)
  if (owned) return { kind: 'owned', title: owned.title, input: { isbn } }
  // Had only as an ebook or audiobook: the printed copy joins that book.
  if (lookup.existing[0]) return { kind: 'add', title: lookup.existing[0].title, input: { isbn } }
  const candidate = lookup.candidates[0]
  return candidate ? { kind: 'add', title: candidate.title, input: { isbn, candidate } } : { kind: 'unknown', code: isbn }
}

export interface ShelfRoom {
  id: string
  name: string
  shelves: { id: string; name: string }[]
}

/** A passage other people on this server marked. */
export interface OthersPassage {
  locator: string
  text: string
  people: string[]
}

export interface NextInSeries extends NextUp {
  seriesName: string
  position: string
  work: WorkSummary
}

export interface QueueItem {
  id: string
  workId: string
  holdingId: string | null
  work: WorkSummary
}

export interface PlaylistSummary {
  id: string
  name: string
  description: string | null
  books: number
  /** When listed for one book: whether this playlist holds it. */
  contains?: boolean
}

export interface PlaylistPage extends PlaylistSummary {
  works: WorkSummary[]
}

/** What to play next: a book and its audiobook copy. */
export interface NextUp {
  workId: string
  holdingId: string
}

export interface AudioChapters {
  duration: number
  /** False until the server has read the files' lengths. */
  lengthsKnown: boolean
  files: { id: string; name: string; start: number; duration: number }[]
  chapters: { title: string; start: number; end: number }[]
}

export interface AudioJob {
  id: string
  type: string
  status: 'queued' | 'running' | 'paused' | 'done' | 'failed' | 'cancelled'
  progress: number
  error: string | null
  result: unknown
  /** Suggested chapters, from a chapter detection job. */
  chapters: { title: string; start: number }[] | null
}

/** Files an audio tool replaced, kept beside the book. */
export interface KeptOriginals {
  id: string
  size: number
  files: string[]
}

export type AudioTool = 'probe' | 'merge' | 'split' | 'chapters/write' | 'chapters/detect'

/** Settings that follow a person between devices. `reader` is owned by the apps; the server only merges it. */
/** How a person likes a comic shown. Anything left out comes from the book, then the device. */
export interface ComicView {
  layout?: 'single' | 'double' | 'shifted' | 'webtoon'
  rtl?: boolean
  crop?: boolean
  /** One panel at a time, enlarged. */
  panels?: boolean
  /** How much of the reader's width a long strip takes, in percent. */
  width?: number
  fit?: 'screen' | 'width' | 'height' | 'original'
  /** Degrees each turned page is turned, by page number from 0. Kept for the book only. */
  rotate?: Record<string, number>
}

export interface ComicViewInfo {
  /** This person's choice for this book. */
  book: ComicView | null
  /** The book's series, and this person's choice for all of it. */
  series: { id: string; name: string; view: ComicView | null } | null
  /** What the book itself calls for: manga reads right to left. */
  defaults: { rtl: boolean }
}

export interface ComicNeighbour {
  workId: string
  holdingId: string
  title: string
  position: string | null
}

/** The issues either side of one, from a reading list when it was opened from one, else the series. */
export interface ComicNeighbours {
  list: { id: string; name: string } | null
  previous: ComicNeighbour | null
  next: ComicNeighbour | null
}

export interface Preferences {
  locale: string | null
  reader: Record<string, unknown>
  /**
   * The first-run walkthrough: the version of each part ("user", "admin") this person has seen or
   * skipped. Null when the server owner turned the walkthrough off; missing on older servers.
   */
  tour?: Record<string, number> | null
  /** How the web app's pages are arranged, by page. When saving, only the pages given are replaced. Missing on older servers. */
  layouts?: Record<string, unknown>
}

export interface ReadingFeatures {
  dictionaries: { id: string; name: string; words: number; language: string | null }[]
  onlineDictionary: boolean
  /** Null when no translation server is set up. */
  translate: { languages: { code: string; name: string }[] } | null
  /** Null when no speech server is set up; the browser's own voices still work. */
  speech: { voices: string[] } | null
  /** Whether the server owner set up an AI service for recaps and book guides. */
  guide?: boolean
}

/** Where a reader is in an ebook: the open section and how far into it, the open page of a PDF, or a fraction of the whole book. */
export interface GuidePlace {
  href?: string | null
  within?: number | null
  fraction?: number | null
  /** The page that is open in a PDF, counted from 1. */
  page?: number | null
}

/** Where a listener is in an audiobook. */
export interface AudioGuidePlace {
  /** Seconds from the start of the book, across all its tracks. */
  position: number
  /** Accept a place worked out from how far through the recording this is, when the audiobook has no read-along. */
  estimate?: boolean
}

export interface GuideEntryInfo {
  name: string
  kind: 'character' | 'place' | 'group' | 'term'
  aliases: string[]
  /** What the book has shown so far, oldest first; the first note and the latest ones. */
  notes: { chapter: string | null; note: string }[]
  /** Notes left out between the first and the latest. */
  earlierNotes: number
}

/** The story so far and the guide to a book, as far as the reader's place and no further. */
export interface BookGuideInfo {
  configured: boolean
  /** False when the book's text has not been read (or can't be). */
  available: boolean
  /**
   * For an audiobook that is not available: noText when no ebook of it has been read, estimate
   * when it has no read-along, so its place can only be estimated and the listener must ask for that.
   */
  reason?: 'noText' | 'estimate'
  /** For an audiobook: true when the place comes from a read-along, false when it is an estimate. */
  exact?: boolean
  state?: 'none' | 'early' | 'ready' | 'working' | 'behind' | 'failed'
  /** Parts before the reader's place that are not written yet. */
  waiting?: number
  covers?: { chapter: string | null; fraction: number } | null
  recap?: { story: string; recent: { chapter: string | null; summary: string }[] } | null
  entries?: GuideEntryInfo[]
  error?: string | null
}

export interface DictionaryEntry {
  dictionary: string
  word: string
  /** "html" comes from the dictionary file or Wiktionary and must be cleaned before showing. */
  kind: 'html' | 'text'
  definition: string
}

export interface ReaderFontInfo {
  id: string
  family: string
  format: string
  size: number
}

export type WordState = 'new' | 'learning' | 'known'

export interface VocabularyWord {
  id: string
  word: string
  language: string
  context: string | null
  definition: string | null
  note: string | null
  workId: string | null
  workTitle: string | null
  locator: string | null
  state: WordState
  lookups: number
  createdAt: string
  updatedAt: string
}

export interface Pronunciations {
  entries: { id: string; term: string; say: string; workId: string | null; seriesId: string | null; about: string | null }[]
  /** The series of the book asked about. */
  series: { id: string; name: string }[]
  /** The rules in force, the closest one for each word. */
  apply: { term: string; say: string }[]
}

export interface NarrationChapter {
  /** Its place in the book. */
  index: number
  title: string
  characters: number
  /** Ticked to begin with: front matter and reference lists are not. */
  selected: boolean
}

/** Roughly how long a synthetic voice takes to say this many characters, in seconds. */
export const narrationSeconds = (characters: number, speed = 1) => characters / (15 * (speed || 1))

/** Voices for what characters say, and one for everyone else who speaks. */
export interface NarrationCast {
  people: { name: string; voice: string }[]
  others: string | null
}

export interface NarrationInfo {
  id: string
  workId: string
  textFileId: string
  voice: string
  voices?: NarrationCast | null
  speed: number
  state: 'queued' | 'running' | 'paused' | 'ready' | 'failed' | 'cancelled'
  stage: string | null
  progress: number
  error: string | null
  holdingId: string | null
  jobId: string | null
  createdAt: string
}

export interface SearchHit {
  workId: string
  holdingId: string
  fileId: string
  title: string | null
  /** The section inside the book, such as an EPUB spine item. */
  href: string | null
  chapter: string | null
  seq: number
  snippet: { before: string; match: string; after: string }
}

export interface SearchResults {
  q: string
  /** Set when nothing matched as written and this spelling was searched instead. */
  corrected?: string
  terms: string[]
  totalWorks: number
  works: WorkSummary[]
  authors: PersonSummary[]
  series: PersonSummary[]
  highlights: { id: string; workId: string | null; holdingId: string | null; kind: string; text: string | null; note: string | null; locator: string | null; chapter: string | null; bookTitle: string | null }[]
  shelves: { id: string; name: string; kind: 'manual' | 'smart' }[]
  inside: SearchHit[]
  /** False when an admin has switched off searching inside books. */
  fullText: boolean
}

export interface SearchIndexStatus {
  enabled: boolean
  books: number
  empty: number
  failed: number
  passages: number
  running: boolean
  problems: { fileId: string; workId: string; error: string }[]
}

export type NotifyEvent =
  | 'request.new'
  | 'request.approved'
  | 'request.ready'
  | 'request.declined'
  | 'library.added'
  | 'comics.new-chapters'
  | 'serial.new-chapters'
  | 'loan.due'
  | 'store.added'
  | 'store.attention'
  | 'job.failed'
  | 'reading.reminder'
  | 'narration.ready'
  | 'social.recommendation'
  | 'social.together'
  | 'social.comment'
  | 'social.like'
  | 'social.follow'
  | 'account.sign-in'
  | 'server.message'
  | 'test'

/** A book as the social pages show it. */
export interface SocialBook {
  id: string
  title: string
  authors: string[]
  coverUrl: string
}

export interface SocialFeedItem {
  /** Names this line for likes and comments. */
  id: string
  likes: number
  liked: boolean
  /** Who else liked it, up to ten names. */
  likedBy: string[]
  comments: number
  kind: 'started' | 'finished' | 'rated' | 'reviewed' | 'achievements'
  at: string
  userId: string
  username: string
  mine: boolean
  work?: SocialBook
  rating?: number | null
  review?: string | null
  reviewSpoilers?: boolean
  /** For "achievements": the keys earned together. */
  achievements?: string[]
}

export interface SocialComment {
  id: string
  userId: string
  username: string
  mine: boolean
  text: string
  at: string
  /** When its writer last changed it. */
  editedAt: string | null
  /** The comment this one answers, and who wrote it. */
  replyTo: { id: string; username: string; mine: boolean } | null
  canRemove: boolean
}

export interface SocialPerson {
  id: string
  username: string
  following: boolean
  followsYou: boolean
  /** Whether they share their reading with people on this server. */
  shares: boolean
}

export interface SocialRecommendation {
  id: string
  /** Who sent it, or for one you sent, who it went to. */
  username: string
  note: string | null
  at: string
  work: SocialBook
}

export interface TogetherMember {
  userId: string
  username: string
  me: boolean
  joined: boolean
  /** 0 to 1; null until the person joins. */
  fraction: number | null
  finished: boolean
}

export interface TogetherGroup {
  id: string
  name: string | null
  work: SocialBook
  createdAt: string
  /** Whether you started it. */
  mine: boolean
  joined: boolean
  members: TogetherMember[]
  /** The next meeting; null when none is planned. */
  plan: GroupPlan | null
}

export interface GroupPlan {
  meetAt: string | null
  meetPlace: string | null
  /** How far to have read by then, 0 to 1. */
  readTo: number | null
}

/** A book put up for a group's next read. */
export interface GroupPick {
  id: string
  work: SocialBook
  by: string | null
  mine: boolean
  votes: number
  voted: boolean
  voters: string[]
}

export interface TasteMatch {
  username: string
  /** Books you both rated. */
  shared: number
  /** 0 to 100; null with no book in common. */
  match: number | null
  agree: { work: SocialBook; mine: number; theirs: number }[]
  differ: { work: SocialBook; mine: number; theirs: number }[]
  theirFavourites: SocialBook[]
}

export interface TogetherNote {
  id: string
  username: string | null
  mine: boolean
  fraction: number
  at: string
  /** Written further on than you have read: the words are held back. */
  locked: boolean
  text: string | null
}

export interface TogetherDetail extends TogetherGroup {
  place: { fraction: number; finished: boolean }
  notes: TogetherNote[]
  /** The vote on the next book, most votes first. */
  picks: GroupPick[]
}

export interface AchievementProgress {
  key: string
  metric: string
  target: number
  progress: number
  earnedAt: string | null
}

export interface AppNotification {
  id: string
  event: NotifyEvent
  title: string
  body: string | null
  level: 'info' | 'warning' | 'error'
  /** A web app path such as "#/work/<id>". */
  link: string | null
  read: boolean
  at: string
}

export type ChannelKind = 'webhook' | 'ntfy' | 'apprise' | 'discord' | 'gotify' | 'email'

export interface NotifyChannel {
  id: string
  kind: ChannelKind
  name: string
  /** Secret fields come back masked; sending the mask back keeps them. */
  config: Record<string, string>
  /** null: every event. */
  events: NotifyEvent[] | null
  enabled: boolean
  lastSentAt: string | null
  lastError: string | null
}

export interface NotifySettings {
  events: { event: NotifyEvent; audience: 'admins' | 'requester' | 'everyone'; inApp: boolean; push: boolean }[]
  channelKinds: { kind: ChannelKind; fields: { name: string; required?: boolean; secret?: boolean; kind?: 'url' | 'email' | 'text'; default?: string }[] }[]
  push: 'on' | 'private' | 'off'
  phones: { id: string; name: string | null; platform: string; lastSeenAt: string }[]
  admin?: { userChannels: boolean }
}

export class ApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
    /** Why, in a word an app can act on, for the few errors that need it: "expired" when a sign-in has to start over. */
    readonly code?: string
  ) {
    super(message)
  }
}

/** Typed client shared by the web and mobile apps. */
/** A podcast show. Shows are shared on the server; subscriptions are each person's own. */
/** Which new episodes of a show to take. */
export interface EpisodeRules {
  include?: string[]
  exclude?: string[]
  minMinutes?: number
  maxMinutes?: number
}

/** A follower's own arrangement of a show. */
export interface PodcastMine {
  folder: string | null
  priority: boolean
  oldestFirst: boolean
}

export interface PodcastPerson {
  name: string
  /** As the feed gives it, in lower case: host, guest, editor and so on. */
  role: string
  url: string | null
}

export interface PodcastFunding {
  url: string
  text: string | null
}

export interface PodcastShow {
  id: string
  title: string
  author: string | null
  description: string | null
  imageUrl: string | null
  siteUrl: string | null
  feedUrl: string
  language: string | null
  explicit: boolean
  categories: string[]
  people?: PodcastPerson[]
  /** Pages where people can support the show. */
  funding?: PodcastFunding[]
  libraryId: string | null
  autoDownload: boolean
  /** Keep at most this many downloads; 0 keeps them all. */
  keepEpisodes: number
  /** Remove downloads published more than this many days ago; 0 keeps them all. */
  keepDays: number
  /** Remove a download once every subscriber has finished it. */
  removePlayed: boolean
  checkEveryMinutes: number
  rules?: EpisodeRules
  /** Seen only by the person who added it. */
  private?: boolean
  mine?: PodcastMine
  seasons?: number[]
  lastCheckedAt: string | null
  lastEpisodeAt: string | null
  lastError: string | null
  subscribed?: boolean
  episodes?: number
  unplayed?: number
  downloaded?: number
  subscribers?: number
}

export type EpisodeStatus = 'new' | 'queued' | 'downloading' | 'downloaded' | 'failed' | 'removed' | 'ignored'

export interface PodcastEpisode {
  id: string
  podcastId: string
  podcastTitle?: string
  podcastImageUrl?: string | null
  title: string
  description: string | null
  publishedAt: string | null
  durationSec: number | null
  season: number | null
  episode: number | null
  episodeType: string | null
  imageUrl: string | null
  link: string | null
  chaptersUrl: string | null
  transcriptUrl: string | null
  explicit: boolean
  people?: PodcastPerson[]
  /** The file is a video; audioUrl plays it. */
  video?: boolean
  status: EpisodeStatus
  error: string | null
  downloaded: boolean
  size: number | null
  /** Plays the download, or is sent on to the feed's own file. */
  audioUrl: string
  progress: { positionSec: number; durationSec: number | null; finished: boolean; updatedAt: string } | null
}

/** A chapter of a podcast episode, from the show or from inside a downloaded file. */
export interface EpisodeChapter {
  title: string
  start: number
  end: number | null
  url?: string
}

/** A piece of an episode's transcript. `start` is null when the transcript has no times. */
export interface TranscriptCue {
  start: number | null
  end: number | null
  speaker?: string
  text: string
}

export interface PodcastSearchResult {
  title: string
  author: string | null
  feedUrl: string
  imageUrl: string | null
  description: string | null
  categories: string[]
  episodeCount: number | null
  explicit: boolean
  /** Set when the show is already on this server. */
  podcastId: string | null
  subscribed: boolean
}

export interface PodcastDirectorySettings {
  directory: 'apple' | 'podcastindex' | 'off'
  podcastIndexKey: string | null
  podcastIndexSecret: string | null
}

const query = (params: object) => {
  // A list is sent as the same name several times.
  const pairs = Object.entries(params as Record<string, unknown>).flatMap(([k, v]) => (Array.isArray(v) ? v : [v]).map((x) => [k, x] as const))
  const qs = new URLSearchParams(pairs.filter(([, v]) => v !== undefined && v !== '').map(([k, v]) => [k, String(v)]))
  return qs.size ? `?${qs}` : ''
}

/**
 * Whether something that failed to send is worth sending again later. No answer at all (offline),
 * a busy or broken server and an ended session are; a request the server looked at and refused
 * (the book is gone, the value is wrong) will be refused every time, so it is dropped.
 */
export function worthRetrying(err: unknown): boolean {
  if (!(err instanceof ApiError)) return true
  return err.status === 401 || err.status === 408 || err.status === 429 || err.status >= 500
}

/** A cover a book could have. An address starting with "/" is this server's, for one of the book's own pictures. */
export interface CoverChoice {
  id: string
  /** The file it is in, or the name of the source that gave it. */
  from: string
  url: string
}

export class BiblionoxClient {
  constructor(
    private baseUrl: string,
    private token?: string,
    private readonly fetchImpl: typeof fetch = (...args) => fetch(...args)
  ) {}

  setToken(token: string | undefined) {
    this.token = token
  }

  /** Uses another address of the same server from now on. */
  moveTo(baseUrl: string) {
    this.baseUrl = baseUrl
  }

  /** While the app finds out which address to use, requests wait for this. */
  settling?: Promise<unknown>

  /** The language the app is showing, such as "es". Error messages come back in it when the server has them. */
  language?: () => string

  /** Headers a gateway in front of the server asks for, by address: they are for that server alone. */
  extraHeaders?: (address: string) => Record<string, string>

  /** What to send along when something other than this client loads an address, such as a picture. */
  headersFor(address: string): Record<string, string> {
    return this.extraHeaders?.(address) ?? {}
  }

  private headers(extra: Record<string, string> = {}): Record<string, string> {
    const language = this.language?.()
    return { ...this.headersFor(this.baseUrl), ...(this.token ? { Authorization: `Bearer ${this.token}` } : {}), ...(language ? { 'Accept-Language': language } : {}), ...extra }
  }

  /**
   * Called when the server says the session this client holds is no longer valid (it expired, or
   * was ended from another device). Not called for a wrong password or code.
   */
  onSignedOut?: () => void

  private async request<T>(method: string, path: string, body?: unknown, init: RequestInit = {}): Promise<T> {
    if (this.settling) await this.settling
    const headers = this.headers()
    // The token this request carries. A request sent before the stored token was read (or with an
    // older sign-in) must not end the session the client holds by the time the answer comes back.
    const sent = this.token
    // A picture or other file goes as it is; anything else as JSON.
    const raw = typeof Blob !== 'undefined' && body instanceof Blob
    if (body !== undefined) headers['Content-Type'] = raw ? (body as Blob).type || 'application/octet-stream' : 'application/json'
    const res = await this.fetchImpl(new URL(path, this.baseUrl), { ...init, method, headers, body: body === undefined ? undefined : raw ? (body as Blob) : JSON.stringify(body) })
    if (!res.ok) {
      if (res.status === 401 && sent && sent === this.token && /bearer/i.test(res.headers.get('www-authenticate') ?? '')) this.onSignedOut?.()
      let message = `${method} ${path} failed with ${res.status}`
      let code: string | undefined
      try {
        const data = (await res.json()) as { error?: string; code?: unknown }
        if (data.error) message = data.error
        if (typeof data.code === 'string') code = data.code
      } catch {
        /* not JSON */
      }
      throw new ApiError(res.status, message, code)
    }
    if (res.status === 204) return undefined as T
    return (await res.json()) as T
  }

  /** Sets a book's cover from a JPEG, PNG or WebP picture, or a web address. Admins only. */
  setCover(workId: string, picture: Blob | { url: string } | { choice: string }): Promise<{ coverUrl: string }> {
    return this.request('PUT', `/api/v2/works/${encodeURIComponent(workId)}/cover`, picture)
  }

  /** Covers to pick from: the ones in the book's files and matched details, and with `search` those every metadata source finds. Admins only. */
  async covers(workId: string, search = false): Promise<CoverChoice[]> {
    return (await this.request<{ covers: CoverChoice[] }>('GET', `/api/v2/works/${encodeURIComponent(workId)}/covers${search ? '?search=1' : ''}`)).covers
  }

  /** Goes back to the cover found in the book's files or its matched details. */
  async resetCover(workId: string): Promise<void> {
    await this.request('DELETE', `/api/v2/works/${encodeURIComponent(workId)}/cover`)
  }

  health(): Promise<Health> {
    return this.request('GET', '/healthz')
  }

  about(): Promise<About> {
    return this.request('GET', '/api/v2/about')
  }

  /** Signs in with a password. With two-step sign-in on, answers with a ticket for loginTwoFactor instead of a token. */
  login(username: string, password: string, client?: string): Promise<LoginResult> {
    return this.request('POST', '/api/v2/login', { username, password, client })
  }

  /** The second sign-in step: a code from the authenticator app, or a recovery code. */
  loginTwoFactor(ticket: string, code: string): Promise<{ token: string; user: SessionUser }> {
    return this.request('POST', '/api/v2/login/two-factor', { ticket, code })
  }

  /** Asks for a mailed link to choose a new password. The answer never says whether there is such an account. */
  forgotPassword(account: string): Promise<{ ok: true }> {
    return this.request('POST', '/api/v2/auth/forgot', { account })
  }

  /** Whose password a reset link is for. 410 when it was used or is too old. */
  checkResetLink(code: string): Promise<{ username: string; expiresAt: string }> {
    return this.request('POST', '/api/v2/auth/reset/check', { code })
  }

  resetPassword(code: string, password: string): Promise<{ username: string }> {
    return this.request('POST', '/api/v2/auth/reset', { code, password })
  }

  /** What an invitation is for. 410 when it was used, withdrawn or is too old. */
  checkInvite(code: string): Promise<{ role: string; expiresAt: string }> {
    return this.request('POST', '/api/v2/auth/invite/check', { code })
  }

  /** Makes the invited account and signs it in. */
  acceptInvite(code: string, username: string, password: string): Promise<{ token: string; user: SessionUser }> {
    return this.request('POST', '/api/v2/auth/invite', { code, username, password })
  }

  signInMethods(): Promise<SignInMethods> {
    return this.request('GET', '/api/v2/auth/methods')
  }

  /**
   * The sign-on provider's address to go to. returnTo is for the phone app's own address; the answer
   * then carries a proof, which finishSignOn needs back.
   */
  startSignOn(options: { link?: boolean; returnTo?: string } = {}): Promise<{ url: string; proof?: string }> {
    return this.request('POST', '/api/v2/auth/oidc/start', options)
  }

  /** Swaps the one-time code the sign-on hands back for a session. */
  finishSignOn(code: string, client?: string, proof?: string): Promise<{ token: string; user: SessionUser }> {
    return this.request('POST', '/api/v2/auth/oidc/finish', { code, client, proof })
  }

  /** What the browser needs to ask for a passkey, in the form WebAuthn libraries take. */
  startPasskey(): Promise<Record<string, unknown>> {
    return this.request('POST', '/api/v2/auth/passkey/start')
  }

  /** Swaps what the device signed for a session. */
  finishPasskey(response: unknown, client?: string): Promise<{ token: string; user: SessionUser }> {
    return this.request('POST', '/api/v2/auth/passkey/finish', { response, client })
  }

  /** Behind a sign-in portal: turns what it knows into a session. */
  proxySignIn(): Promise<{ token: string; user: SessionUser }> {
    return this.request('POST', '/api/v2/auth/proxy')
  }

  /** What an app needs to tell this server from another one at a second address. */
  addressKey(): Promise<{ user: string; key: string }> {
    return this.request('GET', '/api/v2/auth/address/key')
  }

  /** Ends this session on the server. */
  logout(): Promise<void> {
    return this.request('POST', '/api/v2/logout')
  }

  /** True on a new server that has no accounts yet. */
  async setupNeeded(): Promise<boolean> {
    return (await this.request<{ needed: boolean }>('GET', '/api/v2/setup')).needed
  }

  /** Creates the first admin account on a new server. */
  setup(username: string, password: string): Promise<{ id: string; token: string }> {
    return this.request('POST', '/api/v2/setup', { username, password })
  }

  series(params: { q?: string; limit?: number; offset?: number; letters?: 1 } = {}): Promise<{ total: number; series: PersonSummary[]; letters?: LetterStart[] }> {
    return this.request('GET', `/api/v2/series${query(params)}`)
  }

  seriesDetail(id: string): Promise<PersonDetail> {
    return this.request('GET', `/api/v2/series/${encodeURIComponent(id)}`)
  }

  authors(params: { q?: string; limit?: number; offset?: number; letters?: 1 } = {}): Promise<{ total: number; authors: PersonSummary[]; letters?: LetterStart[] }> {
    return this.request('GET', `/api/v2/authors${query(params)}`)
  }

  authorDetail(id: string): Promise<PersonDetail> {
    return this.request('GET', `/api/v2/authors/${encodeURIComponent(id)}`)
  }

  /** Admins: children's accounts, with what they read and their limits. */
  family(): Promise<{ children: ChildReading[]; pictures: string[] }> {
    return this.request('GET', '/api/v2/family')
  }

  saveFamilyLimits(userId: string, limits: Partial<ReadingLimits>): Promise<ReadingLimits> {
    return this.request('PUT', `/api/v2/family/${encodeURIComponent(userId)}/limits`, limits)
  }

  giveSticker(userId: string, sticker: { picture: string; note?: string }): Promise<StickerGiven> {
    return this.request('POST', `/api/v2/family/${encodeURIComponent(userId)}/stickers`, sticker)
  }

  takeSticker(userId: string, id: string): Promise<void> {
    return this.request('DELETE', `/api/v2/family/${encodeURIComponent(userId)}/stickers/${encodeURIComponent(id)}`)
  }

  /** How much longer you may read today, for a child's account. */
  myLimits(): Promise<ReadingLimitNow> {
    return this.request('GET', '/api/v2/me/limits')
  }

  stickers(): Promise<{ stickers: StickerGiven[] }> {
    return this.request('GET', '/api/v2/stickers')
  }

  stickersSeen(): Promise<void> {
    return this.request('POST', '/api/v2/stickers/seen')
  }

  authorPictureUrl(id: string): string {
    return this.fileUrl({ url: `/api/v2/authors/${encodeURIComponent(id)}/picture` })
  }

  /** Admins: finds out who an author is. Null when no one of that name wrote a book here. */
  lookUpAuthor(id: string): Promise<{ profile: AuthorProfile | null }> {
    return this.request('POST', `/api/v2/authors/${encodeURIComponent(id)}/profile`)
  }

  forgetAuthor(id: string): Promise<void> {
    return this.request('DELETE', `/api/v2/authors/${encodeURIComponent(id)}/profile`)
  }

  /** Admins: looks up every author not looked up yet, in the background. */
  lookUpAuthors(): Promise<{ jobId: string }> {
    return this.request('POST', '/api/v2/authors/look-up')
  }

  me(): Promise<SessionUser> {
    return this.request('GET', '/api/v2/me')
  }

  libraries(): Promise<{ libraries: LibrarySummary[] }> {
    return this.request('GET', '/api/v2/libraries')
  }

  works(params: WorkRules & { limit?: number; offset?: number } = {}): Promise<{ total: number; works: WorkSummary[]; corrected?: string }> {
    return this.request('GET', `/api/v2/works${query(params)}`)
  }

  /** Every book the filters match, in the order shown (at most 5000 of them). */
  workIds(params: WorkRules = {}): Promise<{ total: number; ids: string[] }> {
    return this.request('GET', `/api/v2/work-ids${query(params)}`)
  }

  /** Sets a reading status or a shelf on up to 500 books, saying how each one went. */
  selectionMine(input: { workIds: string[]; action: 'status'; status: UserStatus | null } | { workIds: string[]; action: 'shelf-add' | 'shelf-remove'; shelfId: string }): Promise<{ results: SelectionResult[] }> {
    return this.request('POST', '/api/v2/selection/mine', input)
  }

  /** Changes up to 500 books for everyone (admins): tags, genres, series, or taking them out of the library. */
  selectionBooks(
    input:
      | { workIds: string[]; action: 'tags-add' | 'tags-remove' | 'genres-add' | 'genres-remove'; names: string[] }
      | { workIds: string[]; action: 'series'; name: string; start: number }
      | { workIds: string[]; action: 'remove' }
  ): Promise<{ results: SelectionResult[] }> {
    return this.request('POST', '/api/v2/selection/books', input)
  }

  /** Looks the details of many books up again, in the background (admins). */
  matchWorks(workIds: string[]): Promise<{ jobIds: string[]; workIds: string[] }> {
    return this.request('POST', '/api/v2/metadata/match', { workIds })
  }

  /** What the library can be filtered by: the genres, tags, publishers and languages of the books you can see. */
  libraryFacets(): Promise<LibraryFacets> {
    return this.request('GET', '/api/v2/library/facets')
  }

  /** One level of the Dewey or Library of Congress classes, below the class given, with the books in each. */
  libraryClasses(scheme: 'ddc' | 'lcc', at = ''): Promise<{ classes: { code: string; books: number }[]; books: number }> {
    return this.request('GET', `/api/v2/library/classes${query({ scheme, at })}`)
  }

  /** One unread or unfinished book among those the filters match, by chance, passing over `skip`. */
  pickWork(rules: WorkRules = {}, skip: string[] = []): Promise<{ work: WorkSummary | null; reason?: PickReason }> {
    return this.request('GET', `/api/v2/library/pick${query({ ...rules, skip: skip.join(',') })}`)
  }

  /** Where each letter starts in the filtered list, when it is in order of title or author. */
  libraryLetters(rules: WorkRules = {}): Promise<{ letters: LetterStart[] }> {
    return this.request('GET', `/api/v2/library/letters${query(rules)}`)
  }

  /** Your shelves; with a book's id, each manual shelf also says whether it holds that book. */
  shelves(workId?: string): Promise<{ shelves: ShelfSummary[] }> {
    return this.request('GET', `/api/v2/shelves${query({ workId })}`)
  }

  shelf(id: string, params: { limit?: number; offset?: number } = {}): Promise<ShelfPage> {
    return this.request('GET', `/api/v2/shelves/${encodeURIComponent(id)}${query(params)}`)
  }

  createShelf(input: ({ name: string; kind: 'manual'; workIds?: string[] } | { name: string; kind: 'smart'; rules: WorkRules }) & { parentId?: string | null }): Promise<ShelfSummary> {
    return this.request('POST', '/api/v2/shelves', input)
  }

  updateShelf(id: string, input: { name?: string; rules?: WorkRules; parentId?: string | null }): Promise<ShelfSummary> {
    return this.request('PATCH', `/api/v2/shelves/${encodeURIComponent(id)}`, input)
  }

  deleteShelf(id: string): Promise<void> {
    return this.request('DELETE', `/api/v2/shelves/${encodeURIComponent(id)}`)
  }

  addToShelf(shelfId: string, workId: string): Promise<unknown> {
    return this.request('PUT', `/api/v2/shelves/${encodeURIComponent(shelfId)}/works/${encodeURIComponent(workId)}`)
  }

  removeFromShelf(shelfId: string, workId: string): Promise<void> {
    return this.request('DELETE', `/api/v2/shelves/${encodeURIComponent(shelfId)}/works/${encodeURIComponent(workId)}`)
  }

  work(id: string): Promise<WorkDetail> {
    return this.request('GET', `/api/v2/works/${encodeURIComponent(id)}`)
  }

  /** Books like this one, best first. */
  similarWorks(id: string): Promise<{ works: SimilarWork[] }> {
    return this.request('GET', `/api/v2/works/${encodeURIComponent(id)}/similar`)
  }

  continueList(): Promise<{ works: WorkSummary[] }> {
    return this.request('GET', '/api/v2/continue')
  }

  /** The person's home page: their rows of books, in their order. */
  home(): Promise<HomeData> {
    return this.request('GET', '/api/v2/home')
  }

  saveHomeLayout(layout: HomeLayout): Promise<HomeLayout> {
    return this.request('PUT', '/api/v2/me/home', layout)
  }

  /** A row of deals or free books from outside the library. */
  discover(shelf: DiscoveryShelfId, limit = 24): Promise<DiscoveryShelfData> {
    return this.request('GET', `/api/v2/discover/${shelf}?limit=${limit}`)
  }

  /** Admins: download a free book into the library. Answers with the job doing it. */
  addFreeBook(key: string, libraryId?: string): Promise<{ jobId: string }> {
    return this.request('POST', '/api/v2/discover/add', { key, libraryId })
  }

  discoverySettings(): Promise<DiscoverySettings> {
    return this.request('GET', '/api/v2/discover/settings')
  }

  saveDiscoverySettings(patch: Partial<Omit<DiscoverySettings, 'sources'>>): Promise<DiscoverySettings> {
    return this.request('PUT', '/api/v2/discover/settings', patch)
  }

  /** Admins: how adding a free book is going; workId is set once it's in the library. */
  freeBookStatus(jobId: string): Promise<{ status: string; error: string | null; workId: string | null }> {
    return this.request('GET', `/api/v2/discover/add/${encodeURIComponent(jobId)}`)
  }

  discoverySources(): Promise<{ sources: DiscoverySource[] }> {
    return this.request('GET', '/api/v2/discover/sources')
  }

  saveDiscoverySource(id: string, patch: { enabled?: boolean; settings?: Record<string, unknown> }): Promise<DiscoverySource> {
    return this.request('PUT', `/api/v2/discover/sources/${encodeURIComponent(id)}`, patch)
  }

  refreshDiscovery(): Promise<{ jobId: string }> {
    return this.request('POST', '/api/v2/discover/refresh')
  }

  saveProgress(update: ProgressUpdate): Promise<{ at: string; fraction: number } | { saved: false }> {
    // Kept alive so a place saved while leaving the page still arrives.
    return this.request('POST', '/api/v2/progress', update, { keepalive: true })
  }

  /** Your status, rating, review, favourite and read-throughs for a book, with other people's reviews. */
  /** How long is left in each copy of a book, by holding id. Copies with too little to go on are absent. */
  timeLeft(workId: string): Promise<{ holdings: Record<string, TimeEstimate> }> {
    return this.request('GET', `/api/v2/journal/works/${encodeURIComponent(workId)}/time-left`)
  }

  /** Books part way through, with what is left of each. */
  timeToRead(): Promise<{ books: TimeToReadBook[] }> {
    return this.request('GET', '/api/v2/journal/time-to-read')
  }

  goalCard(tz?: string): Promise<GoalCard> {
    return this.request('GET', `/api/v2/journal/cards/goal${query({ tz })}`)
  }

  weekCard(tz?: string): Promise<WeekCard> {
    return this.request('GET', `/api/v2/journal/cards/week${query({ tz })}`)
  }

  seriesGapsCard(): Promise<SeriesGapsCard> {
    return this.request('GET', '/api/v2/journal/cards/series-gaps')
  }

  journal(workId: string): Promise<WorkJournal> {
    return this.request('GET', `/api/v2/journal/works/${encodeURIComponent(workId)}`)
  }

  updateJournal(workId: string, patch: JournalPatch): Promise<MyTake & Pick<WorkJournal, 'review' | 'reviewSpoilers' | 'private'>> {
    return this.request('PATCH', `/api/v2/journal/works/${encodeURIComponent(workId)}`, patch)
  }

  addRead(workId: string, read: Partial<Omit<ReadThrough, 'id' | 'source'>>): Promise<ReadThrough> {
    return this.request('POST', `/api/v2/journal/works/${encodeURIComponent(workId)}/reads`, read)
  }

  updateRead(id: string, read: Partial<Omit<ReadThrough, 'id' | 'source'>>): Promise<ReadThrough> {
    return this.request('PATCH', `/api/v2/journal/reads/${encodeURIComponent(id)}`, read)
  }

  deleteRead(id: string): Promise<void> {
    return this.request('DELETE', `/api/v2/journal/reads/${encodeURIComponent(id)}`)
  }

  /** Your sittings, newest first; with a book's id, only that book's. */
  readingSessions(params: { workId?: string; limit?: number } = {}): Promise<{ sessions: ReadingSessionInfo[] }> {
    return this.request('GET', `/api/v2/journal/sessions${query(params)}`)
  }

  /** The sitting just ended with this copy, or null when there was none lately. */
  lastSitting(holdingId: string): Promise<{ sitting: Sitting | null }> {
    return this.request('GET', `/api/v2/journal/sitting${query({ holdingId })}`)
  }

  setSittingMood(id: string, mood: SittingMood | null): Promise<void> {
    return this.request('PUT', `/api/v2/journal/sessions/${encodeURIComponent(id)}/mood`, { mood })
  }

  deleteReadingSession(id: string): Promise<void> {
    return this.request('DELETE', `/api/v2/journal/sessions/${encodeURIComponent(id)}`)
  }

  /** Time per day over the last `days` days, in your time zone, with streaks and top books. */
  /** Whether sharing is on for this server, and whether you share your own reading. */
  social(): Promise<{ enabled: boolean; share: boolean; shareHighlights?: boolean }> {
    return this.request('GET', '/api/v2/social')
  }

  setSharing(share: boolean): Promise<{ enabled: boolean; share: boolean }> {
    return this.request('PATCH', '/api/v2/social', { share })
  }

  /** Lets others here see the passages you mark (never your notes). Only counts while you share your reading. */
  shareHighlights(on: boolean): Promise<{ enabled: boolean; share: boolean; shareHighlights: boolean }> {
    return this.request('PATCH', '/api/v2/social', { shareHighlights: on })
  }

  /** What others marked in this copy of a book, the most marked first. */
  othersPassages(holdingId: string): Promise<{ passages: OthersPassage[] }> {
    return this.request('GET', `/api/v2/social/holdings/${encodeURIComponent(holdingId)}/passages`)
  }

  /** Admins: turns sharing between people on or off for the whole server. */
  setSocialEnabled(enabled: boolean): Promise<{ enabled: boolean }> {
    return this.request('PUT', '/api/v2/admin/social', { enabled })
  }

  socialPeople(): Promise<{ people: { id: string; username: string }[] }> {
    return this.request('GET', '/api/v2/social/people')
  }

  likeActivity(itemId: string): Promise<Pick<SocialFeedItem, 'likes' | 'liked' | 'likedBy' | 'comments'>> {
    return this.request('PUT', `/api/v2/social/feed/${encodeURIComponent(itemId)}/like`)
  }

  unlikeActivity(itemId: string): Promise<void> {
    return this.request('DELETE', `/api/v2/social/feed/${encodeURIComponent(itemId)}/like`)
  }

  activityComments(itemId: string): Promise<{ comments: SocialComment[] }> {
    return this.request('GET', `/api/v2/social/feed/${encodeURIComponent(itemId)}/comments`)
  }

  /** Adds a comment; `replyTo` is the id of the comment it answers. */
  addActivityComment(itemId: string, text: string, replyTo?: string): Promise<SocialComment> {
    return this.request('POST', `/api/v2/social/feed/${encodeURIComponent(itemId)}/comments`, { text, ...(replyTo ? { replyTo } : {}) })
  }

  editActivityComment(id: string, text: string): Promise<SocialComment> {
    return this.request('PATCH', `/api/v2/social/comments/${encodeURIComponent(id)}`, { text })
  }

  removeActivityComment(id: string): Promise<void> {
    return this.request('DELETE', `/api/v2/social/comments/${encodeURIComponent(id)}`)
  }

  socialFollowing(): Promise<{ people: SocialPerson[] }> {
    return this.request('GET', '/api/v2/social/following')
  }

  follow(userId: string): Promise<void> {
    return this.request('PUT', `/api/v2/social/following/${encodeURIComponent(userId)}`)
  }

  unfollow(userId: string): Promise<void> {
    return this.request('DELETE', `/api/v2/social/following/${encodeURIComponent(userId)}`)
  }

  socialFeed(params: { before?: string; limit?: number; only?: 'following' } = {}): Promise<{ items: SocialFeedItem[]; next: string | null }> {
    return this.request('GET', `/api/v2/social/feed${query(params)}`)
  }

  recommendations(): Promise<{ received: SocialRecommendation[]; sent: SocialRecommendation[] }> {
    return this.request('GET', '/api/v2/social/recommendations')
  }

  recommend(workId: string, toUserIds: string[], note?: string): Promise<{ sent: number }> {
    return this.request('POST', '/api/v2/social/recommendations', { workId, toUserIds, note })
  }

  /** Puts away one sent to you, or takes back one you sent. */
  removeRecommendation(id: string): Promise<void> {
    return this.request('DELETE', `/api/v2/social/recommendations/${encodeURIComponent(id)}`)
  }

  readingTogether(): Promise<{ groups: (TogetherGroup & { notes: number })[] }> {
    return this.request('GET', '/api/v2/social/together')
  }

  startReadingTogether(input: { workId: string; name?: string; userIds: string[] }): Promise<TogetherDetail> {
    return this.request('POST', '/api/v2/social/together', input)
  }

  readingGroup(id: string): Promise<TogetherDetail> {
    return this.request('GET', `/api/v2/social/together/${encodeURIComponent(id)}`)
  }

  joinReadingGroup(id: string): Promise<TogetherDetail> {
    return this.request('POST', `/api/v2/social/together/${encodeURIComponent(id)}/join`)
  }

  leaveReadingGroup(id: string): Promise<void> {
    return this.request('POST', `/api/v2/social/together/${encodeURIComponent(id)}/leave`)
  }

  inviteToReadingGroup(id: string, userIds: string[]): Promise<TogetherDetail> {
    return this.request('POST', `/api/v2/social/together/${encodeURIComponent(id)}/invite`, { userIds })
  }

  endReadingGroup(id: string): Promise<void> {
    return this.request('DELETE', `/api/v2/social/together/${encodeURIComponent(id)}`)
  }

  /** Sets the next meeting; null clears a part of it. */
  planGroup(id: string, plan: Partial<GroupPlan>): Promise<TogetherDetail> {
    return this.request('PATCH', `/api/v2/social/together/${encodeURIComponent(id)}/plan`, plan)
  }

  addGroupPick(id: string, workId: string): Promise<TogetherDetail> {
    return this.request('POST', `/api/v2/social/together/${encodeURIComponent(id)}/picks`, { workId })
  }

  voteForPick(pickId: string, vote: boolean): Promise<TogetherDetail> {
    return this.request('PUT', `/api/v2/social/together/picks/${encodeURIComponent(pickId)}/vote`, { vote })
  }

  removeGroupPick(pickId: string): Promise<TogetherDetail> {
    return this.request('DELETE', `/api/v2/social/together/picks/${encodeURIComponent(pickId)}`)
  }

  /** Starts reading that book with everyone in the group; answers with the new shared read. */
  startGroupPick(pickId: string): Promise<TogetherDetail> {
    return this.request('POST', `/api/v2/social/together/picks/${encodeURIComponent(pickId)}/start`)
  }

  /** How alike your ratings and theirs are. Both of you have to share your reading. */
  compareTaste(userId: string): Promise<TasteMatch> {
    return this.request('GET', `/api/v2/social/people/${encodeURIComponent(userId)}/taste`)
  }

  addGroupNote(id: string, text: string, fraction?: number): Promise<{ id: string }> {
    return this.request('POST', `/api/v2/social/together/${encodeURIComponent(id)}/notes`, { text, fraction })
  }

  removeGroupNote(noteId: string): Promise<void> {
    return this.request('DELETE', `/api/v2/social/together/notes/${encodeURIComponent(noteId)}`)
  }

  /** Your achievements with how far along each is; `fresh` lists the ones earned by this very look. */
  achievements(tz?: string): Promise<{ achievements: AchievementProgress[]; fresh: string[] }> {
    return this.request('GET', `/api/v2/achievements${query({ tz })}`)
  }

  /** How fast you read ebooks; the figures are null until there is enough to go on. */
  readingSpeed(): Promise<ReadingSpeedInfo> {
    return this.request('GET', '/api/v2/journal/speed')
  }

  readingStats(params: { days?: number; tz?: string } = {}): Promise<ReadingStats> {
    return this.request('GET', `/api/v2/journal/stats${query(params)}`)
  }

  readingInsights(range: { from: string; to: string; tz?: string }): Promise<ReadingInsights> {
    return this.request('GET', `/api/v2/journal/insights${query(range)}`)
  }

  yearInReview(year: number, tz?: string): Promise<YearInReview> {
    return this.request('GET', `/api/v2/journal/year/${year}${query({ tz })}`)
  }

  goals(tz?: string): Promise<{ goals: ReadingGoal[] }> {
    return this.request('GET', `/api/v2/journal/goals${query({ tz })}`)
  }

  /** Sets a goal: books in a year, or minutes a day. Setting it again changes the target. */
  setGoal(goal: { metric: 'books'; year?: number; target: number } | { metric: 'minutes'; target: number }): Promise<Omit<ReadingGoal, 'progress'>> {
    return this.request('PUT', '/api/v2/journal/goals', goal)
  }

  deleteGoal(id: string): Promise<void> {
    return this.request('DELETE', `/api/v2/journal/goals/${encodeURIComponent(id)}`)
  }

  /** Every topic on your highlights, with how many carry it. */
  topics(): Promise<{ topics: { name: string; count: number }[] }> {
    return this.request('GET', '/api/v2/annotations/topics')
  }

  /** Replaces the topics on one highlight. */
  setTopics(annotationId: string, topics: string[]): Promise<{ topics: string[] }> {
    return this.request('PUT', `/api/v2/annotations/${encodeURIComponent(annotationId)}/topics`, { topics })
  }

  /** One of your highlights, the same all day; null when there is none to show. */
  dailyHighlight(tz?: string): Promise<{ highlight: DailyHighlight | null }> {
    return this.request('GET', `/api/v2/annotations/daily${query({ tz })}`)
  }

  /** Never shows this highlight as the day's again. */
  async skipDailyHighlight(id: string): Promise<void> {
    await this.request('POST', `/api/v2/annotations/${encodeURIComponent(id)}/skip-daily`)
  }

  annotations(workId: string): Promise<{ annotations: Annotation[] }> {
    return this.request('GET', `/api/v2/annotations?workId=${encodeURIComponent(workId)}&limit=5000`)
  }

  addAnnotation(input: AnnotationInput): Promise<Annotation> {
    return this.request('POST', '/api/v2/annotations', input)
  }

  updateAnnotation(id: string, patch: Partial<Pick<Annotation, 'note' | 'color' | 'data'>>): Promise<Annotation> {
    return this.request('PATCH', `/api/v2/annotations/${encodeURIComponent(id)}`, patch)
  }

  async deleteAnnotation(id: string): Promise<void> {
    await this.request('DELETE', `/api/v2/annotations/${encodeURIComponent(id)}`)
  }

  readAlongs(workId: string): Promise<{ configured: boolean; readAlongs: ReadAlongInfo[] }> {
    return this.request('GET', `/api/v2/works/${encodeURIComponent(workId)}/readalongs`)
  }

  createReadAlong(workId: string, choice: { textFileId?: string; audioHoldingId?: string; language?: string } = {}): Promise<ReadAlongInfo> {
    return this.request('POST', `/api/v2/works/${encodeURIComponent(workId)}/readalongs`, choice)
  }

  readAlong(id: string): Promise<ReadAlongInfo> {
    return this.request('GET', `/api/v2/readalongs/${encodeURIComponent(id)}`)
  }

  readAlongMap(id: string): Promise<ReadAlongMap> {
    return this.request('GET', `/api/v2/readalongs/${encodeURIComponent(id)}/map`)
  }

  async deleteReadAlong(id: string): Promise<void> {
    await this.request('DELETE', `/api/v2/readalongs/${encodeURIComponent(id)}`)
  }

  /** Download link for the EPUB 3 with narration inside. */
  readAlongEpubUrl(id: string): string {
    return this.fileUrl({ url: `/api/v2/readalongs/${encodeURIComponent(id)}/epub` })
  }

  requests(): Promise<{ requests: BookRequest[]; quota: RequestQuota }> {
    return this.request('GET', '/api/v2/requests')
  }

  lookupRequest(q: string, format: RequestFormat): Promise<{ candidates: BookCandidate[] }> {
    return this.request('GET', `/api/v2/requests/lookup?${new URLSearchParams({ q, format })}`)
  }

  createRequest(input: RequestInput): Promise<BookRequest> {
    return this.request('POST', '/api/v2/requests', input)
  }

  async cancelRequest(id: string): Promise<void> {
    await this.request('DELETE', `/api/v2/requests/${encodeURIComponent(id)}`)
  }

  /** Looks up a scanned barcode: an ISBN, or a Biblionox shelf label. */
  lookupCode(code: string): Promise<CodeLookup> {
    return this.request('POST', '/api/v2/physical/lookup', { code })
  }

  addPhysicalCopy(input: AddCopyInput): Promise<{ workId: string; editionId: string; holdingId: string; newWork: boolean }> {
    return this.request('POST', '/api/v2/physical/copies', input)
  }

  /** Takes back a copy just scanned, along with a book that scan created. */
  async undoPhysicalCopy(id: string): Promise<void> {
    await this.request('DELETE', `/api/v2/physical/copies/${encodeURIComponent(id)}?undo=true`)
  }

  physicalCopy(id: string): Promise<PhysicalCopy> {
    return this.request('GET', `/api/v2/physical/copies/${encodeURIComponent(id)}`)
  }

  rooms(): Promise<{ rooms: ShelfRoom[] }> {
    return this.request('GET', '/api/v2/physical/rooms')
  }

  /** The next audiobook in this one's series, to offer when it ends. */
  nextInSeries(workId: string): Promise<{ next: NextInSeries | null }> {
    return this.request('GET', `/api/v2/listening/next-in-series/${encodeURIComponent(workId)}`)
  }

  queue(): Promise<{ items: QueueItem[] }> {
    return this.request('GET', '/api/v2/queue')
  }

  /** Adds a book to Up Next, at the end or (with next) to play next. */
  addToQueue(workId: string, options: { holdingId?: string; next?: boolean } = {}): Promise<{ items: QueueItem[] }> {
    return this.request('POST', '/api/v2/queue', { workId, ...options })
  }

  reorderQueue(itemIds: string[]): Promise<{ items: QueueItem[] }> {
    return this.request('PUT', '/api/v2/queue', { ids: itemIds })
  }

  replaceQueue(workIds: string[]): Promise<{ items: QueueItem[] }> {
    return this.request('PUT', '/api/v2/queue', { workIds })
  }

  /** Takes an item (or a book, by its id) off Up Next. */
  async removeFromQueue(id: string): Promise<void> {
    await this.request('DELETE', `/api/v2/queue/${encodeURIComponent(id)}`)
  }

  async clearQueue(): Promise<void> {
    await this.request('DELETE', '/api/v2/queue')
  }

  /** Takes the next book off Up Next; the finished book leaves the list wherever it is. */
  advanceQueue(finishedWorkId?: string): Promise<{ next: NextUp | null }> {
    return this.request('POST', '/api/v2/queue/advance', { finishedWorkId })
  }

  playlists(workId?: string): Promise<{ playlists: PlaylistSummary[] }> {
    return this.request('GET', `/api/v2/playlists${query({ workId })}`)
  }

  playlist(id: string): Promise<PlaylistPage> {
    return this.request('GET', `/api/v2/playlists/${encodeURIComponent(id)}`)
  }

  createPlaylist(input: { name: string; description?: string; workIds?: string[] }): Promise<PlaylistPage> {
    return this.request('POST', '/api/v2/playlists', input)
  }

  /** Rename, describe, or reorder (workIds in the new order). */
  updatePlaylist(id: string, input: { name?: string; description?: string | null; workIds?: string[] }): Promise<PlaylistPage> {
    return this.request('PATCH', `/api/v2/playlists/${encodeURIComponent(id)}`, input)
  }

  async deletePlaylist(id: string): Promise<void> {
    await this.request('DELETE', `/api/v2/playlists/${encodeURIComponent(id)}`)
  }

  addToPlaylist(id: string, workId: string): Promise<unknown> {
    return this.request('PUT', `/api/v2/playlists/${encodeURIComponent(id)}/works/${encodeURIComponent(workId)}`)
  }

  async removeFromPlaylist(id: string, workId: string): Promise<void> {
    await this.request('DELETE', `/api/v2/playlists/${encodeURIComponent(id)}/works/${encodeURIComponent(workId)}`)
  }

  /** Makes the playlist Up Next and returns its first book to start. */
  playPlaylist(id: string): Promise<{ next: NextUp | null }> {
    return this.request('POST', `/api/v2/playlists/${encodeURIComponent(id)}/play`)
  }

  listeningSettings(workId?: string): Promise<SettingsResponse> {
    return this.request('GET', `/api/v2/listening/settings${query({ workId })}`)
  }

  /** Saves defaults, or (with a work id) one book's settings. A null value goes back to the default. */
  saveListeningSettings(patch: Partial<Record<keyof ListeningSettings, number | boolean | null>>, workId?: string): Promise<SettingsResponse> {
    return this.request('PATCH', `/api/v2/listening/settings${workId ? `/${encodeURIComponent(workId)}` : ''}`, patch)
  }

  audioChapters(holdingId: string): Promise<AudioChapters> {
    return this.request('GET', `/api/v2/holdings/${encodeURIComponent(holdingId)}/chapters`)
  }

  saveAudioChapters(holdingId: string, chapters: { title: string; start: number }[]): Promise<{ chapters: AudioChapters['chapters'] }> {
    return this.request('PUT', `/api/v2/holdings/${encodeURIComponent(holdingId)}/chapters`, { chapters })
  }

  /** Starts an audio tool on a copy; follow it with audioJob(). */
  runAudioTool(holdingId: string, tool: AudioTool, options: { keepOriginals?: boolean; bitrate?: string; minChapterSec?: number } = {}): Promise<AudioJob> {
    return this.request('POST', `/api/v2/holdings/${encodeURIComponent(holdingId)}/${tool}`, options)
  }

  /** The files audio tools replaced on a copy, newest first. */
  audioOriginals(holdingId: string): Promise<{ originals: KeptOriginals[] }> {
    return this.request('GET', `/api/v2/holdings/${encodeURIComponent(holdingId)}/originals`)
  }

  /** Puts replaced files back as the book's files; follow it with audioJob(). */
  restoreAudioOriginals(holdingId: string, id: string): Promise<AudioJob> {
    return this.request('POST', `/api/v2/holdings/${encodeURIComponent(holdingId)}/originals/${encodeURIComponent(id)}/restore`, {})
  }

  deleteAudioOriginals(holdingId: string, id: string): Promise<void> {
    return this.request('DELETE', `/api/v2/holdings/${encodeURIComponent(holdingId)}/originals/${encodeURIComponent(id)}`)
  }

  audioJob(id: string): Promise<AudioJob> {
    return this.request('GET', `/api/v2/audio-jobs/${encodeURIComponent(id)}`)
  }

  /** The pauses skip silence jumps over; ready is false until they've been found. */
  pauses(holdingId: string): Promise<{ ready: boolean; silences: Pause[] }> {
    return this.request('GET', `/api/v2/holdings/${encodeURIComponent(holdingId)}/silences`)
  }

  /** Asks the server to find a book's pauses. */
  findPauses(holdingId: string): Promise<unknown> {
    return this.request('POST', `/api/v2/holdings/${encodeURIComponent(holdingId)}/silences`)
  }

  /** Your podcast subscriptions, or with all every show on the server. */
  podcasts(all = false): Promise<{ enabled: boolean; podcasts: PodcastShow[] }> {
    return this.request('GET', `/api/v2/podcasts${all ? '?all=1' : ''}`)
  }

  /** A show with a page of its episodes, newest first. */
  podcast(id: string, params: { limit?: number; offset?: number; q?: string; filter?: 'downloaded' | 'unplayed'; season?: number; order?: 'oldest' | 'newest' } = {}): Promise<PodcastShow & { total: number; episodes: PodcastEpisode[] }> {
    return this.request('GET', `/api/v2/podcasts/${encodeURIComponent(id)}${query(params)}`)
  }

  subscribePodcast(feedUrl: string, options: { libraryId?: string; autoDownload?: boolean; private?: boolean; login?: { username: string; password: string } } = {}): Promise<PodcastShow & { created?: boolean }> {
    return this.request('POST', '/api/v2/podcasts', { feedUrl, ...options })
  }

  followPodcast(id: string): Promise<unknown> {
    return this.request('PUT', `/api/v2/podcasts/${encodeURIComponent(id)}/subscription`)
  }

  /** Seconds this person skips at the start and end of a show's episodes. */
  podcastSkips(id: string): Promise<EpisodeSkips> {
    return this.request('GET', `/api/v2/podcasts/${encodeURIComponent(id)}/skips`)
  }

  savePodcastSkips(id: string, skips: EpisodeSkips): Promise<EpisodeSkips> {
    return this.request('PUT', `/api/v2/podcasts/${encodeURIComponent(id)}/skips`, skips)
  }

  savePodcastMine(id: string, mine: Partial<PodcastMine>): Promise<PodcastMine> {
    return this.request('PUT', `/api/v2/podcasts/${encodeURIComponent(id)}/mine`, mine)
  }

  /** Marks every episode as played, or one and all those before it. */
  markPodcastPlayed(id: string, through?: string): Promise<{ marked: number }> {
    return this.request('POST', `/api/v2/podcasts/${encodeURIComponent(id)}/played`, { through })
  }

  unsubscribePodcast(id: string): Promise<void> {
    return this.request('DELETE', `/api/v2/podcasts/${encodeURIComponent(id)}/subscription`)
  }

  updatePodcast(id: string, input: Partial<Pick<PodcastShow, 'autoDownload' | 'keepEpisodes' | 'keepDays' | 'removePlayed' | 'checkEveryMinutes' | 'libraryId' | 'rules'>>): Promise<PodcastShow & { removed: number }> {
    return this.request('PATCH', `/api/v2/podcasts/${encodeURIComponent(id)}`, input)
  }

  refreshPodcast(id: string): Promise<{ found: number; queued: number }> {
    return this.request('POST', `/api/v2/podcasts/${encodeURIComponent(id)}/refresh`)
  }

  /** Admins: removes a show for everyone; with files, its downloads too. */
  deletePodcast(id: string, files = false): Promise<void> {
    return this.request('DELETE', `/api/v2/podcasts/${encodeURIComponent(id)}${files ? '?files=1' : ''}`)
  }

  searchPodcasts(q: string): Promise<{ directory: PodcastDirectorySettings['directory']; results: PodcastSearchResult[] }> {
    return this.request('GET', `/api/v2/podcasts/search${query({ q })}`)
  }

  recentEpisodes(limit?: number): Promise<{ episodes: PodcastEpisode[] }> {
    return this.request('GET', `/api/v2/podcasts/episodes/recent${query({ limit })}`)
  }

  episodesInProgress(): Promise<{ episodes: PodcastEpisode[] }> {
    return this.request('GET', '/api/v2/podcasts/episodes/in-progress')
  }

  podcastEpisode(id: string): Promise<PodcastEpisode> {
    return this.request('GET', `/api/v2/podcasts/episodes/${encodeURIComponent(id)}`)
  }

  podcastChapters(id: string): Promise<{ chapters: EpisodeChapter[] }> {
    return this.request('GET', `/api/v2/podcasts/episodes/${encodeURIComponent(id)}/chapters`)
  }

  podcastTranscript(id: string): Promise<{ cues: TranscriptCue[] }> {
    return this.request('GET', `/api/v2/podcasts/episodes/${encodeURIComponent(id)}/transcript`)
  }

  downloadEpisode(id: string): Promise<{ status: EpisodeStatus }> {
    return this.request('POST', `/api/v2/podcasts/episodes/${encodeURIComponent(id)}/download`)
  }

  removeEpisodeDownload(id: string): Promise<void> {
    return this.request('DELETE', `/api/v2/podcasts/episodes/${encodeURIComponent(id)}/download`)
  }

  ignoreEpisode(id: string, ignored = true): Promise<{ status: EpisodeStatus }> {
    return this.request('POST', `/api/v2/podcasts/episodes/${encodeURIComponent(id)}/ignore`, { ignored })
  }

  saveEpisodeProgress(id: string, input: { positionSec?: number; durationSec?: number | null; finished?: boolean; device?: string }): Promise<{ positionSec: number; durationSec: number | null; finished: boolean }> {
    return this.request('POST', `/api/v2/podcasts/episodes/${encodeURIComponent(id)}/progress`, input)
  }

  clearEpisodeProgress(id: string): Promise<void> {
    return this.request('DELETE', `/api/v2/podcasts/episodes/${encodeURIComponent(id)}/progress`)
  }

  importOpml(opml: string, autoDownload = false): Promise<{ added: number; existing: number; failed: { feedUrl: string; error: string }[] }> {
    return this.request('POST', '/api/v2/podcasts/opml', { opml, autoDownload })
  }

  /** A link that downloads your subscriptions as OPML. */
  opmlUrl(): string {
    return this.fileUrl({ url: '/api/v2/podcasts/opml' })
  }

  podcastPreferences(): Promise<{ enabled: boolean }> {
    return this.request('GET', '/api/v2/podcasts/preferences')
  }

  setPodcastPreferences(enabled: boolean): Promise<{ enabled: boolean }> {
    return this.request('PUT', '/api/v2/podcasts/preferences', { enabled })
  }

  podcastSettings(): Promise<PodcastDirectorySettings> {
    return this.request('GET', '/api/v2/podcasts/settings')
  }

  savePodcastSettings(input: Partial<PodcastDirectorySettings>): Promise<PodcastDirectorySettings> {
    return this.request('PUT', '/api/v2/podcasts/settings', input)
  }

  comicView(holdingId: string): Promise<ComicViewInfo> {
    return this.request('GET', `/api/v2/holdings/${encodeURIComponent(holdingId)}/reading-view`)
  }

  /** Saves settings for this book, or for its whole series. */
  saveComicView(holdingId: string, scope: 'book' | 'series', view: ComicView): Promise<ComicViewInfo> {
    return this.request('PUT', `/api/v2/holdings/${encodeURIComponent(holdingId)}/reading-view`, { scope, view })
  }

  /** Forgets the choices for this book and its series. */
  resetComicView(holdingId: string): Promise<ComicViewInfo> {
    return this.request('DELETE', `/api/v2/holdings/${encodeURIComponent(holdingId)}/reading-view`)
  }

  /** The books before and after this one: comics, or copies of the kind given. */
  comicNeighbours(holdingId: string, list?: string, format?: string): Promise<ComicNeighbours> {
    return this.request('GET', `/api/v2/holdings/${encodeURIComponent(holdingId)}/neighbours${query({ list, format })}`)
  }

  /** How many pages a comic has, for reading it a page at a time. */
  comicPages(fileId: string): Promise<{ count: number }> {
    return this.request('GET', `/api/v2/files/${encodeURIComponent(fileId)}/pages`)
  }

  /** One page of a comic, counted from 0, as a URL a picture can load. */
  comicPageUrl(fileId: string, page: number): string {
    return this.fileUrl({ url: `/api/v2/files/${encodeURIComponent(fileId)}/pages/${page}` })
  }

  preferences(): Promise<Preferences> {
    return this.request('GET', '/api/v2/me/preferences')
  }

  savePreferences(patch: Partial<Preferences>): Promise<Preferences> {
    return this.request('PUT', '/api/v2/me/preferences', patch)
  }

  readingFeatures(): Promise<ReadingFeatures> {
    return this.request('GET', '/api/v2/reading/features')
  }

  /** The recap and guide for a reader at this place; never starts any writing. */
  bookGuide(fileId: string, place: GuidePlace): Promise<BookGuideInfo> {
    return this.request('GET', `/api/v2/files/${fileId}/guide${query({ href: place.href ?? undefined, within: place.within ?? undefined, fraction: place.fraction ?? undefined, page: place.page ?? undefined })}`)
  }

  /** Asks for the recap and guide to be written up to this place. */
  writeBookGuide(fileId: string, place: GuidePlace): Promise<BookGuideInfo> {
    return this.request('POST', `/api/v2/files/${fileId}/guide`, place)
  }

  /** The recap and guide for a listener at this place in an audiobook, from the text of its ebook; never starts any writing. */
  audioGuide(holdingId: string, place: AudioGuidePlace): Promise<BookGuideInfo> {
    return this.request('GET', `/api/v2/holdings/${holdingId}/guide${query({ position: place.position, estimate: place.estimate ? 1 : undefined })}`)
  }

  /** Asks for the recap and guide to be written up to this place in an audiobook. */
  writeAudioGuide(holdingId: string, place: AudioGuidePlace): Promise<BookGuideInfo> {
    return this.request('POST', `/api/v2/holdings/${holdingId}/guide`, place)
  }

  define(word: string, lang?: string | null): Promise<{ word: string; entries: DictionaryEntry[]; online: boolean }> {
    return this.request('GET', `/api/v2/dictionary${query({ word, lang: lang ?? undefined })}`)
  }

  translate(text: string, target: string, source?: string): Promise<{ text: string; detected: string | null }> {
    return this.request('POST', '/api/v2/translate', { text, target, source })
  }

  /** Speech from the server's voices, as audio. */
  async speech(input: { text: string; voice?: string; speed?: number }, signal?: AbortSignal): Promise<Blob> {
    const headers = this.headers({ 'Content-Type': 'application/json' })
    const res = await this.fetchImpl(new URL('/api/v2/speech', this.baseUrl), { method: 'POST', headers, body: JSON.stringify(input), signal })
    if (!res.ok) throw new ApiError(res.status, ((await res.json().catch(() => ({}))) as { error?: string }).error ?? `Speech failed with ${res.status}`)
    return res.blob()
  }

  fonts(): Promise<{ fonts: ReaderFontInfo[] }> {
    return this.request('GET', '/api/v2/fonts')
  }

  async uploadFont(family: string, data: Blob | ArrayBuffer): Promise<ReaderFontInfo> {
    const headers = this.headers({ 'Content-Type': 'application/octet-stream' })
    const res = await this.fetchImpl(new URL(`/api/v2/fonts${query({ family })}`, this.baseUrl), { method: 'POST', headers, body: data })
    if (!res.ok) throw new ApiError(res.status, ((await res.json().catch(() => ({}))) as { error?: string }).error ?? `Upload failed with ${res.status}`)
    return (await res.json()) as ReaderFontInfo
  }

  async fontFile(id: string): Promise<Blob> {
    const res = await this.fetchImpl(new URL(this.fileUrl({ url: `/api/v2/fonts/${encodeURIComponent(id)}/file` })), { headers: this.headersFor(this.baseUrl) })
    if (!res.ok) throw new ApiError(res.status, `Font download failed with ${res.status}`)
    return res.blob()
  }

  async deleteFont(id: string): Promise<void> {
    await this.request('DELETE', `/api/v2/fonts/${encodeURIComponent(id)}`)
  }

  vocabulary(params: { workId?: string; state?: WordState; language?: string; q?: string } = {}): Promise<{ words: VocabularyWord[] }> {
    return this.request('GET', `/api/v2/vocabulary${query(params)}`)
  }

  saveWord(input: { word: string; language?: string; context?: string; definition?: string; workId?: string; locator?: string }): Promise<VocabularyWord> {
    return this.request('POST', '/api/v2/vocabulary', input)
  }

  updateWord(id: string, patch: { state?: WordState; definition?: string; note?: string }): Promise<VocabularyWord> {
    return this.request('PATCH', `/api/v2/vocabulary/${encodeURIComponent(id)}`, patch)
  }

  async deleteWord(id: string): Promise<void> {
    await this.request('DELETE', `/api/v2/vocabulary/${encodeURIComponent(id)}`)
  }

  /** Download link for saved words: an Anki deck (apkg), Anki text (tsv) or a spreadsheet (csv). */
  vocabularyExportUrl(format: 'apkg' | 'tsv' | 'csv', params: { state?: string; workId?: string } = {}): string {
    return this.fileUrl({ url: `/api/v2/vocabulary/export${query({ format, ...params })}` })
  }

  narrations(workId: string): Promise<{ configured: boolean; epubFiles: { id: string; name: string }[]; narrations: NarrationInfo[] }> {
    return this.request('GET', `/api/v2/works/${encodeURIComponent(workId)}/narrations`)
  }

  /** How words are said by synthetic voices: this person's rules, for a book or all of them. */
  pronunciations(workId?: string): Promise<Pronunciations> {
    return this.request('GET', `/api/v2/pronunciations${query({ workId })}`)
  }

  async savePronunciation(input: { term: string; say: string; workId?: string; seriesId?: string }): Promise<void> {
    await this.request('POST', '/api/v2/pronunciations', input)
  }

  async deletePronunciation(id: string): Promise<void> {
    await this.request('DELETE', `/api/v2/pronunciations/${encodeURIComponent(id)}`)
  }

  /** An ebook's chapters, to choose what a narration reads, with a few words to try a voice on. */
  narrationChapters(workId: string): Promise<{ chapters: NarrationChapter[]; sample: string }> {
    return this.request('GET', `/api/v2/works/${encodeURIComponent(workId)}/narrations/chapters`)
  }

  /** Who speaks in the book, the most talkative first, as far as it can be told. */
  narrationSpeakers(workId: string): Promise<{ people: { name: string; lines: number }[] }> {
    return this.request('GET', `/api/v2/works/${encodeURIComponent(workId)}/narrations/speakers`)
  }

  startNarration(workId: string, input: { textFileId?: string; voice?: string; speed?: number; chapters?: number[]; voices?: NarrationCast } = {}): Promise<NarrationInfo> {
    return this.request('POST', `/api/v2/works/${encodeURIComponent(workId)}/narrations`, input)
  }

  async deleteNarration(id: string): Promise<void> {
    await this.request('DELETE', `/api/v2/narrations/${encodeURIComponent(id)}`)
  }

  search(q: string, params: { limit?: number; include?: string } = {}): Promise<SearchResults> {
    return this.request('GET', `/api/v2/search${query({ q, ...params })}`)
  }

  searchInside(workId: string, q: string): Promise<{ terms: string[]; hits: SearchHit[] }> {
    return this.request('GET', `/api/v2/search/inside/${encodeURIComponent(workId)}${query({ q })}`)
  }

  searchStatus(): Promise<SearchIndexStatus> {
    return this.request('GET', '/api/v2/search/status')
  }

  setFullTextSearch(enabled: boolean): Promise<{ enabled: boolean }> {
    return this.request('PUT', '/api/v2/search/status', { enabled })
  }

  reindexSearch(all = false): Promise<{ ok: boolean }> {
    return this.request('POST', '/api/v2/search/reindex', { all })
  }

  notifications(params: { limit?: number; unread?: boolean; before?: string } = {}): Promise<{ notifications: AppNotification[]; unread: number }> {
    return this.request('GET', `/api/v2/notifications${query({ ...params, unread: params.unread ? 1 : undefined })}`)
  }

  markNotificationsRead(ids?: string[]): Promise<{ unread: number }> {
    return this.request('POST', '/api/v2/notifications/read', ids ? { ids } : {})
  }

  async deleteNotification(id: string): Promise<void> {
    await this.request('DELETE', `/api/v2/notifications/${encodeURIComponent(id)}`)
  }

  async clearNotifications(all = false): Promise<void> {
    await this.request('DELETE', `/api/v2/notifications${all ? '?all=1' : ''}`)
  }

  notificationSettings(): Promise<NotifySettings> {
    return this.request('GET', '/api/v2/notifications/settings')
  }

  updateNotificationSettings(input: { events?: { inApp?: Partial<Record<NotifyEvent, boolean>>; push?: Partial<Record<NotifyEvent, boolean>> }; admin?: { userChannels: boolean } }): Promise<{ ok: boolean }> {
    return this.request('PUT', '/api/v2/notifications/settings', input)
  }

  testNotification(): Promise<{ ok: boolean }> {
    return this.request('POST', '/api/v2/notifications/test')
  }

  notifyChannels(): Promise<{ channels: NotifyChannel[] }> {
    return this.request('GET', '/api/v2/notifications/channels')
  }

  createNotifyChannel(input: { kind: ChannelKind; name?: string; config: Record<string, string>; events?: NotifyEvent[] | null }): Promise<NotifyChannel> {
    return this.request('POST', '/api/v2/notifications/channels', input)
  }

  updateNotifyChannel(id: string, input: { name?: string; config?: Record<string, string>; events?: NotifyEvent[] | null; enabled?: boolean }): Promise<NotifyChannel> {
    return this.request('PUT', `/api/v2/notifications/channels/${encodeURIComponent(id)}`, input)
  }

  async deleteNotifyChannel(id: string): Promise<void> {
    await this.request('DELETE', `/api/v2/notifications/channels/${encodeURIComponent(id)}`)
  }

  testNotifyChannel(id: string): Promise<{ ok: boolean; error?: string }> {
    return this.request('POST', `/api/v2/notifications/channels/${encodeURIComponent(id)}/test`)
  }

  registerPhone(input: { token: string; platform: 'ios' | 'android'; name?: string }): Promise<{ id: string }> {
    return this.request('POST', '/api/v2/notifications/phones', input)
  }

  async forgetPhone(input: { token?: string; id?: string }): Promise<void> {
    await this.request('DELETE', `/api/v2/notifications/phones${query({ id: input.id })}`, input.token ? { token: input.token } : undefined)
  }

  /** A URL a media element can load directly; the token rides along as a query parameter. */
  fileUrl(file: Pick<FileInfo, 'url'>): string {
    const url = new URL(file.url, this.baseUrl)
    if (this.token) url.searchParams.set('token', this.token)
    return url.toString()
  }
}

export * from './timeline.js'
export * from './listening.js'
export * from './discovery.js'
export * from './progress-queue.js'
export * from './speakable.js'
export * from './taps.js'

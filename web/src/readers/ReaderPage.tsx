import { CONVERTED_COMIC_FORMATS, CONVERTED_DOCUMENT_FORMATS, forReading, type EditionInfo, type FileInfo, type HoldingInfo, type ReadAlongInfo, type WorkDetail } from '@biblionox/api-client'
import { lazy, Suspense, useEffect, useState } from 'react'
import { isIncognito } from '../lib/incognito'
import { noteLastBook } from '../lib/lastBook'
import { useApp } from '../context'
import { t, type StringKey } from '../i18n'
import { furtherElsewhere } from '../lib/further'
import { localPosition } from '../lib/progress'
import { href } from '../router'

const EpubReader = lazy(() => import('./EpubReader'))
const PdfReader = lazy(() => import('./PdfReader'))
const ComicReader = lazy(() => import('./ComicReader'))

export type ReaderKind = 'epub' | 'pdf' | 'comic'

const KIND: Record<string, ReaderKind> = {
  epub: 'epub',
  kepub: 'epub',
  mobi: 'epub',
  azw: 'epub',
  azw3: 'epub',
  fb2: 'epub',
  fbz: 'epub',
  pdf: 'pdf',
  cbz: 'comic',
  // The server makes an EPUB of these, and a CBZ of the comics (see forReading).
  ...Object.fromEntries(CONVERTED_DOCUMENT_FORMATS.map((f) => [f, 'epub' as const])),
  ...Object.fromEntries(CONVERTED_COMIC_FORMATS.map((f) => [f, 'comic' as const]))
}

/** Picks the file to open from a holding, preferring formats the browser readers handle. */
export function pickFile(files: FileInfo[]): { file: FileInfo; kind: ReaderKind } | null {
  const order: ReaderKind[] = ['epub', 'comic', 'pdf']
  for (const kind of order) {
    const fits = files.filter((f) => KIND[f.format.toLowerCase()] === kind)
    // A copy the reader opens as it is comes before one the server has to convert.
    const file = fits.find((f) => !f.readUrl) ?? fits[0]
    if (file) return { file, kind }
  }
  return null
}

export interface ReaderProps {
  work: WorkDetail
  edition: EditionInfo
  holding: HoldingInfo
  file: FileInfo
  /** Saved locator (CFI or "page:<n>") and fraction to resume from. */
  start: { locator: string | null; fraction: number }
  /** A read-along for this file, if one has been made. */
  readAlong?: { info: ReadAlongInfo; audioHolding: HoldingInfo; autoStart: boolean }
  /** Opened from a search: the words to find, and the section to open at. */
  find?: { words: string; at?: string }
  /** Opened from the list of highlights: the mark to show. The book opens at its place. */
  mark?: { locator: string; id?: string }
  /** Comics: the reading list the book was opened from, whose order the next issue follows. */
  list?: string
  /** PDFs: the shelf being played through, piece by piece. */
  setlist?: string
  /** Comics and setlists: opened by turning back from the next issue, so it starts at its last page. */
  end?: boolean
}

interface PageProps {
  workId: string
  holdingId: string
  readAlong?: boolean
  find?: { words: string; at?: string }
  mark?: { locator: string; id?: string }
  list?: string
  setlist?: string
  end?: boolean
  /** Arrived from the issue before. */
  on?: boolean
}

export function ReaderPage({ workId, holdingId, readAlong = false, find, mark, list, setlist, end, on }: PageProps) {
  const { client, user } = useApp()
  const [work, setWork] = useState<WorkDetail | null>(null)
  const [readAlongs, setReadAlongs] = useState<ReadAlongInfo[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [jump, setJump] = useState<{ locator: string | null; fraction: number } | null>(null)
  const [stay, setStay] = useState(false)

  useEffect(() => {
    // An answer for a book that has since been left is dropped.
    let current = true
    client.work(workId).then(
      (w) => current && setWork(w),
      (e: Error) => current && setError(e.message)
    )
    // Read-along is optional: without it (or offline) the book still opens.
    client.readAlongs(workId).then(
      (r) => current && setReadAlongs(r.readAlongs),
      () => current && setReadAlongs([])
    )
    return () => {
      current = false
    }
  }, [client, workId])

  // Opened again next time, unless this is read incognito.
  useEffect(() => {
    if (work && !isIncognito(holdingId)) noteLastBook(user.id, workId, holdingId)
  }, [work, holdingId])

  if (error) return <p className="error">{t('error.generic', { message: error })}</p>
  if (!work || !readAlongs) return <p aria-busy="true">{t('reader.loading')}</p>

  const edition = work.editions.find((e) => e.holdings.some((h) => h.id === holdingId))
  const holding = edition?.holdings.find((h) => h.id === holdingId)
  const picked = holding?.files ? pickFile(holding.files) : null
  if (!edition || !holding || !picked) {
    return (
      <div className="reader-msg">
        <p>{t('reader.unsupported')}</p>
        <a href={href.work(workId)}>{t('reader.back')}</a>
      </div>
    )
  }

  // Prefer whichever is newer: the server's position or one this browser saved while offline.
  const server = work.progress?.[holdingId]
  const local = localPosition(holdingId)
  // A place only this browser has (saved offline, or not sent yet) carries a later time than the server's.
  const localIsNewer = !!local && Number.isFinite(local.fraction) && (!server || (!!local.at && Date.parse(local.at) > Date.parse(server.at)))
  const saved = localIsNewer ? { locator: local!.locator ?? null, fraction: local!.fraction } : { locator: server?.locator ?? null, fraction: server?.fraction ?? 0 }
  // Someone who listened further on the phone can carry on from there; the other copy's place is a share of the book.
  // Reading on into an issue already finished starts it again rather than at its last page.
  const again = !!on && (saved.fraction >= 0.999 || (!localIsNewer && !!server?.finished))
  const start = jump ?? (mark ? { locator: mark.locator, fraction: saved.fraction } : end ? { locator: null, fraction: 1 } : again || (setlist && on) ? { locator: null, fraction: 0 } : saved)
  const further = !find && !mark && !end && !jump && !stay ? furtherElsewhere(work, holdingId, saved.fraction) : null
  const ra = readAlongs.find((r) => r.textFileId === picked.file.id && r.hasMap)
  const audioHolding = ra && work.editions.flatMap((e) => e.holdings).find((h) => h.id === ra.audioHoldingId && h.files?.length)
  const props: ReaderProps = {
    work,
    edition,
    holding,
    file: forReading(picked.file),
    start,
    readAlong: ra && audioHolding ? { info: ra, audioHolding, autoStart: readAlong } : undefined,
    find,
    mark,
    list,
    setlist,
    end
  }
  const Reader = picked.kind === 'epub' ? EpubReader : picked.kind === 'pdf' ? PdfReader : ComicReader
  return (
    <>
      {further && (
        <div className="reader-further" role="status">
          <span>
            {t('reader.further', {
              percent: String(Math.round(further.fraction * 100)),
              format: t(`format.${further.format}` as StringKey).toLowerCase(),
              device: further.device ?? t('reader.furtherAnyDevice')
            })}
          </span>
          <button className="primary" onClick={() => setJump({ locator: null, fraction: further.fraction })}>
            {t('reader.furtherJump')}
          </button>
          <button onClick={() => setStay(true)}>{t('reader.furtherStay')}</button>
        </div>
      )}
      <Suspense fallback={<p aria-busy="true">{t('reader.loading')}</p>}>
        <Reader key={jump ? `at-${jump.fraction}` : 'saved'} {...props} />
      </Suspense>
    </>
  )
}

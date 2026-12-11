import { CONVERTED_COMIC_FORMATS, forReading, type EditionInfo, type FileInfo, type HoldingInfo, type ReadAlongInfo, type WorkDetail } from '@biblionox/api-client'
import { lazy, Suspense, useEffect, useState } from 'react'
import { useApp } from '../context'
import { t } from '../i18n'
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
  // The server repacks these as CBZ (see forReading).
  ...Object.fromEntries(CONVERTED_COMIC_FORMATS.map((f) => [f, 'comic' as const]))
}

/** Picks the file to open from a holding, preferring formats the browser readers handle. */
export function pickFile(files: FileInfo[]): { file: FileInfo; kind: ReaderKind } | null {
  const order: ReaderKind[] = ['epub', 'comic', 'pdf']
  for (const kind of order) {
    const file = files.find((f) => KIND[f.format.toLowerCase()] === kind)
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
}

export function ReaderPage({ workId, holdingId, readAlong = false, find }: { workId: string; holdingId: string; readAlong?: boolean; find?: { words: string; at?: string } }) {
  const { client } = useApp()
  const [work, setWork] = useState<WorkDetail | null>(null)
  const [readAlongs, setReadAlongs] = useState<ReadAlongInfo[] | null>(null)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    client.work(workId).then(setWork, (e: Error) => setError(e.message))
    // Read-along is optional: without it (or offline) the book still opens.
    client.readAlongs(workId).then(
      (r) => setReadAlongs(r.readAlongs),
      () => setReadAlongs([])
    )
  }, [client, workId])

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
  const start = {
    locator: local?.locator && (!server || (local.fraction ?? 0) >= server.fraction) ? local.locator : (server?.locator ?? null),
    fraction: server?.fraction ?? local?.fraction ?? 0
  }
  const ra = readAlongs.find((r) => r.textFileId === picked.file.id && r.hasMap)
  const audioHolding = ra && work.editions.flatMap((e) => e.holdings).find((h) => h.id === ra.audioHoldingId && h.files?.length)
  const props: ReaderProps = {
    work,
    edition,
    holding,
    file: forReading(picked.file),
    start,
    readAlong: ra && audioHolding ? { info: ra, audioHolding, autoStart: readAlong } : undefined,
    find
  }
  const Reader = picked.kind === 'epub' ? EpubReader : picked.kind === 'pdf' ? PdfReader : ComicReader
  return (
    <Suspense fallback={<p aria-busy="true">{t('reader.loading')}</p>}>
      <Reader {...props} />
    </Suspense>
  )
}

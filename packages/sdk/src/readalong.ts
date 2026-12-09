/**
 * Read-along: the sync map that ties an ebook's sentences to an audiobook's timeline, and the
 * small HTTP contract between the server and the alignment service.
 */

/** How a sentence got its time: heard in the audio, estimated between heard ones, or not read. */
export type SentenceKind = 'matched' | 'interpolated' | 'unread'

export interface SyncMapSentence {
  /** The id the alignment gave the sentence's element in the marked-up chapter. */
  id: string
  /** Chapter document, as a path inside the EPUB (for example OEBPS/c1.xhtml). */
  href: string
  /** The sentence as written, so readers can find it in the original book. */
  text: string
  /** Index into SyncMap.tracks. */
  track: number
  /** Seconds from the start of that track. */
  start: number
  end: number
  kind: SentenceKind
}

export interface SyncMapChapter {
  href: string
  title: string | null
  /** aligned, skipped (front or back matter with no narration) or failed. */
  status: string
  sentences: number
  matched: number
  /** The aligner's confidence for the chapter, 0 to 100. */
  score: number | null
}

export interface SyncMap {
  version: 1
  language: string
  granularity: 'sentence'
  model: string
  /** Audio tracks in the order they were aligned; the server records which file each one is. */
  tracks: { name: string; duration: number | null }[]
  chapters: SyncMapChapter[]
  /** In reading order. */
  sentences: SyncMapSentence[]
  stats: {
    sentences: number
    matched: number
    interpolated: number
    unread: number
    /** Total length of the audio, in seconds. */
    audioSeconds: number
    /** Seconds of audio that line up with a sentence. */
    alignedSeconds: number
  }
}

/** POST /jobs on the alignment service. Paths must be readable by the service. */
export interface AlignRequest {
  /** Chosen by the caller; the same id with the same inputs resumes earlier work. */
  id: string
  epubPath: string
  /** In listening order. */
  audioPaths: string[]
  /** BCP 47 tag, for example en or en-GB. */
  language: string
  /** CTC model family; "auto" picks a fast one where the language has it. */
  model?: string
}

export type AlignJobState = 'queued' | 'running' | 'done' | 'failed' | 'cancelled'

export interface AlignJobStatus {
  id: string
  status: AlignJobState
  stage: string | null
  /** 0 to 1 across all stages. */
  progress: number
  error: string | null
}

export interface AlignResult {
  map: SyncMap
  /** Chapter documents with an element around each sentence, by href; used for EPUB3 export. */
  markup: Record<string, string>
}

export const ALIGN_STAGES = ['prepare', 'emit', 'markup', 'align', 'map'] as const
export type AlignStage = (typeof ALIGN_STAGES)[number]

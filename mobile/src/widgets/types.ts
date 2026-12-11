/** One book on the home screen widget. */
export interface ContinueItem {
  workId: string
  title: string
  author: string
  /** 0 to 100. */
  percent: number
  listening: boolean
}

export interface ContinueProps {
  items: ContinueItem[]
  /** Shown when there is nothing to continue. */
  empty: string
  /** The words before each book's progress, already translated. */
  listen: string
  read: string
}

/** What the Live Activity and Dynamic Island show while an audiobook plays. */
export interface ListeningProps {
  title: string
  author: string
  chapter: string
  playing: boolean
  /** Seconds into the book and its length. */
  position: number
  duration: number
}

import { chapterAt, type WorkSummary } from '@biblionox/api-client'
import { useEffect } from 'react'
import { workFraction } from '../BookRow'
import { usePlayer } from '../player/controller'
import { updateContinueWidget } from './continue'
import { showListening } from './listening'
import type { ContinueItem } from './types'

/** Puts the Continue list on the home screen widget. */
export function syncContinueWidget(works: WorkSummary[]) {
  const items: ContinueItem[] = works.map((w) => ({
    workId: w.id,
    title: w.title,
    author: w.contributors
      .slice(0, 2)
      .map((c) => c.name)
      .join(', '),
    percent: Math.round(workFraction(w) * 100),
    listening: w.formats.includes('audiobook') && !w.formats.includes('ebook')
  }))
  updateContinueWidget(items)
}

/** Keeps the Live Activity (iOS Lock Screen and Dynamic Island) in step with the player. */
export function useListeningActivity() {
  const { book, position, playing } = usePlayer()
  useEffect(() => {
    if (!book) return showListening(null)
    const chapter = book.timeline.chapters[chapterAt(book.timeline, position)]
    showListening({ title: book.title, author: book.author, chapter: chapter?.title ?? '', playing, position, duration: book.timeline.duration })
  }, [book, position, playing])
}

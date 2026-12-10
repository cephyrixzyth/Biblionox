import type { CarPlayRoot, MediaLibrary } from 'react-native-nitro-player'
import { t } from '../i18n'

export interface CarBook {
  holdingId: string
  playlistId: string
  title: string
  author: string
  /** 0..1 */
  fraction: number
  saved: boolean
}

/** Android Auto: books in progress first, then books saved on the phone. Each opens to its tracks. */
export function androidAutoLibrary(books: CarBook[]): MediaLibrary {
  const item = (b: CarBook, group: string) => ({
    id: `${group}:${b.holdingId}`,
    title: b.title,
    subtitle: b.author,
    mediaType: 'playlist' as const,
    playlistId: b.playlistId,
    isPlayable: false,
    layoutType: 'list' as const
  })
  const inProgress = books.filter((b) => b.fraction > 0 && b.fraction < 1)
  const saved = books.filter((b) => b.saved)
  return {
    layoutType: 'list',
    appName: t('app.name'),
    rootItems: [
      { id: 'continue', title: t('car.continue'), mediaType: 'folder', isPlayable: false, layoutType: 'list', children: inProgress.map((b) => item(b, 'continue')) },
      { id: 'saved', title: t('car.downloaded'), mediaType: 'folder', isPlayable: false, layoutType: 'list', children: saved.map((b) => item(b, 'saved')) }
    ]
  }
}

/**
 * CarPlay: two tabs. Rows carry no playlist, so a tap reaches the app's own handler,
 * which resumes the book at its saved place instead of at the first track.
 */
export function carPlayRoot(books: CarBook[]): CarPlayRoot {
  const row = (b: CarBook) => ({ id: b.holdingId, title: b.title, subtitle: b.author, progress: b.fraction, accessory: 'none' as const })
  const inProgress = books.filter((b) => b.fraction > 0 && b.fraction < 1)
  const saved = books.filter((b) => b.saved)
  return {
    templates: [
      { type: 'list', id: 'continue', title: t('car.continue'), sections: [{ items: inProgress.map(row) }], tab: { systemItem: 'recents' }, emptyTitle: t('home.nothing') },
      { type: 'list', id: 'saved', title: t('car.downloaded'), sections: [{ items: saved.map(row) }], tab: { systemItem: 'downloads' }, emptyTitle: t('downloads.empty') }
    ],
    nowPlaying: { albumArtist: false }
  }
}

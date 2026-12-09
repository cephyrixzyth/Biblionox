import type { ComponentType } from 'react'
import { DownloadsPage } from './DownloadsPage'
import { RequestsPage } from './RequestsPage'
import { SourcesPage } from './SourcesPage'
import { WantedPage } from './WantedPage'

/** Acquisition pages by navigation id. */
export const ACQUIRE_PAGES: Record<string, ComponentType> = {
  wanted: WantedPage,
  downloads: DownloadsPage,
  requests: RequestsPage,
  sources: SourcesPage
}

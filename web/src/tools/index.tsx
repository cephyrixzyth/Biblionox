import type { ComponentType } from 'react'
import { ACQUIRE_PAGES } from '../acquire'
import { COMIC_PAGES } from '../comics'
import { StoresPage } from '../stores/StoresPage'
import { AnnotationsPage } from './AnnotationsPage'
import { HealthPage } from './HealthPage'
import { InboxPage } from './InboxPage'
import { PhysicalPage } from './PhysicalPage'
import './tools.css'

/** Pages for tidying the library, physical books and highlights, by navigation id. */
export const TOOL_PAGES: Record<string, ComponentType> = {
  inbox: InboxPage,
  health: HealthPage,
  physical: PhysicalPage,
  annotations: AnnotationsPage,
  stores: StoresPage,
  ...ACQUIRE_PAGES,
  ...COMIC_PAGES
}

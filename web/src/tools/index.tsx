import type { ComponentType } from 'react'
import { ACQUIRE_PAGES } from '../acquire'
import { COMIC_PAGES } from '../comics'
import { StoresPage } from '../stores/StoresPage'
import { TrackersPage } from '../trackers/TrackersPage'
import { FileToolsPage } from '../noctiflux/FileToolsPage'
import { NoctifluxPage } from '../noctiflux/NoctifluxPage'
import { CataloguesPage } from '../web/CataloguesPage'
import { FromWebPage } from '../web/FromWebPage'
import { ActivityPage } from './ActivityPage'
import { AnnotationsPage } from './AnnotationsPage'
import { DoctorPage } from './DoctorPage'
import { DuplicatesPage } from './DuplicatesPage'
import { HealthPage } from './HealthPage'
import { InboxPage } from './InboxPage'
import { PhysicalPage } from './PhysicalPage'
import { FamilyPage } from '../family/FamilyPage'
import { StoragePage } from './StoragePage'
import { TopicsPage } from './TopicsPage'
import './tools.css'

/** Pages for tidying the library, physical books and highlights, by navigation id. */
export const TOOL_PAGES: Record<string, ComponentType> = {
  inbox: InboxPage,
  health: HealthPage,
  duplicates: DuplicatesPage,
  storage: StoragePage,
  family: FamilyPage,
  activity: ActivityPage,
  doctor: DoctorPage,
  physical: PhysicalPage,
  annotations: AnnotationsPage,
  topics: TopicsPage,
  stores: StoresPage,
  trackers: TrackersPage,
  'file-tools': FileToolsPage,
  noctiflux: NoctifluxPage,
  'from-web': FromWebPage,
  catalogues: CataloguesPage,
  ...ACQUIRE_PAGES,
  ...COMIC_PAGES
}

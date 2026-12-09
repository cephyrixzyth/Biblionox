import type { ComponentType } from 'react'
import { ArcsPage } from './ArcsPage'
import { BrowsePage } from './BrowsePage'
import { FollowingPage } from './FollowingPage'
import { PullListPage } from './PullListPage'

/** Comic and manga source pages by navigation id. */
export const COMIC_PAGES: Record<string, ComponentType> = {
  browse: BrowsePage,
  following: FollowingPage,
  'pull-list': PullListPage,
  arcs: ArcsPage
}

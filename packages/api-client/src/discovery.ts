import type { WorkSummary } from './index.js'

export type DiscoveryShelfId = 'deals-digital' | 'deals-print' | 'free' | 'popular'

export interface HomeLayout {
  /** Every row id in the order shown; personal shelves are "shelf:<id>". */
  order: string[]
  hidden: string[]
}

export interface HomeRowData {
  id: string
  /** The book in "Because you read …", or a shelf's name. */
  about: string | null
  link: { shelfId?: string } | null
  works: WorkSummary[]
}

export interface HomeData {
  layout: HomeLayout
  /** Names of the person's shelves, by row id ("shelf:<id>"). */
  shelfNames: Record<string, string>
  rows: HomeRowData[]
  /** Whether the shop rows show for this person, and how many sources fill each. */
  discovery: { enabled: boolean; sources: Partial<Record<DiscoveryShelfId, number>> }
}

export interface Money {
  amount: number
  currency: string
}

export interface DiscoveryOffer {
  key: string
  id: string
  title: string
  authors: string[]
  format: 'ebook' | 'audiobook' | 'print' | 'comic'
  url: string
  coverUrl?: string
  store: string
  source: string
  price?: Money
  listPrice?: Money
  wasPrice?: Money
  discountPercent: number | null
  endsAt?: string
  condition?: string
  summary?: string
  download?: { url: string; type: 'epub' | 'pdf' | 'zip-mp3'; size?: number }
  ownedWorkId: string | null
}

export interface DiscoveryShelfData {
  shelf: DiscoveryShelfId
  items: DiscoveryOffer[]
  problems: { source: string; error: string }[]
  pending: boolean
}

export interface DiscoverySettings {
  country: string
  minDiscount: number
  enabled: boolean
  sources?: Partial<Record<DiscoveryShelfId, { id: string; name: string }[]>>
}

/** A plugin that fills shop or free-book rows, as the admin page shows it. */
export interface DiscoverySource {
  id: string
  name: string
  description: string
  homepage: string | null
  shelves: DiscoveryShelfId[]
  enabled: boolean
  settingsSchema: { type: 'object'; properties: Record<string, { type: 'string' | 'number' | 'boolean'; title?: string; secret?: boolean; default?: unknown }> }
  /** Secret values come back masked; sending the mask back keeps them. */
  settings: Record<string, unknown>
}

/**
 * Extension point "discovery": books from outside the library for the home page, such as
 * deals in shops and free books that can be downloaded.
 */

/** The home page rows a discovery plugin can fill. */
export const DISCOVERY_SHELVES = ['deals-digital', 'deals-print', 'free', 'popular'] as const
export type DiscoveryShelf = (typeof DISCOVERY_SHELVES)[number]

export type DiscoveryFormat = 'ebook' | 'audiobook' | 'print' | 'comic'

export interface Money {
  amount: number
  /** ISO 4217 code, such as USD. */
  currency: string
}

/** One book a discovery plugin offers. */
export interface DiscoveryItem {
  /** Stable within the plugin, such as the shop's own id for the book. */
  id: string
  title: string
  authors: string[]
  format: DiscoveryFormat
  /** Where to see or buy it: the shop's or site's own page. */
  url: string
  coverUrl?: string
  /** Name of the shop or site, as shown on the card. */
  store: string
  /** What it costs now. Absent or 0 means free, but on the popular row, where absent says nothing. */
  price?: Money
  /** The normal price, when the shop says what it was before the deal. */
  listPrice?: Money
  /** When the deal ends, as an ISO date, if known. */
  endsAt?: string
  language?: string
  /** Free books only: a direct link to the file, which the server may download into the library. */
  download?: { url: string; type: 'epub' | 'pdf' | 'zip-mp3'; size?: number }
  /** Print only: new or used, as the shop says. */
  condition?: string
  summary?: string
  /** The shop marks it as for adults only; it is not shown to people with an age limit. */
  adult?: boolean
}

export interface DiscoveryQuery {
  shelf: DiscoveryShelf
  /** At most this many items. */
  limit: number
  /** Two-letter country code for shop prices, such as US. */
  country: string
  /** Languages the readers use (ISO 639-1), most used first. */
  languages: string[]
  /** Authors in the library, most read first, for plugins that look up deals by author. */
  authors: string[]
}

export interface DiscoveryProvider {
  items(query: DiscoveryQuery): Promise<DiscoveryItem[]>
  /** Checks the settings work; the admin page calls it. */
  test?(): Promise<{ ok: boolean; message?: string }>
}

/**
 * A stand-in Kobo e-reader for round-trip tests. There is no emulator for the Kobo's reading
 * software, so this replays the requests a Kobo makes against its api_endpoint, in the same
 * order and shape, over real HTTP: start-up resources, device sign-in, library sync with the
 * sync token and continuation header, book and cover downloads, and reading state.
 */

export interface KoboEntitlement {
  id: string
  title: string
  downloadUrls: { Format: string; Url: string; Size: number }[]
  coverImageId: string
  readingState?: KoboState
}

export interface KoboState {
  EntitlementId: string
  StatusInfo: { Status: string; LastModified: string; TimesStartedReading?: number }
  CurrentBookmark: { ProgressPercent?: number; LastModified: string; Location?: { Value: string; Type: string; Source: string } }
  [key: string]: unknown
}

interface SyncEntry {
  BookEntitlement: { Id: string; IsRemoved?: boolean }
  BookMetadata?: { Title: string; DownloadUrls: KoboEntitlement['downloadUrls']; CoverImageId: string }
  ReadingState?: KoboState
}

const KOBO_UA = 'Mozilla/5.0 (Linux; U; Android 2.0; en-us;) AppleWebKit/538.1 (KHTML, like Gecko) Version/4.0 Mobile Safari/538.1 (Kobo Touch 0387/4.41.23145)'

export class KoboDevice {
  resources: Record<string, string> = {}
  syncToken: string | null = null
  accessToken = ''
  /** The books on the device, by entitlement id. */
  library = new Map<string, KoboEntitlement>()
  /** Every sync response item, for checks on the raw protocol. */
  log: Record<string, unknown>[] = []
  readonly deviceId = 'b1b110a0b1b110a0b1b110a0b1b110a0b1b110a0'

  constructor(readonly apiEndpoint: string) {}

  private async call(url: string, init: RequestInit = {}) {
    const headers = new Headers(init.headers)
    headers.set('User-Agent', KOBO_UA)
    headers.set('Accept', 'application/json')
    headers.set('Accept-Encoding', 'gzip, deflate')
    if (this.accessToken) headers.set('Authorization', `Bearer ${this.accessToken}`)
    if (init.body) headers.set('Content-Type', 'application/json; charset=utf-8')
    const res = await fetch(url, { ...init, headers, redirect: 'manual' })
    return res
  }

  private async json<T>(url: string, init: RequestInit = {}): Promise<{ res: Response; body: T }> {
    const res = await this.call(url, init)
    const text = await res.text()
    if (!res.ok) throw new Error(`${init.method ?? 'GET'} ${url} answered ${res.status}: ${text.slice(0, 300)}`)
    return { res, body: JSON.parse(text) as T }
  }

  /** What a Kobo does when it starts up or is signed in. */
  async start() {
    const auth = await this.json<{ AccessToken: string }>(`${this.apiEndpoint}/v1/auth/device`, {
      method: 'POST',
      body: JSON.stringify({ AffiliateName: 'Kobo', AppVersion: '4.41.23145', ClientKey: 'a2Vh', DeviceId: this.deviceId, PlatformId: '00000000-0000-0000-0000-000000000387', SerialNumber: 'N000000000000', UserKey: 'roundtrip' })
    })
    this.accessToken = auth.body.AccessToken
    const init = await this.json<{ Resources: Record<string, string> }>(`${this.apiEndpoint}/v1/initialization`)
    this.resources = init.body.Resources
    return this.resources
  }

  /** One library sync, following x-kobo-sync: continue until the server says it's done. */
  async sync(maxRounds = 20) {
    const items: Record<string, unknown>[] = []
    for (let round = 0; round < maxRounds; round++) {
      const headers: Record<string, string> = {}
      if (this.syncToken) headers['x-kobo-synctoken'] = this.syncToken
      const { res, body } = await this.json<Record<string, unknown>[]>(this.resources.library_sync, { headers })
      if (!Array.isArray(body)) throw new Error('The library sync did not answer with a list')
      const token = res.headers.get('x-kobo-synctoken')
      if (token) this.syncToken = token
      for (const item of body) this.apply(item)
      items.push(...body)
      if (res.headers.get('x-kobo-sync') !== 'continue') return items
    }
    throw new Error(`The library sync was still continuing after ${maxRounds} rounds`)
  }

  private apply(item: Record<string, unknown>) {
    this.log.push(item)
    const entry = (item.NewEntitlement ?? item.ChangedEntitlement) as SyncEntry | undefined
    if (entry) {
      const ent = entry.BookEntitlement
      if (ent.IsRemoved) {
        this.library.delete(ent.Id)
        return
      }
      const meta = entry.BookMetadata
      const previous = this.library.get(ent.Id)
      this.library.set(ent.Id, {
        id: ent.Id,
        title: meta?.Title ?? previous?.title ?? '',
        downloadUrls: meta?.DownloadUrls ?? previous?.downloadUrls ?? [],
        coverImageId: meta?.CoverImageId ?? previous?.coverImageId ?? ent.Id,
        readingState: entry.ReadingState ?? previous?.readingState
      })
      return
    }
    const changed = item.ChangedReadingState as { ReadingState: KoboState } | undefined
    if (changed) {
      const book = this.library.get(changed.ReadingState.EntitlementId)
      if (book) book.readingState = changed.ReadingState
    }
  }

  byTitle(title: string) {
    const book = [...this.library.values()].find((b) => b.title === title)
    if (!book) throw new Error(`The Kobo has no book called ${title}`)
    return book
  }

  /** Downloads a book the way the Kobo does: KEPUB when offered, else EPUB. */
  async download(book: KoboEntitlement) {
    const link = book.downloadUrls.find((d) => d.Format === 'KEPUB') ?? book.downloadUrls.find((d) => d.Format.startsWith('EPUB'))
    if (!link) throw new Error(`No download for ${book.title}`)
    const res = await this.call(link.Url)
    if (!res.ok) throw new Error(`Downloading ${book.title} answered ${res.status}`)
    return { format: link.Format, bytes: new Uint8Array(await res.arrayBuffer()), contentType: res.headers.get('content-type'), disposition: res.headers.get('content-disposition') }
  }

  /** Fetches a cover through the image template, as the Kobo does for its home screen. */
  async cover(book: KoboEntitlement, width = 355, height = 530) {
    const url = this.resources.image_url_quality_template
      .replace('{ImageId}', encodeURIComponent(book.coverImageId))
      .replace('{Width}', String(width))
      .replace('{Height}', String(height))
      .replace('{Quality}', '85')
      .replace('{IsGreyscale}', 'false')
    const res = await this.call(url)
    return { status: res.status, type: res.headers.get('content-type'), bytes: new Uint8Array(await res.arrayBuffer()) }
  }

  async getState(book: KoboEntitlement) {
    return (await this.json<KoboState[]>(`${this.apiEndpoint}/v1/library/${book.id}/state`)).body[0]
  }

  /** Saves where the reader is, as the Kobo does on closing a book or going to sleep. */
  async putState(book: KoboEntitlement, percent: number, location: { Value: string; Source: string }, status = 'Reading') {
    const now = new Date().toISOString().replace(/\.\d{3}Z$/, 'Z')
    const body = {
      ReadingStates: [
        {
          EntitlementId: book.id,
          LastModified: now,
          PriorityTimestamp: now,
          CurrentBookmark: { LastModified: now, ProgressPercent: percent, ContentSourceProgressPercent: percent, Location: { Value: location.Value, Type: 'KoboSpan', Source: location.Source } },
          Statistics: { LastModified: now, SpentReadingMinutes: 12, RemainingTimeMinutes: 30 },
          StatusInfo: { LastModified: now, Status: status, TimesStartedReading: 1 }
        }
      ]
    }
    return (await this.json<{ RequestResult: string; UpdateResults: Record<string, unknown>[] }>(`${this.apiEndpoint}/v1/library/${book.id}/state`, { method: 'PUT', body: JSON.stringify(body) })).body
  }

  /** Removes a book from the Kobo. */
  async remove(book: KoboEntitlement) {
    const res = await this.call(`${this.apiEndpoint}/v1/library/${book.id}`, { method: 'DELETE' })
    if (res.status >= 300) throw new Error(`Removing ${book.title} answered ${res.status}`)
    this.library.delete(book.id)
  }
}

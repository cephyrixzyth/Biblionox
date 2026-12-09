export interface About {
  name: string
  license: string
  source: string | null
}

export interface Health {
  status: 'ok' | 'error'
  database: string
}

export interface SessionUser {
  id: string
  username: string
  role: string
}

export interface LibrarySummary {
  id: string
  name: string
  type: string
}

export interface Contribution {
  id: string
  name: string
  role: string
}

export interface FileInfo {
  id: string
  name: string
  format: string
  mime: string
  size: number | null
  trackIndex: number | null
  durationSec: number | null
  chapters: { title: string; start: number; end: number }[] | null
  url: string
}

export interface HoldingInfo {
  id: string
  kind: 'local' | 'store' | 'physical'
  libraryId: string | null
  store: string | null
  room: string | null
  shelf: string | null
  files?: FileInfo[]
}

export interface EditionInfo {
  id: string
  format: 'ebook' | 'audiobook' | 'comic' | 'physical'
  language: string | null
  publisher: string | null
  releaseDate: string | null
  isbn: string | null
  durationSec: number | null
  contributors: Contribution[]
  holdings: HoldingInfo[]
}

export interface ProgressInfo {
  fraction: number
  positionSec: number | null
  locator: string | null
  finished: boolean
  device: string | null
  at: string
}

export interface WorkSummary {
  id: string
  title: string
  subtitle: string | null
  sortTitle: string | null
  language: string | null
  contributors: Contribution[]
  series: { id: string; name: string; position: string | null }[]
  formats: string[]
  progress?: Record<string, ProgressInfo>
  addedAt: string
}

export interface WorkDetail extends WorkSummary {
  description: string | null
  editions: EditionInfo[]
}

export interface ProgressUpdate {
  holdingId: string
  fraction: number
  positionSec?: number
  locator?: string
  finished?: boolean
  device?: string
}

export interface Annotation {
  id: string
  workId: string
  holdingId: string | null
  /** EPUB CFI, or "page:<n>" for PDFs and comics. */
  locator: string
  kind: 'highlight' | 'note' | 'bookmark'
  text: string | null
  note: string | null
  color: string | null
  createdAt: string
  updatedAt: string
}

export type AnnotationInput = Pick<Annotation, 'workId' | 'locator' | 'kind'> & Partial<Pick<Annotation, 'holdingId' | 'text' | 'note' | 'color'>>

export class ApiError extends Error {
  constructor(
    readonly status: number,
    message: string
  ) {
    super(message)
  }
}

/** Typed client shared by the web and mobile apps. */
export class BiblionoxClient {
  constructor(
    private readonly baseUrl: string,
    private token?: string,
    private readonly fetchImpl: typeof fetch = (...args) => fetch(...args)
  ) {}

  setToken(token: string | undefined) {
    this.token = token
  }

  private async request<T>(method: string, path: string, body?: unknown): Promise<T> {
    const headers: Record<string, string> = {}
    if (this.token) headers.Authorization = `Bearer ${this.token}`
    if (body !== undefined) headers['Content-Type'] = 'application/json'
    const res = await this.fetchImpl(new URL(path, this.baseUrl), { method, headers, body: body === undefined ? undefined : JSON.stringify(body) })
    if (!res.ok) {
      let message = `${method} ${path} failed with ${res.status}`
      try {
        const data = (await res.json()) as { error?: string }
        if (data.error) message = data.error
      } catch {
        /* not JSON */
      }
      throw new ApiError(res.status, message)
    }
    if (res.status === 204) return undefined as T
    return (await res.json()) as T
  }

  health(): Promise<Health> {
    return this.request('GET', '/healthz')
  }

  about(): Promise<About> {
    return this.request('GET', '/api/v2/about')
  }

  login(username: string, password: string): Promise<{ token: string; user: SessionUser }> {
    return this.request('POST', '/api/v2/login', { username, password })
  }

  me(): Promise<SessionUser> {
    return this.request('GET', '/api/v2/me')
  }

  libraries(): Promise<{ libraries: LibrarySummary[] }> {
    return this.request('GET', '/api/v2/libraries')
  }

  works(params: { libraryId?: string; q?: string; sort?: 'title' | 'added'; limit?: number; offset?: number } = {}): Promise<{ total: number; works: WorkSummary[] }> {
    const qs = new URLSearchParams(Object.entries(params).filter(([, v]) => v !== undefined && v !== '').map(([k, v]) => [k, String(v)]))
    return this.request('GET', `/api/v2/works${qs.size ? `?${qs}` : ''}`)
  }

  work(id: string): Promise<WorkDetail> {
    return this.request('GET', `/api/v2/works/${encodeURIComponent(id)}`)
  }

  continueList(): Promise<{ works: WorkSummary[] }> {
    return this.request('GET', '/api/v2/continue')
  }

  saveProgress(update: ProgressUpdate): Promise<{ at: string; fraction: number }> {
    return this.request('POST', '/api/v2/progress', update)
  }

  annotations(workId: string): Promise<{ annotations: Annotation[] }> {
    return this.request('GET', `/api/v2/annotations?workId=${encodeURIComponent(workId)}`)
  }

  addAnnotation(input: AnnotationInput): Promise<Annotation> {
    return this.request('POST', '/api/v2/annotations', input)
  }

  updateAnnotation(id: string, patch: Partial<Pick<Annotation, 'note' | 'color'>>): Promise<Annotation> {
    return this.request('PATCH', `/api/v2/annotations/${encodeURIComponent(id)}`, patch)
  }

  async deleteAnnotation(id: string): Promise<void> {
    await this.request('DELETE', `/api/v2/annotations/${encodeURIComponent(id)}`)
  }

  /** A URL a media element can load directly; the token rides along as a query parameter. */
  fileUrl(file: Pick<FileInfo, 'url'>): string {
    const url = new URL(file.url, this.baseUrl)
    if (this.token) url.searchParams.set('token', this.token)
    return url.toString()
  }
}

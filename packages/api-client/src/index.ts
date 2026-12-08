export interface About {
  name: string
  license: string
  source: string | null
}

export interface Health {
  status: 'ok' | 'error'
  database: string
}

/** Minimal typed client shared by the web and mobile apps. */
export class BiblionoxClient {
  constructor(
    private readonly baseUrl: string,
    private readonly token?: string,
    private readonly fetchImpl: typeof fetch = fetch
  ) {}

  private async get<T>(path: string): Promise<T> {
    const res = await this.fetchImpl(new URL(path, this.baseUrl), {
      headers: this.token ? { Authorization: `Bearer ${this.token}` } : {}
    })
    if (!res.ok) throw new Error(`GET ${path} failed with ${res.status}`)
    return (await res.json()) as T
  }

  health(): Promise<Health> {
    return this.get('/healthz')
  }

  about(): Promise<About> {
    return this.get('/api/v2/about')
  }
}

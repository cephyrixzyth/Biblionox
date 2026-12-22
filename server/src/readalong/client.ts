import type { AlignJobStatus, AlignRequest, AlignResult } from '@biblionox/sdk'

/** Every call is a short question or answer; a service that stops answering must not hold a job forever. */
const CALL_TIMEOUT_MS = 120_000

/** Talks to the alignment service over its small HTTP contract. */
export class AlignerClient {
  constructor(
    readonly baseUrl: string,
    private readonly token?: string,
    private readonly fetchImpl: typeof fetch = (...a) => fetch(...a)
  ) {}

  /** From ALIGNER_URL and ALIGNER_TOKEN; null when read-along isn't set up. */
  static fromEnv(env = process.env): AlignerClient | null {
    return env.ALIGNER_URL ? new AlignerClient(env.ALIGNER_URL, env.ALIGNER_TOKEN || undefined) : null
  }

  private async call<T>(method: string, path: string, body?: unknown, allow404 = false): Promise<T | null> {
    const headers: Record<string, string> = {}
    if (this.token) headers.Authorization = `Bearer ${this.token}`
    if (body !== undefined) headers['Content-Type'] = 'application/json'
    const res = await this.fetchImpl(new URL(path, this.baseUrl), { method, headers, body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(CALL_TIMEOUT_MS) })
    if (res.status === 404 && allow404) return null
    if (!res.ok) {
      let message = `Alignment service: ${method} ${path} failed with ${res.status}`
      try {
        const data = (await res.json()) as { error?: string }
        if (data.error) message = `Alignment service: ${data.error}`
      } catch {
        /* not JSON */
      }
      throw new Error(message)
    }
    return (await res.json()) as T
  }

  async health(): Promise<{ status: string; version: string | null; busy: boolean }> {
    return (await this.call('GET', '/health'))!
  }

  async submit(req: AlignRequest): Promise<AlignJobStatus> {
    return (await this.call<AlignJobStatus>('POST', '/jobs', req))!
  }

  /** null when the service doesn't know the job (for example after it restarted). */
  status(id: string): Promise<AlignJobStatus | null> {
    return this.call<AlignJobStatus>('GET', `/jobs/${encodeURIComponent(id)}`, undefined, true)
  }

  async result(id: string): Promise<AlignResult> {
    return (await this.call<AlignResult>('GET', `/jobs/${encodeURIComponent(id)}/result`))!
  }

  async cancel(id: string): Promise<void> {
    await this.call('POST', `/jobs/${encodeURIComponent(id)}/cancel`, undefined, true).catch(() => undefined)
  }

  /** Frees the service's working files for a job. */
  async remove(id: string): Promise<void> {
    await this.call('DELETE', `/jobs/${encodeURIComponent(id)}`, undefined, true)
  }
}

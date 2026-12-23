import type { SignInStep, TrackerState, TrackerStatus } from '@biblionox/sdk'
import { USER_AGENT } from './meta-util.js'

/** Posts a GraphQL query and returns its data, turning GraphQL errors into exceptions. */
export async function graphql<T>(url: string, query: string, variables: Record<string, unknown>, headers: Record<string, string>, what: string): Promise<T> {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json', 'User-Agent': USER_AGENT, ...headers },
    body: JSON.stringify({ query, variables }),
    signal: AbortSignal.timeout(20_000)
  })
  if (res.status === 401 || res.status === 403) throw new Error(`${what} refused the sign-in (${res.status}). Link the account again.`)
  if (res.status === 429) throw new Error(`${what} asked us to slow down; the next sync will try again`)
  const body = (await res.json().catch(() => ({}))) as { data?: T; errors?: { message: string }[] }
  if (body.errors?.length) {
    const msg = body.errors[0].message
    if (/invalid token|jwt|unauthor|authentication/i.test(msg)) throw new Error(`${what} refused the sign-in (${msg}). Link the account again.`)
    throw new Error(`${what}: ${msg}`)
  }
  if (!res.ok || !body.data) throw new Error(`${what} answered ${res.status}`)
  return body.data
}

/** YYYY-MM-DD from an ISO date, or undefined. */
export const day = (iso?: string | null) => (iso ? iso.slice(0, 10) : undefined)

export const fuzzyDate = (iso?: string) => {
  if (!iso) return undefined
  const [y, m, d] = iso.slice(0, 10).split('-').map(Number)
  return { year: y, month: m, day: d }
}

export const fromFuzzy = (d?: { year?: number | null; month?: number | null; day?: number | null } | null) =>
  d?.year ? `${d.year}-${String(d.month ?? 1).padStart(2, '0')}-${String(d.day ?? 1).padStart(2, '0')}` : undefined

/** A token typed or pasted, from a bare token or from the address of the page the service showed. */
export function tokenFrom(input: { pastedUrl?: string; token?: string }): string | undefined {
  const raw = (input.token ?? input.pastedUrl ?? '').trim()
  if (!raw) return undefined
  const m = /[#&?]access_token=([^&\s]+)/.exec(raw)
  if (m) return decodeURIComponent(m[1])
  return raw.replace(/^Bearer\s+/i, '')
}

export const done = (credentials: Record<string, unknown>, name?: string): SignInStep => ({ kind: 'done', credentials, account: { name } })

/** Fills in a status from progress, for services that need one. */
export function statusOf(state: TrackerState): TrackerStatus | undefined {
  if (state.status) return state.status
  if ((state.progress ?? 0) >= 0.999) return 'finished'
  if ((state.progress ?? 0) > 0 || (state.chapters ?? 0) > 0) return 'reading'
  return undefined
}

export const notSupported = (what: string) => async () => {
  throw new Error(`This service doesn't support ${what}`)
}

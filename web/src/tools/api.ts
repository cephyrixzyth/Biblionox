/** Small fetch helper for the library tools pages. Uses the signed-in session's token. */
import { currentLocale } from '../i18n'

const TOKEN_KEY = 'biblionox.token'

export class ToolsError extends Error {
  constructor(
    message: string,
    readonly status: number
  ) {
    super(message)
  }
}

export const signedIn = () => !!localStorage.getItem(TOKEN_KEY)

function headers(extra: Record<string, string> = {}) {
  const token = localStorage.getItem(TOKEN_KEY)
  return { 'Accept-Language': currentLocale(), ...(token ? { Authorization: `Bearer ${token}` } : {}), ...extra }
}

/** Sent when the server says the saved session is no longer valid; the app then shows the sign-in screen. */
export const SIGNED_OUT_EVENT = 'biblionox:signed-out'

async function fail(res: Response): Promise<never> {
  if (res.status === 401 && /bearer/i.test(res.headers.get('www-authenticate') ?? '')) window.dispatchEvent(new Event(SIGNED_OUT_EVENT))
  let message = `Request failed (${res.status})`
  try {
    const body = (await res.json()) as { error?: string }
    if (body.error) message = body.error
  } catch {
    // Not JSON; keep the generic message.
  }
  throw new ToolsError(message, res.status)
}

export async function api<T>(path: string, method = 'GET', body?: unknown, signal?: AbortSignal): Promise<T> {
  const res = await fetch(`/api/v2${path}`, {
    method,
    headers: headers(body === undefined ? {} : { 'Content-Type': 'application/json' }),
    body: body === undefined ? undefined : JSON.stringify(body),
    signal
  })
  if (!res.ok) await fail(res)
  return (res.status === 204 ? undefined : await res.json()) as T
}

/** Fetches something that is text, such as a drawing. */
export async function apiText(path: string): Promise<string> {
  const res = await fetch(`/api/v2${path}`, { headers: headers() })
  if (!res.ok) await fail(res)
  return res.text()
}

/** Fetches a picture that needs the person's sign-in, as an address an <img> can show. */
export async function apiPicture(path: string): Promise<string> {
  const res = await fetch(`/api/v2${path}`, { headers: headers() })
  if (!res.ok) await fail(res)
  return URL.createObjectURL(await res.blob())
}

/** Sends a file as the request body. */
export async function upload<T>(path: string, file: Blob): Promise<T> {
  const res = await fetch(`/api/v2${path}`, { method: 'POST', headers: headers({ 'Content-Type': 'application/octet-stream' }), body: file })
  if (!res.ok) await fail(res)
  return (await res.json()) as T
}

/** Sends one part of a file. Gives back the status too: the caller decides how to go on after a refusal. */
export async function sendPart(path: string, part: Blob, signal?: AbortSignal): Promise<{ status: number; body: { received?: number; error?: string } }> {
  const res = await fetch(`/api/v2${path}`, { method: 'PUT', headers: headers({ 'Content-Type': 'application/octet-stream' }), body: part, signal })
  if (res.status === 401) await fail(res)
  return { status: res.status, body: await res.json().catch(() => ({})) }
}

/** Fetches a file and hands it to the browser as a download. */
/** The answer itself, for something big that is passed on as it arrives. */
export async function apiResponse(path: string): Promise<Response> {
  const res = await fetch(`/api/v2${path}`, { headers: headers() })
  if (!res.ok) await fail(res)
  return res
}

export async function download(path: string, name: string) {
  const res = await apiResponse(path)
  const url = URL.createObjectURL(await res.blob())
  const a = document.createElement('a')
  a.href = url
  a.download = name
  a.click()
  setTimeout(() => URL.revokeObjectURL(url), 10_000)
}

/** Opens server-made HTML (such as a label sheet) in a new tab and offers to print it. */
export async function openHtml(path: string, body: unknown) {
  const res = await fetch(`/api/v2${path}`, { method: 'POST', headers: headers({ 'Content-Type': 'application/json' }), body: JSON.stringify(body) })
  if (!res.ok) await fail(res)
  const url = URL.createObjectURL(new Blob([await res.text()], { type: 'text/html' }))
  // The sheet carries no script of its own (the app's content policy would stop it), so the
  // print box is opened from here.
  const sheet = window.open(url, '_blank')
  sheet?.addEventListener('load', () => sheet.print())
  setTimeout(() => URL.revokeObjectURL(url), 60_000)
}

/** Polls a job until it finishes. */
export async function waitForJob<S = Record<string, unknown>>(jobId: string, timeoutMs = 10 * 60_000) {
  const until = Date.now() + timeoutMs
  for (;;) {
    const job = await api<{ status: string; error: string | null; state: S }>(`/jobs/${jobId}`)
    if (['done', 'failed', 'cancelled'].includes(job.status)) return job
    if (Date.now() > until) return job
    await new Promise((r) => setTimeout(r, 750))
  }
}

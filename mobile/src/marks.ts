import { worthRetrying, type Annotation, type AnnotationInput, type BiblionoxClient } from '@biblionox/api-client'
import { kv } from './storage'

/**
 * Highlights, notes, bookmarks and drawings made in the phone's reader. Each is sent to the
 * server at once; when that can't be done (no signal, server away) it waits on the phone and
 * goes out later, in the order it was made. The last list the server gave for a book is kept
 * too, so a book read offline still shows its marks.
 */

type Patch = Partial<Pick<Annotation, 'note' | 'color' | 'data'>>
type Keyed = AnnotationInput & { externalKey: string }
type Waiting = { op: 'put'; input: Keyed; at: string } | { op: 'patch'; id: string; workId: string; patch: Patch } | { op: 'delete'; id: string; workId: string }

const QUEUE = 'marks.queue'
const CACHE = 'marks.cache.'
const LOCAL = 'local:'

const readQueue = () => kv.get<Waiting[]>(QUEUE, [])
const writeQueue = (q: Waiting[]) => kv.set(QUEUE, q)
const same = (a: Waiting, b: Waiting) => JSON.stringify(a) === JSON.stringify(b)

/** Marks that reached the server after waiting: the id the screen still holds, and the server's. */
const sent = new Map<string, string>()

export const isWaiting = (a: Annotation) => a.id.startsWith(LOCAL)
export const pendingMarks = () => readQueue().length

/** A key of its own for each mark, so sending one twice after a lost answer still leaves one. */
const newKey = () => `phone:${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`

function asAnnotation(w: Extract<Waiting, { op: 'put' }>): Annotation {
  const i = w.input
  return { id: LOCAL + i.externalKey, workId: i.workId, holdingId: i.holdingId ?? null, locator: i.locator, kind: i.kind, text: i.text ?? null, note: i.note ?? null, color: i.color ?? null, data: i.data ?? null, createdAt: w.at, updatedAt: w.at }
}

/** A page of a copy has one drawing: a newer one stands in for the one the server gave. */
const replaces = (put: Annotation, a: Annotation) => put.kind === 'drawing' && a.kind === 'drawing' && a.holdingId === put.holdingId && a.locator === put.locator

let flushing: Promise<void> = Promise.resolve()

/** Sends what is waiting, oldest first, stopping at the first one that still can't go. */
export function flushMarks(client: BiblionoxClient): Promise<void> {
  flushing = flushing.then(async () => {
    const queue = readQueue()
    const done: Waiting[] = []
    for (const w of queue) {
      try {
        if (w.op === 'put') sent.set(LOCAL + w.input.externalKey, (await client.addAnnotation(w.input)).id)
        else if (w.op === 'patch') await client.updateAnnotation(w.id, w.patch)
        else await client.deleteAnnotation(w.id)
      } catch (e) {
        // No connection, signed out or a busy server: this and everything after it wait their turn.
        if (worthRetrying(e)) break
        // Refused for good (the book is gone, say): nothing more to send.
      }
      done.push(w)
    }
    // Marks made while these were being sent stay in the queue.
    if (done.length) writeQueue(readQueue().filter((w) => !done.some((d) => same(d, w))))
  })
  return flushing
}

/** A book's marks: the server's list, or the last one it gave, with what is still waiting on top. */
export async function listMarks(client: BiblionoxClient, workId: string): Promise<Annotation[]> {
  await flushMarks(client)
  try {
    kv.set(CACHE + workId, (await client.annotations(workId)).annotations)
  } catch (e) {
    if (!worthRetrying(e)) throw e
  }
  return keptMarks(workId)
}

/** A book's marks as this phone last had them, without asking the server. */
export function keptMarks(workId: string): Annotation[] {
  let list = kv.get<Annotation[]>(CACHE + workId, [])
  for (const w of readQueue()) {
    if (w.op === 'put' && w.input.workId === workId) {
      const a = asAnnotation(w)
      list = [...list.filter((x) => x.id !== a.id && !replaces(a, x)), a]
    } else if (w.op === 'patch') list = list.map((x) => (x.id === w.id ? { ...x, ...w.patch } : x))
    else if (w.op === 'delete') list = list.filter((x) => x.id !== w.id)
  }
  return list
}

/** Something else is waiting, or the send failed for now: this one waits too. */
function wait(w: Waiting) {
  const queue = readQueue()
  // A page's drawing saved again replaces the copy that was waiting.
  writeQueue([...(w.op === 'put' ? queue.filter((q) => !(q.op === 'put' && q.input.externalKey === w.input.externalKey)) : queue), w])
}

async function sendOrWait<T>(client: BiblionoxClient, w: Waiting, send: () => Promise<T>): Promise<T | null> {
  await flushMarks(client)
  if (!readQueue().length) {
    try {
      return await send()
    } catch (e) {
      if (!worthRetrying(e)) throw e
    }
  }
  wait(w)
  return null
}

/** Saves a new mark, or a page's drawing again under its own key. Returns it as saved, or as it waits. */
export async function putMark(client: BiblionoxClient, input: AnnotationInput): Promise<Annotation> {
  const w: Waiting = { op: 'put', input: { ...input, externalKey: input.externalKey ?? newKey() }, at: new Date().toISOString() }
  return (await sendOrWait(client, w, () => client.addAnnotation(w.input))) ?? asAnnotation(w)
}

/** The id the server knows a mark by, once it has it. */
const serverId = (id: string) => (id.startsWith(LOCAL) ? (sent.get(id) ?? null) : id)

export async function patchMark(client: BiblionoxClient, a: Annotation, patch: Patch): Promise<void> {
  const queue = readQueue()
  const put = queue.find((q) => q.op === 'put' && LOCAL + q.input.externalKey === a.id)
  // Still waiting to be sent: change what will be sent.
  if (put?.op === 'put') return writeQueue(queue.map((q) => (q === put ? { ...put, input: { ...put.input, ...patch } } : q)))
  const id = serverId(a.id)
  if (id) await sendOrWait(client, { op: 'patch', id, workId: a.workId, patch }, () => client.updateAnnotation(id, patch))
}

export async function removeMark(client: BiblionoxClient, a: Annotation): Promise<void> {
  const queue = readQueue()
  const rest = queue.filter((q) => !(q.op === 'put' && LOCAL + q.input.externalKey === a.id))
  // Never sent: it is simply forgotten.
  if (rest.length !== queue.length) return writeQueue(rest)
  const id = serverId(a.id)
  if (id) await sendOrWait(client, { op: 'delete', id, workId: a.workId }, () => client.deleteAnnotation(id))
}

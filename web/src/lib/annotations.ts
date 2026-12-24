import { ApiError, type Annotation, type AnnotationInput, type BiblionoxClient } from '@biblionox/api-client'

const LOCAL_KEY = 'biblionox.annotations.'

function readLocal(workId: string): Annotation[] {
  try {
    return JSON.parse(localStorage.getItem(LOCAL_KEY + workId) ?? '[]')
  } catch {
    return []
  }
}

function writeLocal(workId: string, list: Annotation[]) {
  localStorage.setItem(LOCAL_KEY + workId, JSON.stringify(list))
}

/** The server has no annotations API (older server) or can't be reached: keep notes in this browser. */
function useLocal(err: unknown) {
  return !(err instanceof ApiError) || err.status === 404 || err.status >= 500
}

/**
 * Highlights, notes and bookmarks for one work. Uses the server when it has the
 * annotations API, and browser storage otherwise, so readers work either way.
 */
export class AnnotationStore {
  private local = false
  constructor(
    private readonly client: BiblionoxClient,
    readonly workId: string
  ) {}

  get isLocal() {
    return this.local
  }

  async list(): Promise<Annotation[]> {
    try {
      const { annotations } = await this.client.annotations(this.workId)
      this.local = false
      // A page's drawing that was kept here and also reached the server (the save was cut off
      // by a reload, say) comes back as the same note; listed twice, its lines showed double.
      const sent = await this.sendWaiting()
      const again = new Set(sent.map((a) => a.id))
      return [...annotations.filter((a) => !again.has(a.id)), ...sent]
    } catch (err) {
      if (!useLocal(err)) throw err
      this.local = true
      return readLocal(this.workId)
    }
  }

  /**
   * Notes made while the server could not be reached were kept in this browser. Once the server
   * answers again they are sent up; before, they stayed in the browser and dropped out of sight.
   * Returns them as they now are: saved on the server, or still waiting here.
   */
  private async sendWaiting(): Promise<Annotation[]> {
    const waiting = readLocal(this.workId)
    if (!waiting.length) return []
    const out: Annotation[] = []
    const left: Annotation[] = []
    for (const a of waiting) {
      try {
        out.push(
          await this.client.addAnnotation({
            workId: this.workId,
            holdingId: a.holdingId ?? undefined,
            locator: a.locator,
            kind: a.kind,
            text: a.text ?? undefined,
            note: a.note ?? undefined,
            color: a.color ?? undefined,
            // A PDF mark's position and a drawing's lines, and the key a page's drawing is saved under.
            data: a.data ?? undefined,
            externalKey: (a as Annotation & { externalKey?: string }).externalKey
          })
        )
      } catch {
        left.push(a)
        out.push(a)
      }
    }
    writeLocal(this.workId, left)
    return out
  }

  /** True for a note that is still only in this browser. */
  private waiting(id: string) {
    return readLocal(this.workId).some((a) => a.id === id)
  }

  async add(input: Omit<AnnotationInput, 'workId'>): Promise<Annotation> {
    const full = { ...input, workId: this.workId }
    if (!this.local) {
      try {
        return await this.client.addAnnotation(full)
      } catch (err) {
        if (!useLocal(err)) throw err
        this.local = true
      }
    }
    const now = new Date().toISOString()
    const kept = readLocal(this.workId) as (Annotation & { externalKey?: string })[]
    // Saving under a key again (a page's drawing) replaces what was kept under it.
    const earlier = full.externalKey ? kept.find((k) => k.externalKey === full.externalKey) : undefined
    const a = {
      id: earlier?.id ?? crypto.randomUUID(),
      holdingId: full.holdingId ?? null,
      text: full.text ?? null,
      note: full.note ?? null,
      color: full.color ?? null,
      data: full.data ?? null,
      externalKey: full.externalKey,
      workId: this.workId,
      locator: full.locator,
      kind: full.kind,
      createdAt: earlier?.createdAt ?? now,
      updatedAt: now
    }
    writeLocal(this.workId, [...kept.filter((k) => k.id !== a.id), a])
    return a
  }

  async update(id: string, patch: Partial<Pick<Annotation, 'note' | 'color' | 'data'>>): Promise<void> {
    if (!this.local && !this.waiting(id)) return void (await this.client.updateAnnotation(id, patch))
    writeLocal(
      this.workId,
      readLocal(this.workId).map((a) => (a.id === id ? { ...a, ...patch, updatedAt: new Date().toISOString() } : a))
    )
  }

  async remove(id: string): Promise<void> {
    if (!this.local && !this.waiting(id)) return void (await this.client.deleteAnnotation(id))
    writeLocal(
      this.workId,
      readLocal(this.workId).filter((a) => a.id !== id)
    )
  }
}

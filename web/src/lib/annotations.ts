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
      return annotations
    } catch (err) {
      if (!useLocal(err)) throw err
      this.local = true
      return readLocal(this.workId)
    }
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
    if (!this.local) return void (await this.client.updateAnnotation(id, patch))
    writeLocal(
      this.workId,
      readLocal(this.workId).map((a) => (a.id === id ? { ...a, ...patch, updatedAt: new Date().toISOString() } : a))
    )
  }

  async remove(id: string): Promise<void> {
    if (!this.local) return void (await this.client.deleteAnnotation(id))
    writeLocal(
      this.workId,
      readLocal(this.workId).filter((a) => a.id !== id)
    )
  }
}

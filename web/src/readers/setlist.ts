import { useEffect, useState } from 'react'
import { ot } from '../lib/orderText'
import { api } from '../tools/api'

export interface Piece {
  workId: string
  holdingId: string
  title: string
}

/** Where a piece stands in the setlist it was opened from, and what comes before and after it. */
export function useSetlist(shelfId: string | undefined, workId: string): { prev: Piece | null; next: Piece | null; status: string | null } {
  const [pieces, setPieces] = useState<Piece[]>([])
  useEffect(() => {
    if (!shelfId) return
    let gone = false
    // Without it, offline say, the piece still opens by itself.
    api<{ pieces: Piece[] }>(`/shelves/${encodeURIComponent(shelfId)}/setlist`).then((r) => !gone && setPieces(r.pieces), () => undefined)
    return () => {
      gone = true
    }
  }, [shelfId])
  const at = pieces.findIndex((p) => p.workId === workId)
  if (at < 0) return { prev: null, next: null, status: null }
  const next = pieces[at + 1] ?? null
  return { prev: pieces[at - 1] ?? null, next, status: ot(next ? 'setlist.place' : 'setlist.last', { n: at + 1, total: pieces.length, title: next?.title ?? '' }) }
}

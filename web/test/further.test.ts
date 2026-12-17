import type { WorkDetail } from '@biblionox/api-client'
import { describe, expect, it } from 'vitest'
import { furtherElsewhere } from '../src/lib/further'

const place = (fraction: number, finished = false) => ({ fraction, positionSec: null, locator: null, finished, device: 'Phone', at: '2026-12-17T08:00:00Z' })
const work = (progress: WorkDetail['progress']) =>
  ({
    editions: [
      { format: 'ebook', holdings: [{ id: 'e' }] },
      { format: 'audiobook', holdings: [{ id: 'a' }, { id: 'a2' }] },
      { format: 'physical', holdings: [{ id: 'p' }] }
    ],
    progress
  }) as unknown as WorkDetail

describe('a place further on elsewhere', () => {
  it('offers the furthest other copy, not small moves or finished ones', () => {
    expect(furtherElsewhere(work({ e: place(0.2), a: place(0.5), a2: place(0.6) }), 'e', 0.2)).toMatchObject({ holdingId: 'a2', format: 'audiobook', fraction: 0.6 })
    expect(furtherElsewhere(work({ e: place(0.2), a: place(0.21) }), 'e', 0.2)).toBeNull()
    expect(furtherElsewhere(work({ a: place(0.9, true) }), 'e', 0.1)).toBeNull()
    expect(furtherElsewhere(work({ p: place(0.9) }), 'e', 0.1)).toBeNull()
    expect(furtherElsewhere(work(undefined), 'e', 0)).toBeNull()
  })
})

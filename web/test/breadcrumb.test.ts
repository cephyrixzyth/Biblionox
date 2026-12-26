import type { LibrarySummary } from '@biblionox/api-client'
import { describe, expect, it } from 'vitest'
import { trail } from '../src/components/Breadcrumb'
import { parseRoute } from '../src/router'

const libraries = [{ id: 'l1', name: 'Novels' }] as LibrarySummary[]
const names = (hash: string, title: string | null = null) => trail(parseRoute(hash), libraries, title).map((c) => c.label)

describe('the trail in the top bar', () => {
  it('names the menu section and the page', () => {
    expect(names('#/')).toEqual(['Home'])
    expect(names('#/shelves')).toEqual(['Browse', 'Shelves'])
    expect(names('#/library/l1')).toEqual(['Library', 'Novels'])
  })

  it('names what is open, and links back to the page it is on', () => {
    const crumbs = trail(parseRoute('#/work/w1'), libraries, 'The Night Garden')
    expect(crumbs.map((c) => c.label)).toEqual(['Library', 'The Night Garden'])
    expect(crumbs[0].href).toBe('#/library')
    expect(names('#/year/2026')).toEqual(['Your reading', 'Stats', '2026'])
  })

  it('is empty for an address that leads nowhere', () => {
    expect(names('#/nowhere-at-all')).toEqual([])
  })
})

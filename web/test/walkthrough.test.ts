import { afterEach, describe, expect, it } from 'vitest'
import { claimTour, endTour, goToStep, offerTour, startTour, tourState } from '../src/tour/state'
import { partsFor, placeCard, stepsFor, unseenParts } from '../src/tour/steps'

afterEach(endTour)

describe('walkthrough', () => {
  it('offers each person the parts they have not seen', () => {
    expect(unseenParts('user', {})).toEqual(['user'])
    expect(unseenParts('admin', {})).toEqual(['admin', 'user'])
    // Someone made an admin later is offered the server part.
    expect(unseenParts('admin', { user: 1 })).toEqual(['admin'])
    expect(unseenParts('admin', { user: 1, admin: 1 })).toEqual([])
    // Turned off by the server owner, or a server too old to remember: never offered.
    expect(unseenParts('user', null)).toEqual([])
    expect(unseenParts('user', undefined)).toEqual([])
  })

  it('shows admins the server steps first, and other people none of them', () => {
    expect(partsFor('user')).toEqual(['user'])
    expect(stepsFor(['user']).every((s) => s.part === 'user')).toBe(true)
    const all = stepsFor(['admin', 'user'])
    expect(all[0].part).toBe('admin')
    expect(all.at(-1)!.part).toBe('user')
    expect(new Set(all.map((s) => s.id)).size).toBe(all.length)
  })

  it('moves through the steps and ends after the last', () => {
    offerTour(['user'])
    expect(tourState().offer).toEqual(['user'])
    startTour(['user'])
    const total = tourState().run!.steps.length
    expect(goToStep(1)).toBe(true)
    expect(goToStep(-3)).toBe(true)
    expect(tourState().run!.index).toBe(0)
    expect(goToStep(total)).toBe(false)
    expect(tourState()).toEqual({ offer: null, run: null })
  })

  it('does not carry over to the next person who signs in', () => {
    claimTour('one')
    startTour(['user'])
    claimTour('one')
    expect(tourState().run).not.toBeNull()
    claimTour('two')
    expect(tourState().run).toBeNull()
  })

  it('keeps the card on screen, beside small targets and inside large ones', () => {
    const view = { width: 1280, height: 800 }
    const size = { width: 380, height: 220 }
    const inside = (p: { left: number; top: number }, v: { width: number; height: number }, c = size) => p.left >= 0 && p.top >= 0 && p.left + c.width <= v.width && p.top + c.height <= v.height
    expect(placeCard(null, size, view)).toEqual({ left: 450, top: 290 })
    // A menu section: to its right.
    const menu = placeCard({ left: 8, top: 300, width: 232, height: 180 }, size, view)
    expect(menu.left).toBeGreaterThanOrEqual(240)
    // Something at the top right: below it.
    const bell = { left: 1180, top: 12, width: 32, height: 32 }
    const under = placeCard(bell, size, view)
    expect(under.top).toBeGreaterThanOrEqual(bell.top + bell.height)
    // The page itself: in its bottom corner.
    const page = placeCard({ left: 248, top: 56, width: 1032, height: 720 }, size, view)
    expect(page.left + size.width).toBeLessThanOrEqual(1280)
    expect(page.top).toBeGreaterThan(400)
    // A phone, with the menu sheet covering most of the width.
    const phone = { width: 390, height: 844 }
    for (const p of [menu, under, page]) expect(inside(p, view)).toBe(true)
    // The card is narrower there: the screen less a margin.
    const small = { width: 366, height: 220 }
    const sheet = placeCard({ left: 0, top: 500, width: 300, height: 200 }, small, phone)
    expect(inside(sheet, phone, small)).toBe(true)
    // Above the section, not over it.
    expect(sheet.top + size.height).toBeLessThanOrEqual(500)
  })
})

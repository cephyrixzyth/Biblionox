import { audioLocator, extendSleep, locatorSeconds, pauseSkip, sleepDue, sleepFade, sleepRemaining, SLEEP_FADE_SECONDS, smartRewindSeconds, boostDb } from '@biblionox/api-client'
import { describe, expect, it } from 'vitest'
import { parseTime } from '../src/player/AudioTools'

const chapters = [
  { title: 'One', start: 0, end: 100 },
  { title: 'Two', start: 100, end: 250 }
]

describe('player extras', () => {
  it('goes back further the longer the pause', () => {
    expect(smartRewindSeconds(2_000)).toBe(0)
    expect(smartRewindSeconds(30_000)).toBe(3)
    expect(smartRewindSeconds(2 * 60_000)).toBe(10)
    expect(smartRewindSeconds(20 * 60_000)).toBe(20)
    expect(smartRewindSeconds(3 * 3600_000)).toBe(30)
  })

  it('runs sleep timers out by time or at the chapter end, and a shake restarts them', () => {
    expect(sleepDue(null, { chapters }, 50)).toBe(false)
    expect(sleepDue({ kind: 'minutes', minutes: 10, until: 1000 }, { chapters }, 0, 999)).toBe(false)
    expect(sleepDue({ kind: 'minutes', minutes: 10, until: 1000 }, { chapters }, 0, 1000)).toBe(true)
    expect(sleepDue({ kind: 'chapter', chapter: 0 }, { chapters }, 99)).toBe(false)
    expect(sleepDue({ kind: 'chapter', chapter: 0 }, { chapters }, 99.6)).toBe(true)
    expect(extendSleep({ kind: 'minutes', minutes: 10, until: 0 }, 5000)).toEqual({ kind: 'minutes', minutes: 10, until: 605_000 })
    expect(extendSleep({ kind: 'chapter', chapter: 0 })).toEqual({ kind: 'chapter', chapter: 1 })
    // At double speed the chapter ends in half the time.
    expect(sleepRemaining({ kind: 'chapter', chapter: 1 }, { chapters }, 150, 2)).toBe(50)
  })

  it('eases the sound down over the last seconds of a sleep timer', () => {
    const minutes = { kind: 'minutes', minutes: 10, until: 100_000 } as const
    const at = (left: number) => sleepFade(minutes, { chapters }, 0, 1, 100_000 - left * 1000)
    expect(sleepFade(null, { chapters }, 0)).toBe(1)
    expect(at(600)).toBe(1)
    expect(at(SLEEP_FADE_SECONDS)).toBe(1)
    expect(at(10)).toBe(0.25)
    // Never quite silent, and never below that once the time is up.
    expect(at(0)).toBe(0.05)
    expect(at(-5)).toBe(0.05)
    // A chapter's end is nearer at double speed.
    expect(sleepFade({ kind: 'chapter', chapter: 0 }, { chapters }, 59.5, 1)).toBe(1)
    expect(sleepFade({ kind: 'chapter', chapter: 0 }, { chapters }, 79.5, 2)).toBe(0.25)
    expect(sleepFade({ kind: 'chapter', chapter: 9 }, { chapters }, 79.5)).toBe(1)
  })

  it('finds the pause to jump over', () => {
    const pauses = [
      { start: 10, end: 12 },
      { start: 30, end: 31 }
    ]
    expect(pauseSkip(pauses, 5)).toBeNull()
    expect(pauseSkip(pauses, 10.2)).toBe(11.75)
    expect(pauseSkip(pauses, 11.8)).toBeNull()
    expect(pauseSkip(pauses, 20)).toBeNull()
    expect(pauseSkip(pauses, 30.1)).toBe(30.75)
    expect(pauseSkip([], 1)).toBeNull()
  })

  it('stores bookmark places as media fragments', () => {
    expect(audioLocator(83.456)).toBe('#t=83.5')
    expect(locatorSeconds('#t=83.5')).toBe(83.5)
    expect(locatorSeconds('epubcfi(/6/2)')).toBeNull()
  })

  it('reads chapter times typed in the editor', () => {
    expect(parseTime('1:02:03')).toBe(3723)
    expect(parseTime('2:03')).toBe(123)
    expect(parseTime('45.5')).toBe(45.5)
    expect(parseTime('')).toBeNull()
    expect(parseTime('a:b')).toBeNull()
  })

  it('turns a boost into decibels', () => {
    expect(boostDb(1)).toBe(0)
    expect(boostDb(2)).toBe(6)
  })
})

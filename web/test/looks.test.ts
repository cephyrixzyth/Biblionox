import { afterEach, describe, expect, it } from 'vitest'
import { applyLook, initialLook, LOOKS, saveLook } from '../src/looks/looks'
import { applyTheme } from '../src/theme'
import en from '../src/i18n/locales/en/core.json'
import es from '../src/i18n/locales/es/core.json'

afterEach(() => localStorage.clear())

describe('looks', () => {
  it('starts with the modern look and remembers another', () => {
    expect(initialLook()).toBe('modern')
    saveLook('library')
    expect(initialLook()).toBe('library')
  })

  it('ignores a saved look it does not know', () => {
    localStorage.setItem('look', 'cave-paintings')
    expect(initialLook()).toBe('modern')
  })

  it('names every look in each language', () => {
    for (const look of LOOKS) for (const words of [en, es]) expect(words).toHaveProperty([`look.${look}`])
  })

  it('stays when the colours change', () => {
    applyLook('old-books')
    applyTheme('parchment')
    expect(document.documentElement.dataset.look).toBe('old-books')
    expect(document.documentElement.dataset.tone).toBe('light')
    applyTheme('dark')
    expect(document.documentElement.dataset.tone).toBe('dark')
  })
})

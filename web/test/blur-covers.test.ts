import { expect, it } from 'vitest'
import { DEFAULT_PREFS, setReaderPrefs } from '../src/lib/prefs'

it('blurs covers only for someone who asks for it', () => {
  expect(DEFAULT_PREFS.blurCovers).toBe(false)
  setReaderPrefs({ blurCovers: true })
  expect(document.documentElement.classList.contains('blur-covers')).toBe(true)
  setReaderPrefs({ blurCovers: false })
  expect(document.documentElement.classList.contains('blur-covers')).toBe(false)
})

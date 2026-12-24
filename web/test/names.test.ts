import { describe, expect, it } from 'vitest'
import { joinNames, splitNames } from '../src/lib/names'

describe('lists of names in one field', () => {
  it('splits on commas', () => {
    expect(splitNames('Ada Palmer,  Jo Walton ,')).toEqual(['Ada Palmer', 'Jo Walton'])
  })

  it('splits on semicolons when there is one, keeping commas inside names', () => {
    expect(splitNames('Le Guin, Ursula K.; Tolkien, J. R. R.')).toEqual(['Le Guin, Ursula K.', 'Tolkien, J. R. R.'])
    expect(splitNames('Le Guin, Ursula K.;')).toEqual(['Le Guin, Ursula K.'])
  })

  it('writes a list so that it reads back the same', () => {
    for (const names of [[], ['Ada Palmer'], ['Ada Palmer', 'Jo Walton'], ['Le Guin, Ursula K.'], ['Le Guin, Ursula K.', 'Jo Walton']]) {
      expect(splitNames(joinNames(names))).toEqual(names)
    }
    expect(joinNames(['Ada Palmer', 'Jo Walton'])).toBe('Ada Palmer, Jo Walton')
  })
})

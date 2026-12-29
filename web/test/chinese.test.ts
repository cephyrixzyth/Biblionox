import { describe, expect, it } from 'vitest'
import { locateSentences } from '../src/readalong/locate'
import { convertBook, convertPage, isChinese, loadChinese } from '../src/readers/chinese'
import { chineseConverter, sameLength } from '../src/readers/chineseWords'
import { dyslexiaFontCss } from '../src/readers/dyslexiaFont'
import { bookCss } from '../src/readers/EpubReader'
import { cleanLook } from '../src/readers/pageLook'

const page = (body: string, lang = '') => new DOMParser().parseFromString(`<html${lang && ` lang="${lang}"`}><head><title>里</title></head><body>${body}</body></html>`, 'text/html')

describe('Chinese characters', () => {
  it('become simplified, whichever place they are from', () => {
    expect(chineseConverter('simplified')(['皇后在後面說', '裏裡衞衛説', '頭髮發現'])).toEqual(['皇后在后面说', '里里卫卫说', '头发发现'])
  })

  it('become traditional by the word, as each place writes it', () => {
    const text = ['皇后在后面说里面头发发现', '卫']
    expect(chineseConverter('traditional')(text)).toEqual(['皇后在後面說裏面頭髮發現', '衛'])
    expect(chineseConverter('taiwan')(text)).toEqual(['皇后在後面說裡面頭髮發現', '衛'])
    expect(chineseConverter('hongkong')(text)).toEqual(['皇后在後面説裏面頭髮發現', '衞'])
  })

  it('stay as they are in a book that is traditional already, but for the forms of the place', () => {
    // On its own the second piece looks like simplified text.
    const text = ['皇后說頭髮在裡面', '皇后']
    expect(chineseConverter('traditional')(text)).toEqual(text)
    expect(chineseConverter('taiwan')(text)).toEqual(text)
    expect(chineseConverter('hongkong')(text)).toEqual(['皇后説頭髮在裏面', '皇后'])
  })

  it('never change how long a text is', () => {
    expect(sameLength('abc', (s) => s.replace('b', '𠀀').replace('c', 'd'))).toBe('abd')
    const all = Array.from({ length: 0x9fff - 0x4e00 }, (_, i) => String.fromCharCode(0x4e00 + i))
    for (const target of ['simplified', 'traditional', 'taiwan', 'hongkong'] as const) {
      expect(chineseConverter(target)(all).filter((c) => c.length !== 1)).toEqual([])
    }
  })

  it('are told from Japanese and from other books', () => {
    expect(isChinese('皇后在後面')).toBe(true)
    expect(isChinese('東京の海は青い')).toBe(false)
    expect(isChinese('東京', 'ja')).toBe(false)
    expect(isChinese('The harbour')).toBe(false)
  })

  it('are changed on a page, which keeps its places and its sentences', async () => {
    const convert = await loadChinese('traditional')
    const doc = page('<p>他说：<b>头发</b>干净。</p><script>var 说 = 1</script>')
    convertPage(doc, convert, 'traditional', 'en')
    expect(doc.querySelector('p')!.textContent).toBe('他說：頭髮乾淨。')
    expect(doc.querySelector('script')!.textContent).toBe('var 说 = 1')
    expect(doc.documentElement.lang).toBe('zh-Hant')
    // The narration was matched to the book's own words.
    expect(locateSentences(doc, [{ id: 's', text: '头发干净' }]).get('s')?.toString()).toBe('頭髮乾淨')
    const japanese = page('<p>学校の窓は体の横</p>', 'ja')
    convertPage(japanese, convert, 'traditional')
    expect(japanese.querySelector('p')!.textContent).toBe('学校の窓は体の横')
  })

  it('are changed in the contents and where searching looks', async () => {
    const book = { toc: [{ label: '第一章 头发', subitems: [{ label: '后面' }] }, { label: '' }], sections: [{ createDocument: async () => page('<p>头发</p>') }, {}] }
    convertBook(book, await loadChinese('traditional'), 'traditional')
    expect(book.toc).toEqual([{ label: '第一章 頭髮', subitems: [{ label: '後面' }] }, { label: '' }])
    expect((await book.sections[0].createDocument!()).body.textContent).toBe('頭髮')
  })

  it('are a setting that ignores what it does not know', () => {
    expect(cleanLook({ chinese: 'taiwan' })).toEqual({ chinese: 'taiwan' })
    expect(cleanLook({ chinese: 'klingon' })).toEqual({})
  })
})

describe('the dyslexia font', () => {
  const colors = { bg: '#fff', text: '#000', accent: '#00f' }
  const settings = { flow: 'paginated' as const, fontSize: 100, lineHeight: 1.5 }
  it('comes with the app, for every kind of letter, and only when chosen', () => {
    const css = dyslexiaFontCss()
    expect(css.match(/@font-face/g)).toHaveLength(16)
    expect(css).not.toContain('./files/')
    expect(css).not.toContain('undefined')
    expect(bookCss({ ...settings, font: 'OpenDyslexic' }, colors)).toContain('font-family: "OpenDyslexic", serif !important')
    expect(bookCss({ ...settings, font: 'OpenDyslexic' }, colors)).toContain('@font-face')
    expect(bookCss({ ...settings, font: 'serif' }, colors)).not.toContain('@font-face')
  })
})

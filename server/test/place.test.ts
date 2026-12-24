import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { strToU8, zipSync } from 'fflate'
import { describe, expect, it } from 'vitest'
import { cfiFromKoreader, koreaderFromCfi } from '../src/sync/place/epub.js'
import { placeForKoreader, placeFromKoreader } from '../src/sync/place/index.js'
import { cfiSteps, fromKoreaderOffset, keptTexts, koreaderPath, parseCfi, parseKoreaderPath, spotFromCfi, spotFromKoreaderPath, toKoreaderOffset } from '../src/sync/place/translate.js'
import { elementsOf, isTxt, parseXhtml, type El } from '../src/sync/place/xhtml.js'

// A chapter laid out the way real books are: indented markup, mixed inline elements, entities.
const CHAPTER = `<?xml version="1.0" encoding="utf-8"?>
<!DOCTYPE html>
<html xmlns="http://www.w3.org/1999/xhtml">
<head>
  <title>Two</title>
</head>
<body>
  <h1 id="t">Two</h1>
  <div class="text">
    <p>The  tide
      went <i>out</i> <b>slowly</b>, and &amp; then &#x1F30A; came back.</p>
    <!-- a note for the editor -->
    <p>Second <span>one</span></p>
    <p><img src="a.png" alt=""/></p>
    <pre>a  b
c</pre>
  </div>
</body>
</html>`

const root = parseXhtml(CHAPTER)!
const body = elementsOf(root)[1]
const div = elementsOf(body)[1]
const p1 = elementsOf(div)[0]

describe('reading a chapter', () => {
  it('keeps elements and every run of text, with entities as characters', () => {
    expect(root.name).toBe('html')
    expect(body.name).toBe('body')
    expect(elementsOf(div).map((e) => e.name)).toEqual(['p', 'p', 'p', 'pre'])
    const texts = p1.kids.filter(isTxt).map((t) => t.text)
    expect(texts).toEqual(['The  tide\n      went ', ' ', ', and & then \u{1F30A} came back.'])
  })

  it('reads attributes, self-closing tags, CDATA and a doctype with its own declarations', () => {
    const doc = parseXhtml('<!DOCTYPE html [ <!ENTITY x "y"> ]><a href="x>y" t=\'1\'><b/>one<![CDATA[<two>]]></a>')!
    expect(doc.attrs).toEqual({ href: 'x>y', t: '1' })
    expect(doc.kids.map((k) => (isTxt(k) ? k.text : k.name))).toEqual(['b', 'one', '<two>'])
  })
})

describe('counting the way KOReader does', () => {
  it('drops blank text around blocks but keeps it between words', () => {
    // Only line breaks and indents between the blocks of the body and the div.
    expect(keptTexts(body)).toEqual([])
    expect(keptTexts(div)).toEqual([])
    // The single space between <i> and <b> is real.
    expect(keptTexts(p1).map((t) => t.text)).toHaveLength(3)
  })

  it('squeezes spaces and line breaks, and counts whole characters', () => {
    const text = 'The  tide\n      went '
    expect(toKoreaderOffset(text, text.indexOf('went'), false)).toBe(9)
    expect(fromKoreaderOffset(text, 9, false)).toBe(text.indexOf('went'))
    const wave = ', and & then \u{1F30A} came back.'
    expect(toKoreaderOffset(wave, wave.indexOf('came'), false)).toBe(wave.indexOf('came') - 1)
    expect(fromKoreaderOffset(wave, wave.indexOf('came') - 1, false)).toBe(wave.indexOf('came'))
    // Inside <pre>, text is counted as written.
    expect(toKoreaderOffset('a  b\nc', 5, true)).toBe(5)
  })
})

describe('one spot, two ways of writing it', () => {
  const pairs: [string, string][] = [
    // "went", in the first run of text of the first paragraph.
    ['/4/4/2/1:16', '/body/DocFragment[2]/body/div/p[1]/text()[1].9'],
    // The space between the two inline elements.
    ['/4/4/2/3:0', '/body/DocFragment[2]/body/div/p[1]/text()[2].0'],
    // "came", after an astral character.
    ['/4/4/2/5:16', '/body/DocFragment[2]/body/div/p[1]/text()[3].15'],
    // Inside an inline element.
    ['/4/4/2/2/1:1', '/body/DocFragment[2]/body/div/p[1]/i/text().1'],
    ['/4/4/4/2/1:2', '/body/DocFragment[2]/body/div/p[2]/span/text().2'],
    ['/4/2/1:0', '/body/DocFragment[2]/body/h1/text().0'],
    ['/4/4/8/1:5', '/body/DocFragment[2]/body/div/pre/text().5']
  ]

  it.each(pairs)('%s is %s', (cfi, ko) => {
    const spot = spotFromCfi(root, parseCfi(`epubcfi(/6/4!${cfi})`)!.steps)
    expect(koreaderPath(root, spot, 1, 3)).toBe(ko)
    const back = spotFromKoreaderPath(root, parseKoreaderPath(ko)!)!
    expect(cfiSteps(root, back)).toBe(cfi)
  })

  it('reads the page-on-screen range a reader reports as its start, and skips ids', () => {
    const parsed = parseCfi('epubcfi(/6/4[ch^]2]!/4/4[text],/2/1:16,/4/1:3)')!
    expect(parsed.spine).toBe(1)
    expect(koreaderPath(root, spotFromCfi(root, parsed.steps), 1, 3)).toBe('/body/DocFragment[2]/body/div/p[1]/text()[1].9')
  })

  it('turns an element into the first text under it, and an image into its element', () => {
    expect(koreaderPath(root, spotFromCfi(root, parseCfi('epubcfi(/6/4!/4/4/4)')!.steps), 1, 3)).toBe('/body/DocFragment[2]/body/div/p[2]/text().0')
    expect(koreaderPath(root, spotFromCfi(root, parseCfi('epubcfi(/6/4!/4/4/6/2)')!.steps), 1, 3)).toBe('/body/DocFragment[2]/body/div/p[3]/img')
    // Blank text KOReader doesn't have moves to what follows it.
    expect(koreaderPath(root, spotFromCfi(root, parseCfi('epubcfi(/6/4!/4/4/1:2)')!.steps), 1, 3)).toBe('/body/DocFragment[2]/body/div/p[1]/text()[1].0')
    // A book with one chapter has no chapter number.
    expect(koreaderPath(root, { el: body }, 0, 1)).toBe('/body/DocFragment/body/h1/text().0')
  })

  it('stops at the nearest thing that exists when a path runs past the book', () => {
    expect(cfiSteps(root, spotFromKoreaderPath(root, parseKoreaderPath('/body/DocFragment[2]/body/div/p[9]/text().4')!)!)).toBe('/4/4')
    expect(cfiSteps(root, spotFromKoreaderPath(root, parseKoreaderPath('/body/DocFragment[2]/body/div/p[2]/text()[5].4')!)!)).toBe('/4/4/4/1:7')
    expect(cfiSteps(root, spotFromCfi(root, parseCfi('epubcfi(/6/4!/4/4/40/1:3)')!.steps))).toBe('/4/4')
    // Wrappers from older KOReader versions are not in the file.
    expect(cfiSteps(root, spotFromKoreaderPath(root, parseKoreaderPath('/body/DocFragment[2]/body/div/autoBoxing/p[2]/span/text().1')!)!)).toBe('/4/4/4/2/1:1')
    // The start of a chapter, as KOReader writes it for a page with no text.
    expect(parseKoreaderPath('/body/DocFragment[3].0')).toEqual({ spine: 2, steps: [], offset: 0 })
    expect(parseKoreaderPath('/body/section/p[2]/text().4')).toBeNull()
    expect(parseCfi('page:4')).toBeNull()
  })
})

describe('in a book file', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'place-'))
  const chapter = (n: number) => strToU8(n === 1 ? CHAPTER : `<html xmlns="http://www.w3.org/1999/xhtml"><head><title>c</title></head><body><p>Chapter ${n}</p></body></html>`)
  const book = path.join(dir, 'Tide Tables.epub')
  writeFileSync(
    book,
    zipSync({
      mimetype: [strToU8('application/epub+zip'), { level: 0 }],
      'META-INF/container.xml': strToU8('<container><rootfiles><rootfile full-path="EPUB/package.opf"/></rootfiles></container>'),
      'EPUB/package.opf': strToU8(
        '<package xmlns="http://www.idpf.org/2007/opf"><metadata/><manifest><item id="a" href="text/one.xhtml"/><item id="b" href="text/chapter%20two.xhtml"/><item id="c" href="three.xhtml"/></manifest><spine><itemref idref="a"/><itemref idref="b"/><itemref idref="c"/></spine></package>'
      ),
      'EPUB/text/one.xhtml': chapter(0),
      'EPUB/text/chapter two.xhtml': chapter(1),
      'EPUB/three.xhtml': chapter(2)
    })
  )

  it('goes both ways through the file', async () => {
    expect(await cfiFromKoreader(book, '/body/DocFragment[2]/body/div/p[1]/text()[3].15')).toBe('epubcfi(/6/4!/4/4/2/5:16)')
    expect(await koreaderFromCfi(book, 'epubcfi(/6/4[b]!/4/4/2/5:16)')).toBe('/body/DocFragment[2]/body/div/p[1]/text()[3].15')
    expect(await cfiFromKoreader(book, '/body/DocFragment[3]/body/p/text().3')).toBe('epubcfi(/6/6!/4/2/1:3)')
    expect(await cfiFromKoreader(book, '/body/DocFragment[3].0')).toBe('epubcfi(/6/6!/4)')
  })

  it('gives nothing for a chapter the book does not have, or a file that is not a book', async () => {
    expect(await cfiFromKoreader(book, '/body/DocFragment[9]/body/p/text().3')).toBeNull()
    expect(await koreaderFromCfi(book, 'epubcfi(/6/40!/4/2/1:3)')).toBeNull()
    const junk = path.join(dir, 'junk.epub')
    writeFileSync(junk, 'not a zip')
    expect(await placeFromKoreader(junk, '/body/DocFragment[1]/body/p/text().3')).toBeNull()
    expect(await placeForKoreader(junk, 'epubcfi(/6/2!/4/2/1:3)')).toBeNull()
  })

  it('matches PDFs and comics by page', async () => {
    expect(await placeFromKoreader('/books/a.pdf', '42')).toBe('page:42')
    expect(await placeForKoreader('/books/a.cbz', 'page:7')).toBe('7')
    expect(await placeFromKoreader('/books/a.pdf', '/body/DocFragment/body/p')).toBeNull()
    expect(await placeForKoreader('/books/a.pdf', 'epubcfi(/6/2!/4)')).toBeNull()
    expect(await placeForKoreader('/books/a.mobi', 'page:7')).toBeNull()
    expect(await placeForKoreader('/books/a.pdf', null)).toBeNull()
  })
})

// Kept so an unused import is a compile error, not a silent gap in this file.
export type { El }

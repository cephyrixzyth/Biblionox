/**
 * Chinese books in the characters a person reads: simplified, or traditional as written in general,
 * in Taiwan or in Hong Kong. Every character is replaced by exactly as many, so highlights and
 * saved places stay where they are.
 */
export const CHINESE = ['book', 'simplified', 'traditional', 'taiwan', 'hongkong'] as const
export type Chinese = (typeof CHINESE)[number]
export type ChineseTarget = Exclude<Chinese, 'book'>

/** Rewrites the pieces of one text, which are looked at together to tell what they are written in. */
export type ChineseConverter = (pieces: string[]) => string[]

const LANG: Record<ChineseTarget, string> = { simplified: 'zh-Hans', traditional: 'zh-Hant', taiwan: 'zh-Hant-TW', hongkong: 'zh-Hant-HK' }

/** The words are a megabyte, so they are fetched only for someone who wants them. */
export const loadChinese = (target: ChineseTarget): Promise<ChineseConverter> => import('./chineseWords').then((m) => m.chineseConverter(target))

const HAN = /\p{Script=Han}/gu
const KANA = /[\p{Script=Hiragana}\p{Script=Katakana}]/gu

/** Japanese and Korean use the same characters and must be left alone; not every book says what it is. */
export function isChinese(text: string, language?: string | null): boolean {
  if (/^(ja|jpn|ko|kor)\b/i.test(language ?? '')) return false
  const han = text.match(HAN)?.length ?? 0
  return han > 0 && (text.match(KANA)?.length ?? 0) * 10 < han
}

const written = new WeakMap<Text, string>()
/** The words as the book has them, whatever is shown. */
export const asWritten = (node: Text) => written.get(node) ?? node.data

/** Rewrites a page before it is laid out. */
export function convertPage(doc: Document, convert: ChineseConverter, target: ChineseTarget, language?: string | null) {
  const root = doc.documentElement
  if (!root) return
  const nodes: Text[] = []
  const walker = doc.createTreeWalker(root, 4 /* text */)
  for (let n = walker.nextNode() as Text | null; n; n = walker.nextNode() as Text | null) {
    const tag = n.parentElement?.localName
    if (tag !== 'script' && tag !== 'style' && n.data.trim()) nodes.push(n)
  }
  const texts = nodes.map((n) => n.data)
  if (!isChinese(texts.join(''), root.lang || language)) return
  convert(texts).forEach((text, i) => {
    if (text === texts[i]) return
    written.set(nodes[i], texts[i])
    nodes[i].data = text
  })
  // The same character is drawn a little differently in each place; the browser goes by this.
  if (!root.lang || /^zh/i.test(root.lang)) root.lang = LANG[target]
}

interface Contents {
  label?: string
  subitems?: Contents[] | null
}

/** Rewrites the contents list, and the pages that searching reads, which are not the ones on screen. */
export function convertBook(book: { toc?: unknown; sections?: unknown }, convert: ChineseConverter, target: ChineseTarget, language?: string | null) {
  const items: Contents[] = []
  const collect = (list?: Contents[] | null) => {
    for (const item of list ?? []) {
      items.push(item)
      collect(item.subitems)
    }
  }
  collect(book.toc as Contents[] | null | undefined)
  const labels = items.map((i) => i.label ?? '')
  if (isChinese(labels.join(''), language)) convert(labels).forEach((label, i) => label && (items[i].label = label))
  for (const section of (book.sections ?? []) as { createDocument?: () => Promise<Document> | Document }[]) {
    const read = section.createDocument?.bind(section)
    if (!read) continue
    section.createDocument = async () => {
      const doc = await read()
      if (doc) convertPage(doc, convert, target, language)
      return doc
    }
  }
}

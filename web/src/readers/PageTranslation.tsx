import { useEffect, useMemo, useState } from 'react'
import { useApp } from '../context'
import { t } from '../i18n'
import './page-translation.css'

/** The most of one paragraph sent at once; the server takes 5000 letters. */
const MOST = 4500
const BLOCK = 'p, li, blockquote, dd, dt, td, th, figcaption, h1, h2, h3, h4, h5, h6, pre'

/** The paragraphs a part of a chapter touches, each one whole, in order. */
export function paragraphsIn(range: Range): string[] {
  const doc = range.startContainer.ownerDocument
  const root = range.commonAncestorContainer
  if (!doc) return []
  const nodes: Node[] = []
  if (root.nodeType === 3) nodes.push(root)
  else {
    const walker = doc.createTreeWalker(root, 4 /* text */)
    for (let n = walker.nextNode(); n; n = walker.nextNode()) if (range.intersectsNode(n)) nodes.push(n)
  }
  const blocks = new Set<Element>()
  for (const n of nodes) {
    // A range that ends right before a paragraph touches it without showing any of it.
    if ((n === range.endContainer && range.endOffset === 0) || (n === range.startContainer && range.startOffset === n.nodeValue!.length)) continue
    if (!n.nodeValue?.trim() || n.parentElement?.closest('script, style, rt, rp, [data-bnx-off]')) continue
    const block = n.parentElement?.closest(BLOCK) ?? n.parentElement
    if (block) blocks.add(block)
  }
  // Of one block inside another, such as a paragraph in a quotation, the inner one is enough.
  const list = [...blocks].filter((b) => ![...blocks].some((other) => other !== b && b.contains(other)))
  return list
    .map((b) => {
      const copy = b.cloneNode(true) as Element
      copy.querySelectorAll('script, style, rt, rp').forEach((x) => x.remove())
      return (copy.textContent ?? '').replace(/\s+/g, ' ').trim().slice(0, MOST)
    })
    .filter(Boolean)
}

/** What has been translated this visit, so that turning back asks for nothing again. */
const done = new Map<string, string>()
const KEEP = 1000

/** The open page paragraph by paragraph, each with its translation under it. */
export function PageTranslation({ range, target, language }: { range: Range | null; target: string; language: string | null }) {
  const { client } = useApp()
  const paragraphs = useMemo(() => (range ? paragraphsIn(range) : []), [range])
  const [, setCount] = useState(0)
  const [error, setError] = useState<string | null>(null)
  const key = (p: string) => `${target}\n${p}`

  useEffect(() => {
    let gone = false
    setError(null)
    void (async () => {
      // A page only passed by isn't worth translating.
      await new Promise((r) => setTimeout(r, 400))
      for (const p of paragraphs) {
        if (gone) return
        if (done.has(key(p))) continue
        const { text } = await client.translate(p, target, language?.split(/[-_]/)[0].toLowerCase() || undefined)
        done.set(key(p), text)
        if (done.size > KEEP) done.delete(done.keys().next().value!)
        if (!gone) setCount((n) => n + 1)
      }
    })().catch((e: Error) => !gone && setError(e.message))
    return () => {
      gone = true
    }
  }, [client, paragraphs, target, language])

  return (
    <>
      {error && <p className="error">{t('error.generic', { message: error })}</p>}
      <div className="page-translation">
        {paragraphs.map((p, i) => (
          <div key={i}>
            <p lang={language ?? undefined}>{p}</p>
            {done.has(key(p)) ? <p lang={target}>{done.get(key(p))}</p> : !error && <p aria-busy="true">…</p>}
          </div>
        ))}
      </div>
    </>
  )
}

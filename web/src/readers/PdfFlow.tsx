import type { PDFDocumentProxy } from 'pdfjs-dist'
import { useEffect, useRef, useState } from 'react'
import { t } from '../i18n'
import { rt } from '../lib/readingText'
import { flowPage, type FlowBlock, type PdfRun } from './flowText'
import './pdf-flow.css'

/** The words of one PDF page as text that fits the screen, at any size. */
export function PdfFlow({ doc, page, zoom, language }: { doc: PDFDocumentProxy; page: number; zoom: number; language?: string | null }) {
  const [shown, setShown] = useState<{ page: number; blocks: FlowBlock[] } | null>(null)
  const [error, setError] = useState<string | null>(null)
  const box = useRef<HTMLDivElement>(null)
  useEffect(() => {
    let live = true
    doc
      .getPage(page)
      .then((p) => p.getTextContent())
      .then(
        (c) => {
          if (!live) return
          setShown({ page, blocks: flowPage(c.items.filter((i) => 'str' in i) as PdfRun[]) })
          box.current?.scrollTo(0, 0)
        },
        (e: Error) => live && setError(e.message)
      )
    return () => {
      live = false
    }
  }, [doc, page])
  return (
    <div className="pdf-flow" ref={box} tabIndex={0} role="region" aria-label={t('reader.pageN', { page: String(page) })}>
      <div className="pdf-flow-text" lang={language ?? undefined} style={{ fontSize: `${zoom * 1.15}rem` }}>
        {error && <p className="error">{t('error.generic', { message: error })}</p>}
        {shown && !shown.blocks.length && <p className="muted">{rt('pdf.flow.none')}</p>}
        {shown?.blocks.map((b, i) => (b.heading ? <h2 key={i}>{b.text}</h2> : <p key={i}>{b.text}</p>))}
      </div>
    </div>
  )
}

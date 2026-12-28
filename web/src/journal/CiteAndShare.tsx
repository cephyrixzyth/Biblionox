import type { WorkDetail } from '@biblionox/api-client'
import { useState } from 'react'
import { own, type OwnKey } from '../lib/ownText'
import { apiText, download } from '../tools/api'
import { citable, CITATION_STYLES, citations, type CitationStyle } from './citations'

/** A citation to copy, and a code to scan that opens the book here. */
export function CiteAndShare({ work }: { work: WorkDetail }) {
  const [style, setStyle] = useState<CitationStyle>('apa')
  const [copied, setCopied] = useState(false)
  const [code, setCode] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const text = citations(citable(work))[style]
  const qr = `/works/${work.id}/qr`
  const fail = (e: Error) => setError(e.message)
  return (
    <details className="own-details">
      <summary>{own('cite')}</summary>
      <div className="own-body">
        <label>
          {own('cite.style')}{' '}
          <select value={style} onChange={(e) => (setStyle(e.target.value as CitationStyle), setCopied(false))}>
            {CITATION_STYLES.map((s) => (
              <option key={s} value={s}>
                {own(`cite.${s}` as OwnKey)}
              </option>
            ))}
          </select>
        </label>
        <pre className="citation" tabIndex={0}>
          {text}
        </pre>
        <p className="muted small">{own('cite.check')}</p>
        <div className="actions">
          <button type="button" onClick={() => void navigator.clipboard?.writeText(text).then(() => setCopied(true), fail)}>
            {own('cite.copy')}
          </button>
          <button type="button" aria-expanded={!!code} onClick={() => (code ? setCode(null) : void apiText(qr).then(setCode, fail))}>
            {own('qr')}
          </button>
          <span role="status">{copied ? own('cite.copied') : ''}</span>
        </div>
        {code && (
          <figure className="own-qr">
            <img alt={own('qr.alt', { title: work.title })} src={`data:image/svg+xml;charset=utf-8,${encodeURIComponent(code)}`} />
            <figcaption>
              <p className="muted small">{own('qr.help')}</p>
              <button type="button" onClick={() => void download(qr, 'book-code.svg').catch(fail)}>
                {own('qr.save')}
              </button>
            </figcaption>
          </figure>
        )}
        {error && (
          <p className="error" role="alert">
            {error}
          </p>
        )}
      </div>
    </details>
  )
}

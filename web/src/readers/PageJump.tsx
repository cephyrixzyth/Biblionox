import { useState } from 'react'
import { t } from '../i18n'
import { mk } from '../lib/marksText'
import { findPage, type PrintPage } from './printPages'

/** Goes to a page of the printed book, for ebooks that carry its page numbers. */
export function PageJump({ pages, go }: { pages: PrintPage[]; go: (href: string) => void }) {
  const [page, setPage] = useState('')
  const [missing, setMissing] = useState(false)
  if (!pages.length) return null
  return (
    <form
      className="page-jump"
      onSubmit={(e) => {
        e.preventDefault()
        const found = findPage(pages, page)
        setMissing(!found)
        if (found) go(found.href)
      }}
    >
      <label>
        {mk('page.jump')} <input type="text" size={6} maxLength={12} value={page} onChange={(e) => setPage(e.target.value)} />
      </label>
      <button>{t('reader.searchGo')}</button>
      {missing && <p role="alert">{mk('page.missing')}</p>}
    </form>
  )
}

import { useState } from 'react'
import { own } from '../lib/ownText'
import { api } from './api'

interface Total {
  currency: string | null
  total: number
  copies: number
  years: { year: number | null; total: number; copies: number }[]
}

function money(n: number, currency: string | null) {
  try {
    if (currency) return n.toLocaleString(undefined, { style: 'currency', currency })
  } catch {
    // Not a currency the browser knows: the code is shown as typed.
  }
  return `${n.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })} ${currency ?? ''}`.trim()
}

/** What the print books cost, added up when it is opened. */
export function Spending() {
  const [totals, setTotals] = useState<Total[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  return (
    <details className="own-spending" onToggle={(e) => e.currentTarget.open && !totals && void api<{ totals: Total[] }>('/physical/spending').then((r) => setTotals(r.totals), (err: Error) => setError(err.message))}>
      <summary>{own('spend')}</summary>
      {error && <p className="error">{error}</p>}
      {totals?.length === 0 && <p className="muted">{own('spend.none')}</p>}
      {totals?.map((x) => (
        <table key={x.currency ?? ''}>
          <caption>
            {money(x.total, x.currency)} · {own('spend.copies', { count: x.copies })}
          </caption>
          <thead>
            <tr>
              <th scope="col">{own('spend.year')}</th>
              <th scope="col">{own('spend.total')}</th>
              <th scope="col">{own('spend.books')}</th>
            </tr>
          </thead>
          <tbody>
            {x.years.map((y) => (
              <tr key={y.year ?? ''}>
                <th scope="row">{y.year ?? own('spend.undated')}</th>
                <td>{money(y.total, x.currency)}</td>
                <td>{y.copies}</td>
              </tr>
            ))}
          </tbody>
        </table>
      ))}
    </details>
  )
}

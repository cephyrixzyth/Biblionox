import type { TasteMatch } from '@biblionox/api-client'
import { useId } from 'react'
import { useApp } from '../context'
import { useLoad } from '../tools/ui'
import { BookLine } from './BookLine'
import { c } from './clubText'
import './club.css'

/** How alike this person's ratings and someone else's are. */
export function Taste({ userId }: { userId: string }) {
  const { client } = useApp()
  const id = useId()
  const { data, error } = useLoad<TasteMatch>(() => client.compareTaste(userId), [userId])
  if (error) return <p className="error taste">{error}</p>
  if (!data) return null
  const name = data.username
  const pairs = (key: 'agree' | 'differ') =>
    data[key].length > 0 && (
      <>
        <h3 id={`${id}${key}`}>{c(`taste.${key}`)}</h3>
        <ul className="taste-list" aria-labelledby={`${id}${key}`}>
          {data[key].map((b) => (
            <li key={b.work.id}>
              <BookLine work={b.work} />
              <span className="muted">{c('taste.pair', { mine: b.mine.toLocaleString(), name, theirs: b.theirs.toLocaleString() })}</span>
            </li>
          ))}
        </ul>
      </>
    )
  return (
    <div className="taste">
      <p>
        <strong>{data.match === null ? c('taste.none') : c('taste.match', { percent: data.match, count: data.shared })}</strong>
      </p>
      {pairs('agree')}
      {pairs('differ')}
      {data.theirFavourites.length > 0 && (
        <>
          <h3 id={`${id}fav`}>{c('taste.favourites', { name })}</h3>
          <ul className="taste-list" aria-labelledby={`${id}fav`}>
            {data.theirFavourites.map((w) => (
              <li key={w.id}>
                <BookLine work={w} />
              </li>
            ))}
          </ul>
        </>
      )}
    </div>
  )
}

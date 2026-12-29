import type { StickerGiven } from '@biblionox/api-client'
import { useEffect, useState } from 'react'
import { useApp } from '../context'
import { fa } from '../lib/familyText'
import './family.css'

/** On a child's Home: the stickers they were given, newest first. */
export function Stickers() {
  const { client, user } = useApp()
  const [list, setList] = useState<StickerGiven[]>([])
  const child = !!user.child
  useEffect(() => {
    if (!child) return
    client.stickers().then(
      ({ stickers }) => {
        setList(stickers)
        if (stickers.some((s) => s.isNew)) void client.stickersSeen().catch(() => undefined)
      },
      () => undefined
    )
  }, [client, child])
  if (!list.length) return null
  return (
    <section className="stickers" aria-label={fa('mine')}>
      <h2>{fa('mine')}</h2>
      <ul>
        {list.map((s) => (
          <li key={s.id} className={s.isNew ? 'is-new' : undefined}>
            <span className="sticker" aria-hidden="true">
              {s.picture}
            </span>
            {s.isNew && <strong>{fa('new')}</strong>}
            {s.note && <span>{s.note}</span>}
            <span className="muted small">{fa('from', { name: s.from })}</span>
          </li>
        ))}
      </ul>
    </section>
  )
}

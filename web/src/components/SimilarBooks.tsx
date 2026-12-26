import type { SimilarWork } from '@biblionox/api-client'
import { useEffect, useState } from 'react'
import { useApp } from '../context'
import { t } from '../i18n'
import { WorkCard } from './WorkCard'

/** Books like the one on the page, each with what the two share. Shows nothing when there are none. */
export function SimilarBooks({ workId }: { workId: string }) {
  const { client } = useApp()
  const [works, setWorks] = useState<SimilarWork[]>([])
  useEffect(() => {
    let live = true
    client.similarWorks(workId).then(
      (r) => live && setWorks(r.works),
      () => undefined
    )
    return () => {
      live = false
    }
  }, [client, workId])
  if (!works.length) return null
  return (
    <section className="home-row similar-books" aria-labelledby="h-similar">
      <h2 id="h-similar">{t('work.similar')}</h2>
      <ul className="shelf">
        {works.map((w) => (
          <WorkCard key={w.id} work={w}>
            <p className="muted row-note">{w.shares.author ? t('work.similar.author', { name: w.shares.author }) : t('work.similar.tags', { tags: w.shares.tags.join(', ') })}</p>
          </WorkCard>
        ))}
      </ul>
    </section>
  )
}

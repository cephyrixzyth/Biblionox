import type { WorkSummary } from '@biblionox/api-client'
import { useEffect, useState } from 'react'
import { WorkCard } from '../components/WorkCard'
import { useApp } from '../context'
import { t } from '../i18n'

export function Home() {
  const { client } = useApp()
  const [cont, setCont] = useState<WorkSummary[] | null>(null)
  const [recent, setRecent] = useState<WorkSummary[] | null>(null)

  useEffect(() => {
    client.continueList().then((r) => setCont(r.works), () => setCont([]))
    client.works({ sort: 'added', limit: 18 }).then((r) => setRecent(r.works), () => setRecent([]))
  }, [client])

  return (
    <>
      <h1>{t('home.title')}</h1>
      {cont && cont.length > 0 && (
        <section aria-labelledby="h-continue">
          <h2 id="h-continue">{t('home.continue')}</h2>
          <ul className="shelf">
            {cont.map((w) => (
              <WorkCard key={w.id} work={w} />
            ))}
          </ul>
        </section>
      )}
      {recent && recent.length > 0 && (
        <section aria-labelledby="h-recent">
          <h2 id="h-recent">{t('home.recent')}</h2>
          <ul className="shelf">
            {recent.map((w) => (
              <WorkCard key={w.id} work={w} />
            ))}
          </ul>
        </section>
      )}
      {recent && recent.length === 0 && <p>{t('home.empty')}</p>}
    </>
  )
}

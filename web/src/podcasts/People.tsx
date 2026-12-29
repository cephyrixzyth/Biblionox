import type { PodcastFunding, PodcastPerson } from '@biblionox/api-client'
import { ep, roleName } from '../lib/episodesText'
import './episodes.css'

/** Who is in a show or an episode, as its feed says. */
export function People({ people }: { people: PodcastPerson[] | undefined }) {
  if (!people?.length) return null
  return (
    <ul className="podcast-people" aria-label={ep('people')}>
      {people.map((p, i) => (
        <li key={i}>
          {p.url ? (
            <a href={p.url} target="_blank" rel="noreferrer noopener">
              {p.name}
            </a>
          ) : (
            <span>{p.name}</span>
          )}{' '}
          <span className="muted">{roleName(p.role)}</span>
        </li>
      ))}
    </ul>
  )
}

/** Links to the pages where people can support a show. */
export function Support({ funding }: { funding: PodcastFunding[] | undefined }) {
  return (
    <>
      {funding?.map((f) => (
        <a key={f.url} href={f.url} target="_blank" rel="noreferrer noopener">
          {f.text ?? ep('support')}
        </a>
      ))}
    </>
  )
}

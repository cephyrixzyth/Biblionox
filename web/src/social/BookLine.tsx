import type { SocialBook } from '@biblionox/api-client'
import { Cover } from '../components/WorkCard'
import { href } from '../router'

/** A cover beside a title that opens the book. */
export function BookLine({ work }: { work: SocialBook }) {
  return (
    <a className="social-book" href={href.work(work.id)}>
      <Cover work={work} size="sm" />
      <span>
        <strong>{work.title}</strong>
        {work.authors.length > 0 && <span className="muted">{work.authors.join(', ')}</span>}
      </span>
    </a>
  )
}

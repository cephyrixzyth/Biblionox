import { useEffect, useState } from 'react'
import { rt, type ReadingKey } from '../lib/readingText'
import { api } from '../tools/api'

interface Facts {
  words: number | null
  ease: number | null
  partial: boolean
}

const round = (n: number) => (n >= 10_000 ? Math.round(n / 1000) * 1000 : n >= 1000 ? Math.round(n / 100) * 100 : n)
const level = (ease: number): ReadingKey => (ease >= 80 ? 'facts.veryEasy' : ease >= 65 ? 'facts.easy' : ease >= 50 ? 'facts.medium' : ease >= 30 ? 'facts.demanding' : 'facts.hard')

/** How long a book is in words and how easy it reads, once its text has been read for search. */
export function TextFacts({ workId }: { workId: string }) {
  const [facts, setFacts] = useState<Facts | null>(null)
  useEffect(() => {
    let live = true
    setFacts(null)
    api<Facts>(`/works/${workId}/text-facts`).then(
      (f) => live && setFacts(f),
      () => undefined
    )
    return () => {
      live = false
    }
  }, [workId])
  if (!facts?.words) return null
  return (
    <p className="muted">
      {rt(facts.partial ? 'facts.more' : 'facts.words', { count: round(facts.words) })}
      {facts.ease !== null && (
        <>
          {' · '}
          <span title={rt('facts.easeHelp', { score: facts.ease })}>{rt(level(facts.ease))}</span>
        </>
      )}
    </p>
  )
}

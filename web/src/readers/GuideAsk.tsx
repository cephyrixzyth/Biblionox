import { useEffect, useRef, useState } from 'react'
import { t } from '../i18n'
import { rt } from '../lib/readingText'
import './guide-ask.css'

export type GuidePost = <T>(what: 'ask' | 'quiz', body: object, signal: AbortSignal) => Promise<T>

/** One request at a time, given up when the panel closes. */
function useAsking(post: GuidePost) {
  const stop = useRef<AbortController | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  useEffect(() => () => stop.current?.abort(), [])
  const send = async <T,>(what: 'ask' | 'quiz', body: object, done: (answer: T) => void) => {
    const mine = (stop.current = new AbortController())
    setBusy(true)
    setError(null)
    try {
      const answer = await post<T>(what, body, mine.signal)
      if (!mine.signal.aborted) done(answer)
    } catch (e) {
      if (!mine.signal.aborted) setError(t('error.generic', { message: (e as Error).message }))
    }
    if (!mine.signal.aborted) setBusy(false)
  }
  return { busy, error, send }
}

/** Questions of the reader's own about the book so far. */
export function GuideAsk({ post }: { post: GuidePost }) {
  const [talk, setTalk] = useState<{ question: string; answer: string }[]>([])
  const [question, setQuestion] = useState('')
  const { busy, error, send } = useAsking(post)
  return (
    <>
      <p className="muted small">{rt('ask.help')}</p>
      <div aria-live="polite">
        {talk.map((x, i) => (
          <div key={i} className="guide-talk">
            <p>
              <strong>{x.question}</strong>
            </p>
            <p className="pre">{x.answer}</p>
          </div>
        ))}
      </div>
      {error && <p className="error">{error}</p>}
      <form
        className="guide-question"
        onSubmit={(e) => {
          e.preventDefault()
          const asked = question.trim()
          if (!asked || busy) return
          void send<{ answer: string }>('ask', { question: asked, before: talk.slice(-4) }, ({ answer }) => {
            setTalk((all) => [...all, { question: asked, answer }])
            setQuestion('')
          })
        }}
      >
        <label>
          {rt('ask.question')}
          <input maxLength={500} value={question} placeholder={rt('ask.hint')} onChange={(e) => setQuestion(e.target.value)} />
        </label>
        <button type="submit" className="primary" disabled={busy || !question.trim()}>
          {rt('ask.send')}
        </button>
      </form>
      {busy && (
        <p role="status" aria-busy="true">
          {rt('ask.waiting')}
        </p>
      )}
      <p className="muted small">{rt('ask.privacy')}</p>
    </>
  )
}

interface Question {
  question: string
  choices: string[]
  answer: number
  why: string
}

/** A few questions on what was read, one at a time. */
export function GuideQuiz({ post }: { post: GuidePost }) {
  const [quiz, setQuiz] = useState<Question[] | null>(null)
  const [given, setGiven] = useState<number[]>([])
  const [at, setAt] = useState(0)
  const { busy, error, send } = useAsking(post)
  const start = () =>
    void send<{ questions: Question[] }>('quiz', {}, ({ questions }) => {
      setQuiz(questions)
      setGiven([])
      setAt(0)
    })
  if (busy)
    return (
      <p role="status" aria-busy="true">
        {rt('quiz.making')}
      </p>
    )
  const q = quiz?.[at]
  if (!quiz || !q)
    return (
      <>
        {quiz ? <p role="status">{rt('quiz.score', { right: quiz.filter((x, i) => given[i] === x.answer).length, total: quiz.length })}</p> : <p className="muted small">{rt('quiz.help')}</p>}
        {error && <p className="error">{error}</p>}
        <button type="button" className="primary" onClick={start}>
          {rt(quiz ? 'quiz.again' : 'quiz.start')}
        </button>
      </>
    )
  const chosen = given[at]
  const answered = chosen !== undefined
  return (
    <div className="guide-quiz">
      <p className="muted small">{rt('quiz.of', { n: at + 1, total: quiz.length })}</p>
      <h3>{q.question}</h3>
      {q.choices.map((c, i) => (
        <button key={i} type="button" disabled={answered} aria-pressed={answered ? chosen === i : undefined} className={!answered ? undefined : i === q.answer ? 'right' : chosen === i ? 'wrong' : undefined} onClick={() => setGiven((g) => [...g, i])}>
          {c}
        </button>
      ))}
      {answered && (
        <>
          <p role="status">
            {chosen === q.answer ? rt('quiz.right') : rt('quiz.wrong', { answer: q.choices[q.answer] })}
          </p>
          <p>{q.why}</p>
          <button type="button" className="primary" onClick={() => setAt(at + 1)}>
            {rt(at + 1 < quiz.length ? 'quiz.next' : 'quiz.finish')}
          </button>
        </>
      )}
    </div>
  )
}

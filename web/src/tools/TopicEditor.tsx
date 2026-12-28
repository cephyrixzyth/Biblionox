import { useEffect, useId, useState } from 'react'
import { t } from '../i18n'
import './topics.css'

/** The topics on one highlight: take one off, or type more (commas between several). */
export function TopicEditor({ topics, all, onSave }: { topics: string[]; all: string[]; onSave: (topics: string[]) => Promise<string[]> }) {
  const [shown, setShown] = useState(topics)
  const [text, setText] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const list = useId()
  useEffect(() => setShown(topics), [topics.join('\n')])

  const save = async (next: string[]) => {
    setBusy(true)
    setError(null)
    try {
      setShown(await onSave(next))
      setText('')
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="topic-editor">
      {shown.length > 0 && (
        <ul className="topic-chips" aria-label={t('topics.title')}>
          {shown.map((topic) => (
            <li key={topic}>
              <span>{topic}</span>
              <button type="button" disabled={busy} aria-label={t('topics.remove', { topic })} onClick={() => void save(shown.filter((x) => x !== topic))}>
                ×
              </button>
            </li>
          ))}
        </ul>
      )}
      <form
        onSubmit={(e) => {
          e.preventDefault()
          const added = text.split(',').filter((x) => x.trim())
          if (added.length) void save([...shown, ...added])
        }}
      >
        <input aria-label={t('topics.add')} placeholder={t('topics.add')} list={list} maxLength={200} value={text} onChange={(e) => setText(e.target.value)} />
        <datalist id={list}>
          {all
            .filter((x) => !shown.includes(x))
            .map((x) => (
              <option key={x} value={x} />
            ))}
        </datalist>
        <button disabled={busy || !text.trim()}>{t('topics.addButton')}</button>
      </form>
      {error && <p role="alert">{error}</p>}
    </div>
  )
}

import { useEffect, useId, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { t } from '../i18n'

/**
 * The app's own question boxes, in place of the browser's pop-ups. Each opens over the page and
 * settles when it is answered; closing one with Escape counts as Cancel.
 */
interface Question {
  /** A question, and what follows from it: "Remove the shelf? The books stay." The first sentence is the heading. */
  message: string
  /** The button that goes ahead. */
  action: string
  /** Null for a message that only needs reading. */
  cancel?: string | null
  /** For something that can't be taken back. */
  danger?: boolean
  /** Asks for a password or PIN as well. */
  input?: { inputMode?: 'numeric'; minLength?: number; /** May be left empty. */ optional?: boolean }
}

export function splitQuestion(message: string): [string, string] {
  const end = message.indexOf('? ')
  return end < 0 ? [message, ''] : [message.slice(0, end + 1), message.slice(end + 2)]
}

function Box({ q, onDone }: { q: Question; onDone: (answer: string | null) => void }) {
  const box = useRef<HTMLDialogElement>(null)
  const id = useId()
  const [text, setText] = useState('')
  const [heading, detail] = splitQuestion(q.message)
  useEffect(() => {
    const el = box.current!
    if (typeof el.showModal === 'function') el.showModal()
    else el.setAttribute('open', '')
    // The box to type in, or the safe answer, so a stray Enter changes nothing.
    el.querySelector<HTMLElement>('input, button')?.focus()
  }, [])
  return (
    <dialog
      ref={box}
      className="ask"
      aria-labelledby={`${id}-title`}
      aria-describedby={detail ? `${id}-detail` : undefined}
      onCancel={(e) => {
        e.preventDefault()
        onDone(null)
      }}
      onMouseDown={(e) => e.target === e.currentTarget && onDone(null)}
    >
      <form
        onSubmit={(e) => {
          e.preventDefault()
          onDone(text)
        }}
      >
        <h2 id={`${id}-title`}>{heading}</h2>
        {detail && <p id={`${id}-detail`}>{detail}</p>}
        {q.input && <input type="password" required={!q.input.optional} minLength={q.input.minLength} inputMode={q.input.inputMode} aria-labelledby={`${id}-title`} autoComplete="new-password" value={text} onChange={(e) => setText(e.target.value)} />}
        <div className="ask-actions">
          {q.cancel !== null && (
            <button type="button" onClick={() => onDone(null)}>
              {q.cancel ?? t('common.cancel')}
            </button>
          )}
          <button type="submit" className={q.danger ? 'danger-fill' : 'primary'}>
            {q.action}
          </button>
        </div>
      </form>
    </dialog>
  )
}

function show(q: Question): Promise<string | null> {
  return new Promise((resolve) => {
    const from = document.activeElement as HTMLElement | null
    const host = document.body.appendChild(document.createElement('div'))
    const root = createRoot(host)
    root.render(
      <Box
        q={q}
        onDone={(answer) => {
          root.unmount()
          host.remove()
          from?.focus?.()
          resolve(answer)
        }}
      />
    )
  })
}

/** Asks before something is removed. `action` is the label of the button that goes ahead. */
export const confirmRemove = async (message: string, action: string, cancel?: string) => (await show({ message, action, cancel, danger: true })) !== null
/** Asks before a big step that can be taken back. */
export const confirmStep = async (message: string, action: string) => (await show({ message, action })) !== null
/** Asks for a password or PIN; null when cancelled. */
export const askSecret = (message: string, action: string, input: NonNullable<Question['input']> = {}) => show({ message, action, input })
/** Says something that has to be read. */
export const tell = async (message: string) => void (await show({ message, action: t('common.ok'), cancel: null }))

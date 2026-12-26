import type { LetterStart } from '@biblionox/api-client'
import { useEffect, useState } from 'react'
import { t } from '../i18n'
import './letters.css'

const LETTERS = ['#', ...'ABCDEFGHIJKLMNOPQRSTUVWXYZ']

/** # then A to Z over a list in order, to start it at a letter. `view` names the list, so it is asked again when that changes. */
export function LetterStrip({ view, load, at, onJump }: { view: string; load: () => Promise<LetterStart[]>; at: number; onJump: (offset: number) => void }) {
  const [starts, setStarts] = useState<LetterStart[]>([])
  useEffect(() => {
    let live = true
    setStarts([])
    load().then(
      (s) => live && setStarts(s),
      () => undefined
    )
    return () => {
      live = false
    }
  }, [view])
  if (starts.length < 2) return null
  const offsets = new Map(starts.map((s) => [s.letter, s.offset]))
  return (
    <nav className="letter-strip" aria-label={t('letters.label')}>
      {LETTERS.map((letter) => {
        const offset = offsets.get(letter)
        return (
          <button key={letter} type="button" disabled={offset === undefined} aria-current={offset === at && at > 0 ? 'true' : undefined} aria-label={t('letters.jump', { letter: letter === '#' ? t('letters.other') : letter })} onClick={() => onJump(offset!)}>
            {letter}
          </button>
        )
      })}
    </nav>
  )
}

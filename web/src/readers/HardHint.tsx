import { rt } from '../lib/readingText'
import './hard-hint.css'

export interface OpenHint {
  word: string
  hint: string
  /** The middle of the word, and its top and bottom, inside the page area. */
  x: number
  top: number
  bottom: number
  width: number
}

/** What a hard word means, in a few words beside it. */
export function HardHint({ hint, onMore }: { hint: OpenHint; onMore: () => void }) {
  const half = Math.min(150, hint.width / 2 - 8)
  const left = Math.min(Math.max(hint.x, half + 8), hint.width - half - 8)
  const above = hint.top > 130
  return (
    <div className={`hard-hint${above ? ' above' : ''}`} role="status" style={{ left, top: above ? hint.top - 6 : hint.bottom + 6, width: half * 2 }}>
      <p>
        <strong>{hint.word}</strong> {hint.hint}
      </p>
      <button type="button" onClick={onMore}>
        {rt('hard.more')}
      </button>
    </div>
  )
}

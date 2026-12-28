import type { View } from 'foliate-js/view.js'
import { useEffect, useRef, useState, type KeyboardEvent } from 'react'
import { setReaderPrefs, useReaderPrefs } from '../lib/prefs'
import { rt } from '../lib/readingText'
import { holdFor, pivotOf, wordAt, wordsOf, type SpeedWord } from './speedWords'
import './speed.css'

const MIN = 100
const MAX = 900

/** Shows the book one word at a time, in one spot, from the page on screen; closing it turns to where it got to. */
export function SpeedReader({ view, onClose }: { view: View; onClose: () => void }) {
  const { speedWpm } = useReaderPrefs()
  const [words, setWords] = useState<SpeedWord[]>([])
  const [at, setAt] = useState(0)
  const [playing, setPlaying] = useState(false)
  const [ended, setEnded] = useState(false)
  const box = useRef<HTMLDivElement>(null)
  const alive = useRef(true)
  const section = useRef(0)

  function load(from?: Range | null): SpeedWord[] {
    const [open] = view.renderer.getContents()
    const list = open ? wordsOf(open.doc) : []
    section.current = open?.index ?? 0
    setWords(list)
    setAt(from && list.length && from.startContainer.ownerDocument === open.doc ? wordAt(list, from) : 0)
    return list
  }

  useEffect(() => {
    alive.current = true
    load(view.lastLocation?.range)
    box.current?.focus()
    return () => {
      alive.current = false
    }
  }, [view])

  /** The next chapter that has words. */
  async function nextChapter() {
    for (;;) {
      const before = section.current
      await view.renderer.nextSection?.()
      if (!alive.current) return
      const [open] = view.renderer.getContents()
      if (!open || open.index <= before) {
        setPlaying(false)
        setEnded(true)
        return
      }
      if (load().length) return
    }
  }

  useEffect(() => {
    if (!playing) return
    const word = words[at]
    const timer = setTimeout(() => (at + 1 < words.length ? setAt(at + 1) : void nextChapter().catch(() => setPlaying(false))), word ? holdFor(word.text, speedWpm) : 0)
    return () => clearTimeout(timer)
  }, [playing, at, words, speedWpm])

  const move = (by: number) => {
    setEnded(false)
    setAt((n) => Math.min(Math.max(0, n + by), Math.max(0, words.length - 1)))
  }
  const close = () => {
    setPlaying(false)
    const word = words[at]
    if (word) void view.goTo(view.getCFI(section.current, word.range()))
    onClose()
  }
  const keys = (e: KeyboardEvent) => {
    // The reader's own keys would turn the page behind this.
    e.stopPropagation()
    if (e.key === 'Escape') return close()
    if ((e.target as Element).closest('button, input')) return
    if (e.key === ' ') setPlaying((p) => !p)
    else if (e.key === 'ArrowLeft') move(-10)
    else if (e.key === 'ArrowRight') move(10)
    else return
    e.preventDefault()
  }

  const word = words[at]?.text ?? ''
  const pivot = pivotOf(word)
  return (
    <div className="speed" role="dialog" aria-label={rt('speed.title')} tabIndex={-1} ref={box} onKeyDown={keys}>
      {word ? (
        <p className="speed-word" aria-hidden="true">
          <span className="speed-before">{word.slice(0, pivot)}</span>
          <span className="speed-pivot">{word.slice(pivot, pivot + 1)}</span>
          <span className="speed-after">{word.slice(pivot + 1)}</span>
        </p>
      ) : (
        <p>{rt('speed.empty')}</p>
      )}
      <p role="status">{ended ? rt('speed.end') : ''}</p>
      <div className="speed-controls">
        <button type="button" onClick={() => move(-10)} aria-label={rt('speed.back')} title={rt('speed.back')}>
          ←
        </button>
        <button type="button" className="primary" onClick={() => (setEnded(false), setPlaying(!playing))}>
          {playing ? rt('speed.pause') : rt('speed.play')}
        </button>
        <button type="button" onClick={() => move(10)} aria-label={rt('speed.forward')} title={rt('speed.forward')}>
          →
        </button>
        <label>
          {rt('speed.rate', { count: speedWpm })}
          <input type="range" min={MIN} max={MAX} step={25} value={speedWpm} onChange={(e) => setReaderPrefs({ speedWpm: Number(e.target.value) })} />
        </label>
        <button type="button" onClick={close}>
          {rt('speed.close')}
        </button>
      </div>
    </div>
  )
}

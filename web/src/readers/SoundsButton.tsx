import { useEffect, useRef, useState } from 'react'
import { setReaderPrefs, useReaderPrefs } from '../lib/prefs'
import { rt } from '../lib/readingText'
import { SOUNDS, SoundPlayer, type Sound } from './sounds'
import './sounds.css'

/** Background sounds for the open book; they stop when it is closed. */
export function SoundsButton() {
  const { soundVolume } = useReaderPrefs()
  // Open, and from which edge of the button: the one that keeps the menu on the screen.
  const [open, setOpen] = useState<false | 'left' | 'right'>(false)
  const [sound, setSound] = useState<Sound | null>(null)
  const [failed, setFailed] = useState(false)
  const player = useRef<SoundPlayer | null>(null)
  useEffect(() => () => player.current?.stop(), [])

  const choose = (kind: Sound | null) => {
    setFailed(false)
    try {
      player.current ??= new SoundPlayer()
      if (kind) player.current.play(kind, soundVolume)
      else player.current.stop()
      setSound(kind)
    } catch {
      setFailed(true)
    }
  }

  return (
    <div
      className="sounds"
      onKeyDown={(e) => {
        if (!open || e.key === 'Tab') return
        // Arrow keys choose a sound here; they would turn the page as well.
        e.stopPropagation()
        if (e.key === 'Escape') setOpen(false)
      }}
    >
      <button type="button" aria-expanded={open !== false} aria-pressed={sound !== null} onClick={(e) => setOpen(open ? false : e.currentTarget.getBoundingClientRect().left + 260 > window.innerWidth ? 'right' : 'left')}>
        {rt('sounds.title')}
      </button>
      {open && (
        <div className={`sounds-menu from-${open}`}>
          <fieldset>
            <legend className="sr">{rt('sounds.title')}</legend>
            {[null, ...SOUNDS].map((kind) => (
              <label key={kind ?? 'off'}>
                <input type="radio" name="sound" checked={sound === kind} onChange={() => choose(kind)} /> {rt(`sounds.${kind ?? 'off'}`)}
              </label>
            ))}
          </fieldset>
          <label>
            {rt('sounds.volume')}
            <input
              type="range"
              min={0.05}
              max={1}
              step={0.05}
              value={soundVolume}
              onChange={(e) => {
                player.current?.volume(Number(e.target.value))
                setReaderPrefs({ soundVolume: Number(e.target.value) })
              }}
            />
          </label>
          {failed && (
            <p className="error" role="alert">
              {rt('sounds.failed')}
            </p>
          )}
        </div>
      )}
    </div>
  )
}

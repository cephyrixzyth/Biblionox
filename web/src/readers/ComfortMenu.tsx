import { useEffect, useRef, useState } from 'react'
import { cft } from '../lib/comfortText'
import { mk } from '../lib/marksText'
import { setReaderPrefs, useReaderPrefs } from '../lib/prefs'
import { breakDue, cleanFilter, filterCss, padTurn, PAGE_TINTS, turnDue, TURN_SECONDS, type PageTint } from './comfort'
import { useKeepAwake } from './keepAwake'
import { WarmthSettings } from './Warmth'
import './comfort.css'

export type Turn = (to: 'next' | 'prev') => void

/** The filter over pages that are pictures; undefined when nothing was changed. */
export function usePageFilter(): string | undefined {
  return filterCss(cleanFilter(useReaderPrefs().pageFilter)) || undefined
}

/** Turns the page after each `seconds`, not counting time the reader is out of sight. */
function useAutoTurn(on: boolean, seconds: number, place: unknown, turn: () => void) {
  const run = useRef(turn)
  run.current = turn
  useEffect(() => {
    if (!on) return
    let since = Date.now()
    let held = 0
    let last = since
    const timer = setInterval(() => {
      const now = Date.now()
      if (document.hidden) held += now - last
      last = now
      if (!turnDue({ since, now, seconds, held })) return
      since = now
      held = 0
      run.current()
    }, 250)
    return () => clearInterval(timer)
  }, [on, seconds, place])
}

/** Buttons on a connected controller turn pages. Nothing is polled until one is connected. */
function useController(turn: Turn) {
  const run = useRef(turn)
  run.current = turn
  useEffect(() => {
    if (!navigator.getGamepads) return
    let timer: ReturnType<typeof setInterval> | undefined
    const down = new Map<number, Set<number>>()
    const look = () => {
      if (document.hidden) return
      for (const pad of navigator.getGamepads()) {
        if (!pad) continue
        // Whatever is already held when it is first seen turns nothing.
        const before = down.get(pad.index)
        const now = padTurn(pad, before ?? new Set(pad.buttons.map((_, i) => i)))
        down.set(pad.index, now.down)
        if (now.turn) run.current(now.turn)
      }
    }
    const sync = () => {
      const any = navigator.getGamepads().some(Boolean)
      if (any) timer ??= setInterval(look, 50)
      else {
        clearInterval(timer)
        timer = undefined
        down.clear()
      }
    }
    sync()
    window.addEventListener('gamepadconnected', sync)
    window.addEventListener('gamepaddisconnected', sync)
    return () => {
      clearInterval(timer)
      window.removeEventListener('gamepadconnected', sync)
      window.removeEventListener('gamepaddisconnected', sync)
    }
  }, [])
}

/** Whether it is time for a break, counting only time the book is on the screen. */
function useBreak(every: number) {
  const [due, setDue] = useState(false)
  const read = useRef(0)
  useEffect(() => {
    read.current = 0
    setDue(false)
    if (!every) return
    const timer = setInterval(() => {
      if (document.hidden) return
      read.current += 1000
      if (breakDue(read.current, every)) setDue(true)
    }, 1000)
    return () => clearInterval(timer)
  }, [every])
  const dismiss = () => {
    read.current = 0
    setDue(false)
  }
  return { due, dismiss }
}

/** Turning pages without hands, break reminders and, for pages that are pictures, their colour. */
export function ComfortMenu({ onTurn, place, pictures = false }: { onTurn: Turn; place: unknown; pictures?: boolean }) {
  const { turnSeconds, breakEvery, pageFilter, clock, keepAwake } = useReaderPrefs()
  const filter = cleanFilter(pageFilter)
  const [open, setOpen] = useState<false | 'left' | 'right'>(false)
  const [turning, setTurning] = useState(false)
  useAutoTurn(turning, turnSeconds, place, () => onTurn('next'))
  useController(onTurn)
  const rest = useBreak(breakEvery)
  useKeepAwake(keepAwake)

  return (
    <div
      className="comfort"
      onKeyDown={(e) => {
        if (!open || e.key === 'Tab') return
        // Arrow keys change a setting here; they would turn the page as well.
        e.stopPropagation()
        if (e.key === 'Escape') setOpen(false)
      }}
    >
      <button type="button" aria-expanded={open !== false} aria-pressed={turning} onClick={(e) => setOpen(open ? false : e.currentTarget.getBoundingClientRect().left + 300 > window.innerWidth ? 'right' : 'left')}>
        {cft('title')}
      </button>
      {open && (
        <div className={`comfort-menu from-${open}`} role="group" aria-label={cft('title')}>
          <label>
            {cft('auto')}
            <input type="range" min={TURN_SECONDS.min} max={120} step={5} value={turnSeconds} aria-valuetext={cft('auto.seconds', { count: turnSeconds })} onChange={(e) => setReaderPrefs({ turnSeconds: Number(e.target.value) })} />
            <span className="muted small">{cft('auto.seconds', { count: turnSeconds })}</span>
          </label>
          <button type="button" onClick={() => setTurning(!turning)}>
            {cft(turning ? 'auto.stop' : 'auto.start')}
          </button>
          <label>
            {cft('break.label')}
            <select value={breakEvery} onChange={(e) => setReaderPrefs({ breakEvery: Number(e.target.value) })}>
              {[0, 20, 30, 45, 60, 90].map((m) => (
                <option key={m} value={m}>
                  {m ? cft('break.minutes', { count: m }) : cft('break.never')}
                </option>
              ))}
            </select>
          </label>
          <label className="check">
            <input type="checkbox" checked={clock} onChange={(e) => setReaderPrefs({ clock: e.target.checked })} /> {mk('clock')}
          </label>
          {'wakeLock' in navigator && (
            <label className="check">
              <input type="checkbox" checked={keepAwake} onChange={(e) => setReaderPrefs({ keepAwake: e.target.checked })} /> {mk('awake')}
            </label>
          )}
          <WarmthSettings />
          {pictures && (
            <>
              <label>
                {cft('tint')}
                <select value={filter.tint} onChange={(e) => setReaderPrefs({ pageFilter: { ...filter, tint: e.target.value as PageTint } })}>
                  {PAGE_TINTS.map((tint) => (
                    <option key={tint} value={tint}>
                      {cft(`tint.${tint}`)}
                    </option>
                  ))}
                </select>
              </label>
              {(['brightness', 'contrast'] as const).map((key) => (
                <label key={key}>
                  {cft(key)}
                  <input type="range" min={50} max={150} step={5} value={filter[key]} onChange={(e) => setReaderPrefs({ pageFilter: { ...filter, [key]: Number(e.target.value) } })} />
                </label>
              ))}
              <button type="button" onClick={() => setReaderPrefs({ pageFilter: cleanFilter(null) })}>
                {cft('reset')}
              </button>
            </>
          )}
          <p className="muted small">{cft('pad')}</p>
        </div>
      )}
      <span className="sr" role="status">
        {turning ? cft('auto.on', { count: turnSeconds }) : ''}
      </span>
      {rest.due && (
        <div className="comfort-break" role="status">
          <span>{cft('break.due', { count: breakEvery })}</span>
          <button type="button" onClick={rest.dismiss}>
            {cft('break.dismiss')}
          </button>
        </div>
      )}
    </div>
  )
}

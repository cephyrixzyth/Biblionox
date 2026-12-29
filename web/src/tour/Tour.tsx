import type { BiblionoxClient, SessionUser } from '@biblionox/api-client'
import { X } from 'lucide-react'
import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from 'react'
import { href, navigate, type Route } from '../router'
import { claimTour, endTour, goToStep, offerTour, startTour, useTour } from './state'
import { partsFor, placeCard, TOUR_VERSION, unseenParts, type Box, type TourPart, type TourStep } from './steps'
import { w } from './strings'

/** Phones, tablets and narrow windows, where the menu is a sheet: the same width as in styles.css. */
export const NARROW = '(max-width: 900px)'
const isNarrow = () => typeof window.matchMedia === 'function' && window.matchMedia(NARROW).matches

const localKey = (userId: string) => `biblionox.tour.${userId}`

function localSeen(userId: string): Record<string, number> {
  try {
    return (JSON.parse(localStorage.getItem(localKey(userId)) ?? '{}') as Record<string, number>) ?? {}
  } catch {
    return {}
  }
}

/**
 * Remembers that this person answered the welcome question, on the server so it follows them to
 * other devices, and in this browser in case the server can't be reached just now.
 */
function markSeen(client: BiblionoxClient, userId: string, parts: TourPart[]) {
  const seen = Object.fromEntries(parts.map((p) => [p, TOUR_VERSION[p]]))
  localStorage.setItem(localKey(userId), JSON.stringify({ ...localSeen(userId), ...seen }))
  void client.savePreferences({ tour: seen }).catch(() => undefined)
}

/**
 * The first-run walkthrough. Offers itself once to each person after they first sign in (admins
 * are offered the server part as well), and runs when started from the profile menu.
 */
export function TourHost({ client, user, seen, route }: { client: BiblionoxClient; user: SessionUser; /** What the server remembers; undefined until it has answered. */ seen: Record<string, number> | null | undefined; route: Route }) {
  const { offer, run } = useTour()
  const asked = useRef<string | null>(null)

  // Nobody else's walkthrough carries over when the person changes.
  useEffect(() => claimTour(user.id), [user.id])

  useEffect(() => {
    // Not over a book someone opened from a link or an assistant waiting for a yes or no, and not in
    // kids mode, where most of it is hidden.
    if (asked.current === user.id || user.kidsMode || route.name === 'read' || route.name === 'connect') return
    const unseen = unseenParts(user.role, seen && { ...seen, ...localSeen(user.id) })
    if (!seen) return
    asked.current = user.id
    if (unseen.length) offerTour(partsFor(user.role))
    // An answer that never reached the server (it was offline) is sent again.
    else if (unseenParts(user.role, seen).length) markSeen(client, user.id, partsFor(user.role))
  }, [client, user.id, user.role, user.kidsMode, seen, route.name])

  if (offer) {
    const answer = (parts: TourPart[] | null) => {
      markSeen(client, user.id, offer)
      if (parts) startTour(parts)
      else endTour()
    }
    return <Welcome name={user.username} parts={offer} onAnswer={answer} />
  }
  if (run) return <Steps key={run.steps[run.index].id} step={run.steps[run.index]} index={run.index} total={run.steps.length} showPart={run.parts.length > 1} route={route} />
  return null
}

/** Keeps Tab inside the box, as a dialog should. */
function trapTab(e: ReactKeyboardEvent<HTMLElement>) {
  if (e.key !== 'Tab') return
  const stops = [...e.currentTarget.querySelectorAll<HTMLElement>('button, a[href]')]
  if (!stops.length) return
  const first = stops[0]
  const last = stops[stops.length - 1]
  const at = document.activeElement
  if (e.shiftKey && (at === first || at === e.currentTarget)) {
    e.preventDefault()
    last.focus()
  } else if (!e.shiftKey && at === last) {
    e.preventDefault()
    first.focus()
  }
}

function Welcome({ name, parts, onAnswer }: { name: string; parts: TourPart[]; onAnswer: (parts: TourPart[] | null) => void }) {
  const box = useRef<HTMLDivElement>(null)
  const both = parts.includes('admin') && parts.includes('user')
  useEffect(() => box.current?.focus(), [])
  return (
    <div className="tour-layer dim">
      <div
        ref={box}
        className="tour-card tour-welcome"
        role="dialog"
        aria-modal="true"
        aria-labelledby="tour-title"
        aria-describedby="tour-text"
        tabIndex={-1}
        onKeyDown={(e) => {
          trapTab(e)
          if (e.key === 'Escape') onAnswer(null)
        }}
      >
        <h2 id="tour-title">{w('welcome.title', { name })}</h2>
        <div id="tour-text">
          <p>{w(parts.includes('admin') ? 'welcome.admin' : 'welcome.user')}</p>
          <p className="muted">{w('welcome.later')}</p>
        </div>
        <div className="tour-actions">
          <button type="button" className="primary" onClick={() => onAnswer(parts)}>
            {w(both ? 'welcome.full' : 'welcome.start')}
          </button>
          {both && (
            <>
              <button type="button" onClick={() => onAnswer(['admin'])}>
                {w('welcome.adminOnly')}
              </button>
              <button type="button" onClick={() => onAnswer(['user'])}>
                {w('welcome.userOnly')}
              </button>
            </>
          )}
          <button type="button" onClick={() => onAnswer(null)}>
            {w('welcome.skip')}
          </button>
        </div>
      </div>
    </div>
  )
}

/** The target's place on screen, or null when it isn't there or isn't in view. */
function boxOf(selector: string | undefined): Box | null {
  const el = selector ? document.querySelector<HTMLElement>(selector) : null
  if (!el) return null
  const r = el.getBoundingClientRect()
  if (r.width < 1 || r.height < 1 || getComputedStyle(el).visibility === 'hidden') return null
  const left = Math.max(0, r.left)
  const top = Math.max(0, r.top)
  const width = Math.min(window.innerWidth, r.right) - left
  const height = Math.min(window.innerHeight, r.bottom) - top
  return width < 1 || height < 1 ? null : { left: Math.round(left), top: Math.round(top), width: Math.round(width), height: Math.round(height) }
}

const sameBox = (a: Box | null, b: Box | null) => a === b || (!!a && !!b && a.left === b.left && a.top === b.top && a.width === b.width && a.height === b.height)

export const targetOf = (step: TourStep) => (step.group ? `[data-tour="group-${step.group}"]` : step.target)

function Steps({ step, index, total, showPart, route }: { step: TourStep; index: number; total: number; showPart: boolean; route: Route }) {
  const card = useRef<HTMLDivElement>(null)
  const [box, setBox] = useState<Box | null>(null)
  const [at, setAt] = useState<{ left: number; top: number } | null>(null)
  const selector = targetOf(step)
  const last = index === total - 1

  // The page this step talks about shows behind it.
  useEffect(() => {
    if (!step.page) return
    const there = step.page === 'home' ? route.name === 'home' : route.name === 'page' && route.page === step.page
    if (!there) navigate(step.page === 'home' ? href.home() : href.page(step.page))
  }, [step.id])

  // Pages load, menus slide and windows resize, so the target is followed rather than measured once.
  useEffect(() => {
    let frame = 0
    let shown = false
    const follow = () => {
      const el = selector ? document.querySelector<HTMLElement>(selector) : null
      if (el && !shown && step.group) {
        shown = true
        el.scrollIntoView?.({ block: 'nearest' })
      }
      const next = boxOf(selector)
      setBox((old) => (sameBox(old, next) ? old : next))
      frame = requestAnimationFrame(follow)
    }
    follow()
    return () => cancelAnimationFrame(frame)
  }, [selector])

  useLayoutEffect(() => {
    const el = card.current
    if (!el) return
    const next = placeCard(box, { width: el.offsetWidth, height: el.offsetHeight }, { width: window.innerWidth, height: window.innerHeight })
    setAt((old) => (old && old.left === next.left && old.top === next.top ? old : next))
  }, [box, step.id])

  useEffect(() => card.current?.focus(), [])

  const finish = () => {
    endTour()
    navigate(href.home())
    document.getElementById('main')?.focus()
  }
  const next = () => (last ? finish() : goToStep(index + 1))
  const back = () => goToStep(index - 1)

  // The keys work wherever the focus has got to.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.ctrlKey || e.metaKey || e.altKey) return
      if (e.key === 'Escape') endTour()
      else if (e.key === 'ArrowRight') next()
      else if (e.key === 'ArrowLeft' && index > 0) back()
      else return
      e.preventDefault()
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  })

  // A little room around small targets; the page itself is shown edge to edge.
  const pad = box && step.target !== '#main' ? 4 : 0
  return (
    <div className={box ? 'tour-layer' : 'tour-layer dim'}>
      {box && <div className="tour-hole" style={{ left: box.left - pad, top: box.top - pad, width: box.width + pad * 2, height: box.height + pad * 2 }} />}
      <div
        ref={card}
        className="tour-card"
        role="dialog"
        aria-modal="true"
        aria-labelledby="tour-title"
        aria-describedby="tour-text"
        tabIndex={-1}
        style={at ? { left: at.left, top: at.top } : { left: 0, top: 0, opacity: 0 }}
        onKeyDown={trapTab}
      >
        <button type="button" className="icon-button tour-close" aria-label={w('end')} title={w('end')} onClick={endTour}>
          <X size={18} aria-hidden="true" />
        </button>
        <p className="tour-count muted">
          {showPart && <>{w(step.part === 'admin' ? 'part.admin' : 'part.user')} · </>}
          {w('count', { n: index + 1, total })}
        </p>
        <h2 id="tour-title">{w(step.title)}</h2>
        <p id="tour-text">{w(step.phoneText && isNarrow() ? step.phoneText : step.text)}</p>
        <div className="tour-actions">
          {index > 0 && (
            <button type="button" onClick={back}>
              {w('back')}
            </button>
          )}
          <button type="button" className="primary" onClick={next}>
            {w(last ? 'done' : 'next')}
          </button>
        </div>
      </div>
    </div>
  )
}

/** Whether the menu sheet should be open on a phone or tablet for the step showing now. */
export function useTourMenu(): boolean {
  const { run } = useTour()
  const [narrow, setNarrow] = useState(isNarrow)
  useEffect(() => {
    if (typeof window.matchMedia !== 'function') return
    const q = window.matchMedia(NARROW)
    const on = () => setNarrow(q.matches)
    q.addEventListener('change', on)
    return () => q.removeEventListener('change', on)
  }, [])
  return narrow && !!run?.steps[run.index].group
}

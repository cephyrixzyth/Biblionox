import { useSyncExternalStore } from 'react'
import { stepsFor, type TourPart, type TourStep } from './steps'

/**
 * The walkthrough's state, outside React so the menu, the profile menu and the command palette can
 * start it or follow it without threading props through the app.
 */
export interface TourState {
  /** The welcome question is showing, for these parts. */
  offer: TourPart[] | null
  /** The walkthrough is running. */
  run: { parts: TourPart[]; steps: TourStep[]; index: number } | null
}

let state: TourState = { offer: null, run: null }
const listeners = new Set<() => void>()

function set(next: TourState) {
  state = next
  listeners.forEach((l) => l())
}

export const tourState = () => state

let owner: string | null = null
/** Called when a person's session starts: a walkthrough left open by someone else is closed. */
export function claimTour(userId: string) {
  if (owner !== userId) endTour()
  owner = userId
}

/** Shows the welcome question: take the walkthrough, or skip it. */
export function offerTour(parts: TourPart[]) {
  if (parts.length) set({ offer: parts, run: null })
}

export function startTour(parts: TourPart[]) {
  const steps = stepsFor(parts)
  set({ offer: null, run: steps.length ? { parts, steps, index: 0 } : null })
}

/** Moves to another step; past the last one the walkthrough ends. Returns whether it is still running. */
export function goToStep(index: number): boolean {
  if (!state.run) return false
  if (index >= state.run.steps.length) {
    endTour()
    return false
  }
  set({ ...state, run: { ...state.run, index: Math.max(0, index) } })
  return true
}

export function endTour() {
  if (state.offer || state.run) set({ offer: null, run: null })
}

export function useTour(): TourState {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l)
      return () => listeners.delete(l)
    },
    () => state
  )
}

/** The step showing now, if the walkthrough is running. */
export function useTourStep(): TourStep | null {
  const { run } = useTour()
  return run ? run.steps[run.index] : null
}

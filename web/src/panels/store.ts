import type { BiblionoxClient } from '@biblionox/api-client'
import { useSyncExternalStore } from 'react'
import { cleanLayout, type Layout, type NamedLayout, type Screen } from './layout'

/** What is kept for one screen: how it is now, the name of the layout that came from, and saved ones. */
export interface ScreenLayouts {
  now: Layout | null
  name: string | null
  saved: NamedLayout[]
}
type All = Partial<Record<Screen, ScreenLayouts>>

const KEY = 'biblionox.layouts'
const NONE: ScreenLayouts = { now: null, name: null, saved: [] }
const listeners = new Set<() => void>()
let client: BiblionoxClient | null = null
let timer: ReturnType<typeof setTimeout> | null = null
let changed = new Set<Screen>()

function clean(input: unknown): All {
  const all: All = {}
  if (!input || typeof input !== 'object') return all
  for (const screen of ['home', 'book', 'player'] as const) {
    const raw = (input as Record<string, unknown>)[screen] as Partial<ScreenLayouts> | undefined
    if (!raw || typeof raw !== 'object') continue
    all[screen] = {
      now: raw.now ? cleanLayout(raw.now) : null,
      name: typeof raw.name === 'string' ? raw.name : null,
      saved: (Array.isArray(raw.saved) ? raw.saved : []).filter((s) => s && typeof s.name === 'string').map((s) => ({ name: s.name, layout: cleanLayout(s.layout) }))
    }
  }
  return all
}

function load(): All {
  try {
    return clean(JSON.parse(localStorage.getItem(KEY) ?? 'null'))
  } catch {
    return {}
  }
}
let all = load()

function publish(next: All) {
  all = next
  localStorage.setItem(KEY, JSON.stringify(all))
  listeners.forEach((l) => l())
}

function send() {
  timer = null
  if (!client || !changed.size) return
  const patch = Object.fromEntries([...changed].map((s) => [s, all[s]]))
  changed = new Set()
  void client.savePreferences({ layouts: patch }).catch(() => undefined)
}

export function setLayouts(screen: Screen, next: ScreenLayouts) {
  publish({ ...all, [screen]: next })
  if (!client) return
  changed.add(screen)
  // A moment later, so dragging an edge doesn't send a request per step.
  if (timer) clearTimeout(timer)
  timer = setTimeout(send, 800)
}

export const layoutsOf = (screen: Screen): ScreenLayouts => all[screen] ?? NONE

export function useLayouts(screen: Screen): ScreenLayouts {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l)
      return () => listeners.delete(l)
    },
    () => layoutsOf(screen)
  )
}

/** After signing in: the account's layouts take the place of what this browser had. */
export function syncLayouts(c: BiblionoxClient, server: Record<string, unknown> | undefined) {
  client = c
  // An older server doesn't keep layouts; then they stay in this browser.
  if (server) publish(clean(server))
}

export function stopLayouts() {
  if (timer) {
    clearTimeout(timer)
    send()
  }
  client = null
}
/** Signing out leaves nothing of one person's for the next. */
export function forgetLayouts() {
  if (timer) clearTimeout(timer)
  timer = null
  changed = new Set()
  publish({})
}

// The screen that is open offers its layouts to the command palette.
export interface PanelCommand {
  id: string
  label: string
  run: () => void
}
let commands: PanelCommand[] = []
export function setPanelCommands(next: PanelCommand[]) {
  commands = next
}
export const panelCommands = () => commands

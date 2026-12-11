import type { BiblionoxClient } from '@biblionox/api-client'
import * as AppIntents from 'expo-app-intents'
import * as QuickActions from 'expo-quick-actions'
import { router } from 'expo-router'
import { useEffect } from 'react'
import { Platform } from 'react-native'
import { t } from './i18n'
import { pauseListening, resumeListening } from './resume'

/** What Siri, Shortcuts, Android App Actions and the home screen icon menu can ask for. */
export type ShortcutAction = { kind: 'resume' } | { kind: 'pause' } | { kind: 'search'; query?: string } | { kind: 'downloads' } | { kind: 'notifications' }

export async function runShortcut(client: BiblionoxClient, action: ShortcutAction): Promise<void> {
  switch (action.kind) {
    case 'resume': {
      const workId = await resumeListening(client)
      router.push(workId ? '/player' : '/')
      return
    }
    case 'pause':
      return pauseListening()
    case 'search':
      router.push(action.query ? { pathname: '/search', params: { q: action.query } } : '/search')
      return
    case 'downloads':
      router.push('/downloads')
      return
    case 'notifications':
      router.push('/notifications')
      return
  }
}

/** Siri and Shortcuts hand their requests over by these names (see app-intents/BiblionoxIntents.swift). */
export function actionForIntent(name: string, params: Record<string, unknown>): ShortcutAction | null {
  switch (name) {
    case 'resumeListening':
      return { kind: 'resume' }
    case 'pauseListening':
      return { kind: 'pause' }
    case 'searchLibrary':
      return { kind: 'search', query: typeof params.query === 'string' ? params.query : undefined }
    case 'openDownloads':
      return { kind: 'downloads' }
    case 'openNotifications':
      return { kind: 'notifications' }
    default:
      return null
  }
}

/** The long-press menu on the app icon. */
export function setQuickActions() {
  void QuickActions.setItems([
    { id: 'resume', title: t('shortcut.resume'), icon: Platform.OS === 'ios' ? 'symbol:headphones' : undefined, params: { kind: 'resume' } },
    { id: 'search', title: t('shortcut.search'), icon: Platform.OS === 'ios' ? 'search' : undefined, params: { kind: 'search' } },
    { id: 'downloads', title: t('shortcut.downloads'), icon: Platform.OS === 'ios' ? 'symbol:arrow.down.circle' : undefined, params: { kind: 'downloads' } },
    { id: 'notifications', title: t('shortcut.notifications'), icon: Platform.OS === 'ios' ? 'symbol:bell' : undefined, params: { kind: 'notifications' } }
  ]).catch(() => undefined)
}

function quickAction(a: QuickActions.Action | null): ShortcutAction | null {
  const kind = a?.params?.kind
  return kind === 'resume' || kind === 'search' || kind === 'downloads' || kind === 'notifications' ? { kind } : null
}

/**
 * Listens for shortcuts once signed in. Siri requests wait in a queue on the phone until this
 * runs, and each is removed only after it was carried out, so none is lost or done twice.
 */
export function useShortcuts(client: BiblionoxClient, signedIn: boolean) {
  useEffect(() => {
    if (!signedIn) return
    setQuickActions()
    const first = quickAction(QuickActions.initial ?? null)
    if (first) void runShortcut(client, first).catch(() => undefined)
    const sub = QuickActions.addListener((a) => {
      const action = quickAction(a)
      if (action) void runShortcut(client, action).catch(() => undefined)
    })
    return () => sub.remove()
  }, [client, signedIn])

  AppIntents.useAppIntents(async (pending) => {
    if (!signedIn) return
    for (const invocation of pending) {
      const action = actionForIntent(invocation.name, invocation.params)
      try {
        if (action) await runShortcut(client, action)
        await AppIntents.removePendingInvocationAsync(invocation.id)
      } catch {
        // Stays queued and is tried again the next time the app opens.
      }
    }
  })
}

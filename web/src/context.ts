import type { BiblionoxClient, SessionUser } from '@biblionox/api-client'
import { createContext, useContext } from 'react'

export interface AppState {
  client: BiblionoxClient
  user: SessionUser
  signOut: () => void
  /** Replaces the signed-in person's details (after kids mode changes, say). */
  updateUser?: (user: SessionUser) => void
}

export const AppContext = createContext<AppState | null>(null)

export function useApp(): AppState {
  const v = useContext(AppContext)
  if (!v) throw new Error('useApp outside AppContext')
  return v
}

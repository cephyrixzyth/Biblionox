/** Visible text for the Hellfiles bridge. */
import { catalogue } from '../i18n'
import en from '../i18n/locales/en/hellfiles.json'

export type HellfilesKey = keyof typeof en

export const hf = catalogue<HellfilesKey>('hellfiles', en)

export const ACTIVE = ['queued', 'sending', 'waiting', 'collecting']

export function bytes(n: number | null | undefined) {
  if (n == null) return ''
  const sign = n < 0 ? '-' : ''
  let v = Math.abs(n)
  for (const unit of ['B', 'KB', 'MB', 'GB']) {
    if (v < 1024 || unit === 'GB') return `${sign}${unit === 'B' ? v : v.toFixed(1)} ${unit}`
    v /= 1024
  }
  return `${sign}${v} TB`
}

export interface Run {
  id: string
  kind: string
  action: string
  status: string
  holdingId: string | null
  fileId: string | null
  flowName: string | null
  name: string
  resultName: string | null
  originalSize: number | null
  finalSize: number | null
  progress: number
  summary: string | null
  error: string | null
  createdAt: string
  finishedAt: string | null
}

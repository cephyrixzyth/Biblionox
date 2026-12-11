/** Visible text for the acquisition pages (wanted, downloads, requests, sources). */
import { catalogue } from '../i18n'
import en from '../i18n/locales/en/acquire.json'

export type AcquireKey = keyof typeof en

export const a = catalogue<AcquireKey>('acquire', en)

export const FORMATS = ['ebook', 'audiobook', 'comic'] as const
export type Format = (typeof FORMATS)[number]

export const when = (d: string | null) => (d ? new Date(d).toLocaleString() : '')
export const sizeText = (bytes: number | null) => (bytes == null ? '' : bytes > 1e9 ? `${(bytes / 1e9).toFixed(1)} GB` : `${Math.max(0.1, bytes / 1e6).toFixed(1)} MB`)

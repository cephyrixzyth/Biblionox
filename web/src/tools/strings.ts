/** Visible text for the library tools pages, in one place so translations can follow. */
import { catalogue } from '../i18n'
import en from '../i18n/locales/en/tools.json'

export type ToolsKey = keyof typeof en

export const s = catalogue<ToolsKey>('tools', en)

import { catalogue } from '../i18n'
import en from '../i18n/locales/en/clips.json'

export type ClipKey = keyof typeof en

/** Text of audio clips and samples. */
export const clipText = catalogue<ClipKey>('clips', en)

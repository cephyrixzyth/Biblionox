import { catalogue } from '../i18n'
import en from '../i18n/locales/en/tags.json'

export type TagsKey = keyof typeof en

/** Text of links and tags that start a book. */
export const tg = catalogue<TagsKey>('tags', en)

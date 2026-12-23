/** Visible text for the community and achievements pages. */
import { catalogue } from '../i18n'
import en from '../i18n/locales/en/social.json'

export type SocialKey = keyof typeof en

export const s = catalogue<SocialKey>('social', en)

/** An achievement's name: tiered ones say their number, the rest have their own line. */
export function achievementName(key: string, target: number): string {
  const tier = /^(books|hours|streak|reviews|ratings)-\d+$/.exec(key)
  return tier ? s(`ach.${tier[1]}` as SocialKey, { count: target }) : s(`ach.${key}` as SocialKey)
}

import { decrypt, encrypt } from '../acquisition/secrets.js'
import type { Podcast } from '../model/index.js'

/** Adds the sign-in to requests for one site, and to no other. */
export type Sign = (url: string) => Record<string, string>

const bad = (message: string) => Object.assign(new Error(message), { name: 'BadInput' })

export interface FeedLogin {
  username: string
  password: string
}

/** Takes a sign-in out of an address such as https://me:secret@site/feed, or from its own fields. */
export function splitLogin(feedUrl: string, input: unknown): { url: string; login: FeedLogin | null } {
  const u = new URL(feedUrl)
  let login: FeedLogin | null = u.username || u.password ? { username: decodeURIComponent(u.username), password: decodeURIComponent(u.password) } : null
  u.username = ''
  u.password = ''
  if (input != null) {
    const { username, password } = input as Record<string, unknown>
    if (typeof username !== 'string' || typeof password !== 'string' || username.length > 200 || password.length > 500 || username.includes(':')) throw bad('Give the name and password for this feed')
    if (username || password) login = { username, password }
  }
  return { url: u.toString(), login }
}

export const signFor = (login: FeedLogin, home: string): Sign => {
  const site = new URL(home).origin
  const header = `Basic ${Buffer.from(`${login.username}:${login.password}`, 'utf8').toString('base64')}`
  return (url): Record<string, string> => (new URL(url).origin === site ? { Authorization: header } : {})
}

/** Kept with the site it was given for, so a feed that moves can't take the password along. */
export const sealLogin = (login: FeedLogin, home: string) => encrypt(JSON.stringify({ ...login, site: new URL(home).origin }))

export async function signOf(podcast: Podcast): Promise<Sign | undefined> {
  const sealed = podcast.get('login') as string | null
  if (!sealed) return undefined
  const { site, ...login } = JSON.parse(await decrypt(sealed)) as FeedLogin & { site: string }
  return signFor(login, site)
}

import { User } from '../model/index.js'
import { getAuthConfig } from './config.js'
import { directorySignIn } from './ldap.js'
import { authenticateToken, checkPassword, hasTwoFactor } from './index.js'

/**
 * Sign-in for apps that can only send a username and password (legacy apps, e-readers using
 * HTTP Basic). An API key works in place of the password. People with two-step sign-in must
 * use an API key, since these apps can't ask for a code.
 */
export async function legacySignIn(username: string, password: string): Promise<User | null> {
  if (!username) return null
  if (password.startsWith('bnx_')) {
    const who = await authenticateToken(password)
    return who?.apiKey && who.user.get('username') === username ? who.user : null
  }
  const user = await User.findOne({ where: { username } })
  // An unknown or turned-off account still takes as long as a wrong password, so the answer
  // time doesn't give away which user names exist.
  const usable = user && !user.get('disabled') && user.get('passwordHash') ? user : null
  const own = await checkPassword(usable, password)
  const cfg = await getAuthConfig()
  if (own && usable && (cfg.passwordLogin || usable.get('role') === 'admin')) return hasTwoFactor(usable) ? null : usable
  if (!cfg.ldap.enabled) return null
  const found = await directorySignIn(username, password).catch(() => null)
  return found && !found.get('disabled') && !hasTwoFactor(found) ? found : null
}

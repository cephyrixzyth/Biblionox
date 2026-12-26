import { isIP } from 'node:net'
import type { Sequelize } from 'sequelize'
import { getAuthConfig } from '../auth/config.js'
import { hasTwoFactor } from '../auth/index.js'
import { User } from '../model/index.js'
import { say } from '../i18n/index.js'
import { isInnerAddress } from '../net/guard.js'
import { backupsSupported, listBackups } from './backup.js'
import type { Check } from './doctor.js'

const RECENT_BACKUP_DAYS = 8

/** Whether an address looks like one people use from outside: a public IP, or a name with a real ending. */
export function looksPublic(url: string): boolean {
  let host: string
  try {
    host = new URL(url).hostname.replace(/^\[|\]$/g, '')
  } catch {
    return false
  }
  if (isIP(host)) return !isInnerAddress(host)
  return host.includes('.') && !/(^|\.)(localhost|local|internal|lan|home\.arpa)$/i.test(host)
}

/**
 * Whether a proxy entry covers far more than a proxy needs. A container network is often a /16,
 * so that much is let through; whole private ranges and wide pieces of the internet are not.
 */
export function tooWide(entry: string): boolean {
  const [address, bits] = entry.trim().split('/')
  const kind = isIP(address)
  if (!kind) return ['uniquelocal', 'linklocal'].includes(entry.trim().toLowerCase())
  if (bits === undefined) return false
  // A mask written out (255.255.0.0) is counted as bits.
  const length = isIP(bits) === 4 ? bits.split('.').reduce((n, part) => n + Number(part).toString(2).replace(/0/g, '').length, 0) : Number(bits)
  return kind === 4 ? length < (isInnerAddress(address) ? 16 : 24) : length < 64
}

/** What matters once the server can be reached from the internet, each with a plain next step. */
export async function internetChecks(sequelize: Sequelize, env: NodeJS.ProcessEnv = process.env): Promise<Check[]> {
  const group = 'internet' as const
  const checks: Check[] = []

  const url = env.PUBLIC_URL?.trim() ?? ''
  const open = looksPublic(url)
  if (/^https:\/\//i.test(url)) checks.push({ group, name: say('HTTPS address'), status: 'ok', detail: url })
  else if (open) {
    checks.push({ group, name: say('HTTPS address'), status: 'warn', detail: say('{url} is not https, so passwords and books can be read on the way', { url }), fix: say('Put a reverse proxy with a certificate in front of the server and set PUBLIC_URL to its https:// address.') })
  } else {
    checks.push({ group, name: say('HTTPS address'), status: 'info', detail: url ? say('{url} is an address for your own network', { url }) : say('PUBLIC_URL is not set'), fix: say('Fine at home. Before opening the server to the internet, put it behind https and set PUBLIC_URL to that address.') })
  }

  const trust = env.TRUST_PROXY?.trim() ?? ''
  const wideTrust = trust === 'true' || (!/^\d+$/.test(trust) && trust.split(',').some(tooWide))
  checks.push(
    wideTrust
      ? { group, name: say('Trusted proxies'), status: 'warn', detail: say('TRUST_PROXY is {value}: visitors can make up the address they come from, and so get around the limit on wrong passwords', { value: trust }), fix: say("Set TRUST_PROXY to the number of proxies in front of the server (usually 1), or to the proxy's own address.") }
      : { group, name: say('Trusted proxies'), status: 'ok', detail: trust ? `TRUST_PROXY=${trust}` : say('None') }
  )

  const { proxy } = await getAuthConfig()
  if (proxy.enabled) {
    const wide = proxy.trustedProxies.filter(tooWide)
    checks.push(
      wide.length
        ? { group, name: say('Reverse proxy sign-in'), status: 'fail', detail: say('{addresses} may say who is signing in. Anyone at those addresses can sign in as anyone, admins included', { addresses: wide.join(', ') }), fix: say("Under Admin → Sign-in, list only the sign-in portal's own address.") }
        : { group, name: say('Reverse proxy sign-in'), status: 'ok', detail: proxy.trustedProxies.length ? say('Only from {addresses}', { addresses: proxy.trustedProxies.join(', ') }) : say('No address may do this yet') }
    )
  }

  const admins = await User.findAll({ where: { role: 'admin' }, order: [['username', 'ASC']] })
  // Admins without a password come in through the sign-on provider, which has its own second step.
  const bare = admins.filter((u) => !u.get('disabled') && u.get('passwordHash') && !hasTwoFactor(u)).map((u) => u.get('username') as string)
  checks.push(
    bare.length
      ? {
          group,
          name: say('Two-step sign-in for admins'),
          status: open ? 'warn' : 'info',
          detail: bare.length > 5 ? say('Off for {names} and {count} more', { names: bare.slice(0, 5).join(', '), count: bare.length - 5 }) : say('Off for {names}', { names: bare.join(', ') }),
          fix: say('Each admin can turn it on under Account.')
        }
      : { group, name: say('Two-step sign-in for admins'), status: 'ok', detail: say('On for every admin with a password') }
  )

  if (!backupsSupported(sequelize)) {
    checks.push({ group, name: say('Recent backup'), status: 'info', detail: say("Biblionox can't see backups of a {database} database", { database: sequelize.getDialect() }), fix: say("Make sure the database's own backup tool runs on a schedule.") })
  } else {
    const [latest] = await listBackups()
    const days = latest ? Math.floor((Date.now() - new Date(latest.at).getTime()) / 86_400_000) : null
    checks.push(
      days !== null && days <= RECENT_BACKUP_DAYS
        ? { group, name: say('Recent backup'), status: 'ok', detail: days < 1 ? say('{name}, made today', { name: latest.name }) : say('{name}, days old: {days}', { name: latest.name, days }) }
        : { group, name: say('Recent backup'), status: 'warn', detail: days === null ? say('No backup has been made in the app') : say('The latest is {days} days old', { days }), fix: say('Make one under Admin → Backups, and choose a schedule there. Ignore this if something else backs up the data folder.') }
    )
  }
  return checks
}

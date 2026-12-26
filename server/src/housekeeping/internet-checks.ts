import { isIP } from 'node:net'
import type { Sequelize } from 'sequelize'
import { getAuthConfig } from '../auth/config.js'
import { hasTwoFactor } from '../auth/index.js'
import { User } from '../model/index.js'
import { isInnerAddress } from '../net/guard.js'
import { backupsSupported, listBackups } from './backup.js'
import type { DoctorCheck } from './doctor.js'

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
export async function internetChecks(sequelize: Sequelize, env: NodeJS.ProcessEnv = process.env): Promise<DoctorCheck[]> {
  const group = 'internet' as const
  const checks: DoctorCheck[] = []

  const url = env.PUBLIC_URL?.trim() ?? ''
  const open = looksPublic(url)
  if (/^https:\/\//i.test(url)) checks.push({ group, name: 'HTTPS address', status: 'ok', detail: url })
  else if (open) {
    checks.push({ group, name: 'HTTPS address', status: 'warn', detail: `${url} is not https, so passwords and books can be read on the way`, fix: 'Put a reverse proxy with a certificate in front of the server and set PUBLIC_URL to its https:// address.' })
  } else {
    checks.push({ group, name: 'HTTPS address', status: 'info', detail: url ? `${url} is an address for your own network` : 'PUBLIC_URL is not set', fix: 'Fine at home. Before opening the server to the internet, put it behind https and set PUBLIC_URL to that address.' })
  }

  const trust = env.TRUST_PROXY?.trim() ?? ''
  const wideTrust = trust === 'true' || (!/^\d+$/.test(trust) && trust.split(',').some(tooWide))
  checks.push(
    wideTrust
      ? { group, name: 'Trusted proxies', status: 'warn', detail: `TRUST_PROXY is ${trust}: visitors can make up the address they come from, and so get around the limit on wrong passwords`, fix: "Set TRUST_PROXY to the number of proxies in front of the server (usually 1), or to the proxy's own address." }
      : { group, name: 'Trusted proxies', status: 'ok', detail: trust ? `TRUST_PROXY is ${trust}` : 'None' }
  )

  const { proxy } = await getAuthConfig()
  if (proxy.enabled) {
    const wide = proxy.trustedProxies.filter(tooWide)
    checks.push(
      wide.length
        ? { group, name: 'Reverse proxy sign-in', status: 'fail', detail: `${wide.join(', ')} may say who is signing in. Anyone at those addresses can sign in as anyone, admins included`, fix: "Under Admin → Sign-in, list only the sign-in portal's own address." }
        : { group, name: 'Reverse proxy sign-in', status: 'ok', detail: `Only from ${proxy.trustedProxies.join(', ') || 'nowhere yet'}` }
    )
  }

  const admins = await User.findAll({ where: { role: 'admin' }, order: [['username', 'ASC']] })
  // Admins without a password come in through the sign-on provider, which has its own second step.
  const bare = admins.filter((u) => !u.get('disabled') && u.get('passwordHash') && !hasTwoFactor(u)).map((u) => u.get('username') as string)
  checks.push(
    bare.length
      ? {
          group,
          name: 'Two-step sign-in for admins',
          status: open ? 'warn' : 'info',
          detail: `Off for ${bare.slice(0, 5).join(', ')}${bare.length > 5 ? ` and ${bare.length - 5} more` : ''}`,
          fix: 'Each admin can turn it on under Account.'
        }
      : { group, name: 'Two-step sign-in for admins', status: 'ok', detail: 'On for every admin with a password' }
  )

  if (!backupsSupported(sequelize)) {
    checks.push({ group, name: 'Recent backup', status: 'info', detail: `Biblionox can't see backups of a ${sequelize.getDialect()} database`, fix: "Make sure the database's own backup tool runs on a schedule." })
  } else {
    const [latest] = await listBackups()
    const days = latest ? Math.floor((Date.now() - new Date(latest.at).getTime()) / 86_400_000) : null
    checks.push(
      days !== null && days <= RECENT_BACKUP_DAYS
        ? { group, name: 'Recent backup', status: 'ok', detail: `${latest.name}, ${days < 1 ? 'made today' : `${days} day(s) old`}` }
        : { group, name: 'Recent backup', status: 'warn', detail: days === null ? 'No backup has been made in the app' : `The latest is ${days} days old`, fix: 'Make one under Admin → Backups, and choose a schedule there. Ignore this if something else backs up the data folder.' }
    )
  }
  return checks
}

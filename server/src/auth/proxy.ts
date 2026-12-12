import { BlockList, isIPv4, isIPv6 } from 'node:net'
import type { Request } from 'express'
import { User } from '../model/index.js'
import { getAuthConfig, hasRoleGroups, roleFromGroups, type ProxyConfig } from './config.js'

// Sign-in by a reverse proxy that has already checked who someone is and passes their
// username in a header. The header only counts when the request comes straight from one of
// the proxy addresses the admin listed, so nobody else can set it.

let cachedList: { key: string; list: BlockList } | null = null

function trusted(cfg: ProxyConfig): BlockList {
  const key = cfg.trustedProxies.join(',')
  if (cachedList?.key === key) return cachedList.list
  const list = new BlockList()
  for (const entry of cfg.trustedProxies) {
    const [addr, bits] = entry.split('/')
    const type = isIPv4(addr) ? 'ipv4' : 'ipv6'
    if (bits !== undefined) list.addSubnet(addr, Number(bits), type)
    else list.addAddress(addr, type)
  }
  cachedList = { key, list }
  return list
}

export function fromTrustedProxy(cfg: ProxyConfig, remote: string | undefined): boolean {
  if (!remote) return false
  const addr = remote.replace(/^::ffff:(?=\d+\.)/, '')
  if (isIPv4(addr)) return trusted(cfg).check(addr, 'ipv4')
  if (isIPv6(addr)) return trusted(cfg).check(addr, 'ipv6')
  return false
}

/** The person a trusted proxy says is signed in, making their account if the admin allows it. */
export async function proxyUser(req: Request): Promise<User | null> {
  const cfg = (await getAuthConfig()).proxy
  if (!cfg.enabled) return null
  const name = req.get(cfg.header)?.trim()
  if (!name) return null
  // The address of the connection itself, never X-Forwarded-For, which anyone can send.
  if (!fromTrustedProxy(cfg, req.socket.remoteAddress)) return null
  const groups = (req.get(cfg.groupsHeader) ?? '')
    .split(/[,;|]/)
    .map((g) => g.trim())
    .filter(Boolean)
  const mapped = hasRoleGroups(cfg.roleGroups) ? roleFromGroups(groups, cfg.roleGroups) : null
  let user = await User.findOne({ where: { username: name.slice(0, 100) } })
  if (!user) {
    if (!cfg.autoCreate) return null
    if (hasRoleGroups(cfg.roleGroups) && !mapped) return null
    user = await User.create({ username: name.slice(0, 100), role: mapped ?? 'user' })
  } else if (mapped && mapped !== user.get('role')) {
    await user.update({ role: mapped })
  }
  return user.get('disabled') ? null : user
}

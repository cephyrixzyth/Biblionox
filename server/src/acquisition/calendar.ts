import { randomBytes } from 'node:crypto'
import { Op } from 'sequelize'
import type { Access } from '../auth/access.js'
import { visibleWanted } from '../auth/listed.js'
import { Setting, WantedItem } from '../model/index.js'
import { wantedJson } from './wanted.js'

const TOKEN_PREFIX = 'calendarToken:'

/** A private feed address for one user. Asking again keeps the same token unless renew is set. */
export async function calendarToken(userId: string, renew = false) {
  const mine = await Setting.findAll({ where: { key: { [Op.like]: `${TOKEN_PREFIX}%` }, value: userId } })
  if (mine.length && !renew) return (mine[0].get('key') as string).slice(TOKEN_PREFIX.length)
  for (const m of mine) await m.destroy()
  const token = randomBytes(24).toString('base64url')
  await Setting.create({ key: TOKEN_PREFIX + token, value: userId })
  return token
}

export async function userForCalendarToken(token: string): Promise<string | null> {
  if (!/^[\w-]{20,64}$/.test(token)) return null
  return ((await Setting.findByPk(TOKEN_PREFIX + token))?.get('value') as string) ?? null
}

/** Wanted and upcoming books with a release date that this person may see, between two dates (inclusive). */
export async function calendarEntries(access: Access, from: string, to: string) {
  const rows = await WantedItem.findAll({
    where: { releaseDate: { [Op.gte]: from, [Op.lte]: to }, status: { [Op.ne]: 'ignored' } },
    order: [['releaseDate', 'ASC']],
    limit: 1000
  })
  return Promise.all((await visibleWanted(access, rows)).map(wantedJson))
}

const icsText = (s: string) => s.replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/\r?\n/g, '\\n')

/** Folds lines longer than 75 octets, as iCalendar requires. */
function fold(line: string) {
  const out: string[] = []
  let rest = line
  while (Buffer.byteLength(rest) > 75) {
    let cut = 75
    while (Buffer.byteLength(rest.slice(0, cut)) > 75) cut--
    out.push(rest.slice(0, cut))
    rest = ' ' + rest.slice(cut)
  }
  out.push(rest)
  return out.join('\r\n')
}

export function toIcs(entries: Awaited<ReturnType<typeof calendarEntries>>, appName: string, now = new Date()) {
  const stamp = now.toISOString().replace(/[-:]/g, '').replace(/\.\d+/, '')
  const lines = ['BEGIN:VCALENDAR', 'VERSION:2.0', `PRODID:-//${appName}//Release calendar//EN`, 'CALSCALE:GREGORIAN', `X-WR-CALNAME:${icsText(`${appName} releases`)}`]
  for (const e of entries) {
    if (!e.releaseDate) continue
    const day = (e.releaseDate as string).replace(/-/g, '')
    const next = new Date(`${e.releaseDate}T00:00:00Z`)
    next.setUTCDate(next.getUTCDate() + 1)
    const by = e.authors.length ? ` by ${e.authors.join(', ')}` : ''
    lines.push(
      'BEGIN:VEVENT',
      `UID:${e.id}@${appName.toLowerCase()}`,
      `DTSTAMP:${stamp}`,
      `DTSTART;VALUE=DATE:${day}`,
      `DTEND;VALUE=DATE:${next.toISOString().slice(0, 10).replace(/-/g, '')}`,
      `SUMMARY:${icsText(`${e.title}${by} (${e.format})`)}`,
      `DESCRIPTION:${icsText(`Status: ${e.status}${e.series ? `\nSeries: ${e.series}${e.position ? ` #${e.position}` : ''}` : ''}`)}`,
      'TRANSP:TRANSPARENT',
      'END:VEVENT'
    )
  }
  lines.push('END:VCALENDAR')
  return lines.map(fold).join('\r\n') + '\r\n'
}

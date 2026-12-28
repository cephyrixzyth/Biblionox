import { Op } from 'sequelize'
import { Download, Setting, WantedItem } from '../model/index.js'
import { orderHold } from './order.js'

export const STALL_HOURS_SETTING = 'acquisition.stallHours'
export const TRIES_SETTING = 'acquisition.triesPerWeek'
export const DEFAULT_STALL_HOURS = 6
export const DEFAULT_TRIES = 3

/** Minutes before the next automatic search, by how many times in a row the book has failed. */
const WAITS = [0, 30, 120, 480, 1440]
const WEEK = 7 * 86_400_000

async function number(key: string, fallback: number) {
  const value = Number((await Setting.findByPk(key))?.get('value') ?? fallback)
  return Number.isFinite(value) && value >= 0 ? value : fallback
}

/** Hours without progress before a download counts as failed; 0 never. */
export const stallHours = () => number(STALL_HOURS_SETTING, DEFAULT_STALL_HOURS)
/** Automatic downloads allowed per book in seven days; 0 is no limit. */
export const triesPerWeek = () => number(TRIES_SETTING, DEFAULT_TRIES)

/**
 * Why an automatic search has to leave this book alone for now, or null when it may go ahead.
 * Searches and downloads a person starts are never held.
 */
export async function searchHold(wanted: WantedItem, now = Date.now()): Promise<string | null> {
  const behind = await orderHold(wanted, now)
  if (behind) return behind
  const next = wanted.get('nextSearchAt') as Date | null
  if (next && new Date(next).getTime() > now) return 'Waiting before trying again'
  const limit = await triesPerWeek()
  if (!limit) return null
  const recent = await Download.findAll({
    where: { wantedId: wanted.get('id'), origin: { [Op.ne]: 'manual' }, createdAt: { [Op.gt]: new Date(now - WEEK) } },
    attributes: ['createdAt'],
    order: [['createdAt', 'DESC']]
  })
  if (recent.length < limit) return null
  // Free again when the oldest of the last "limit" tries is a week old.
  wanted.set('nextSearchAt', new Date(new Date(recent[limit - 1].get('createdAt') as Date).getTime() + WEEK))
  await wanted.save()
  return `Tried ${recent.length} times this week`
}

/** One more failure: the book waits longer before it is searched for again. */
export async function noteFailure(wantedId: string, now = Date.now()) {
  const wanted = await WantedItem.findByPk(wantedId)
  if (!wanted) return
  const failures = (wanted.get('failures') as number) + 1
  const wait = WAITS[Math.min(failures, WAITS.length) - 1]
  wanted.set({ failures, nextSearchAt: wait ? new Date(now + wait * 60_000) : null })
  await wanted.save()
}

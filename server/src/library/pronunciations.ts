import { Op } from 'sequelize'
import type { PronunciationRule } from '@biblionox/api-client'
import { Pronunciation, WorkSeries } from '../model/index.js'

/**
 * The rules that apply to a book for one person, or without a book those for every book. A rule for
 * the book beats one for its series, which beats one for everything.
 */
export async function pronunciationsFor(userId: string, workId?: string | null): Promise<PronunciationRule[]> {
  const series = workId ? (await WorkSeries.findAll({ attributes: ['seriesId'], where: { workId } })).map((l) => l.get('seriesId') as string) : []
  const where = { userId, [Op.or]: [{ workId: null, seriesId: null }, ...(workId ? [{ workId }] : []), ...(series.length ? [{ seriesId: { [Op.in]: series } }] : [])] }
  const rows = await Pronunciation.findAll({ where, order: [['updatedAt', 'ASC']] })
  const rank = (r: Pronunciation) => (r.get('workId') ? 2 : r.get('seriesId') ? 1 : 0)
  const by = new Map<string, PronunciationRule>()
  for (const r of rows.sort((a, b) => rank(a) - rank(b))) by.set((r.get('term') as string).toLowerCase(), { term: r.get('term') as string, say: r.get('say') as string })
  return [...by.values()]
}

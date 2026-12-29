import { QueryTypes, type Sequelize } from 'sequelize'

export interface StorageUsed {
  total: { bytes: number; files: number }
  libraries: { id: string; name: string; bytes: number; files: number }[]
  formats: { format: string; bytes: number; files: number }[]
  biggest: { workId: string; title: string; bytes: number }[]
}

const BIGGEST = 25

/** What the library's files take up, from the sizes the last scan read. */
export async function storageUsed(db: Sequelize): Promise<StorageUsed> {
  const q = (name: string) => name.split('.').map((n) => db.getQueryInterface().quoteIdentifier(n)).join('.')
  const rows = <T>(select: string, from: string, group: string) =>
    db.query(
      `SELECT ${select}, SUM(${q('f.size')}) AS ${q('bytes')}, COUNT(${q('f.id')}) AS ${q('files')} FROM ${from} GROUP BY ${group}`,
      { type: QueryTypes.SELECT }
    ) as Promise<(T & { bytes: string | number | null; files: string | number })[]>
  const books = `${q('files')} f JOIN ${q('holdings')} h ON ${q('h.id')} = ${q('f.holdingId')} JOIN ${q('editions')} e ON ${q('e.id')} = ${q('h.editionId')}`
  // Large sums and counts come back from some databases as text.
  const sized = <T extends { bytes: string | number | null; files: string | number }>(list: T[]) =>
    list.map((r) => ({ ...r, bytes: Number(r.bytes ?? 0), files: Number(r.files) })).sort((a, b) => b.bytes - a.bytes)
  const libraries = sized(
    await rows<{ id: string; name: string }>(
      `${q('l.id')} AS ${q('id')}, ${q('l.name')} AS ${q('name')}`,
      `${q('libraries')} l LEFT JOIN ${q('holdings')} h ON ${q('h.libraryId')} = ${q('l.id')} LEFT JOIN ${q('files')} f ON ${q('f.holdingId')} = ${q('h.id')}`,
      `${q('l.id')}, ${q('l.name')}`
    )
  )
  const formats = sized(await rows<{ format: string }>(`${q('e.format')} AS ${q('format')}`, books, q('e.format')))
  const works = sized(await rows<{ workId: string; title: string }>(`${q('w.id')} AS ${q('workId')}, ${q('w.title')} AS ${q('title')}`, `${books} JOIN ${q('works')} w ON ${q('w.id')} = ${q('e.workId')}`, `${q('w.id')}, ${q('w.title')}`))
  return {
    total: { bytes: formats.reduce((n, f) => n + f.bytes, 0), files: formats.reduce((n, f) => n + f.files, 0) },
    libraries: libraries.map(({ id, name, bytes, files }) => ({ id, name, bytes, files })),
    formats: formats.map(({ format, bytes, files }) => ({ format, bytes, files })),
    biggest: works.filter((w) => w.bytes > 0).slice(0, BIGGEST).map(({ workId, title, bytes }) => ({ workId, title, bytes }))
  }
}

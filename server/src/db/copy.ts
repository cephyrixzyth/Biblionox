import { DataTypes, Op, QueryTypes, Transaction, type Model, type ModelStatic, type Sequelize } from 'sequelize'
import { migrateUp, migrator } from './migrate.js'

/**
 * Copies everything from one database into another: a library that started on the built-in
 * SQLite file can move to PostgreSQL, MySQL, MariaDB or SQL Server (or back) without losing
 * anything. The models must be set up on the target (initModels(target)); the source is only
 * read, with plain queries.
 *
 * The target gets its tables from the usual migrations and must hold no accounts yet.
 */

export interface CopyReport {
  tables: number
  rows: number
}

type Row = Record<string, unknown>

const tableOf = (m: ModelStatic<Model>) => m.getTableName() as string

/** Models in an order where every table comes after the tables it points at. */
function ordered(target: Sequelize): ModelStatic<Model>[] {
  const out: ModelStatic<Model>[] = []
  ;(target as unknown as { modelManager: { forEachModel(cb: (m: ModelStatic<Model>) => void): void } }).modelManager.forEachModel((m) => out.push(m))
  return out
}

/** Columns that point at their own table (an edition linked to another edition): filled in after the rows exist. */
function selfLinks(m: ModelStatic<Model>): string[] {
  const out: string[] = []
  for (const [name, attr] of Object.entries(m.getAttributes())) {
    const ref = attr.references
    const to = typeof ref === 'string' ? ref : ref && typeof ref === 'object' ? (typeof ref.model === 'string' ? ref.model : (ref.model as { tableName?: string } | undefined)?.tableName) : undefined
    if (to === tableOf(m)) out.push(name)
  }
  return out
}

/** Each database hands values back its own way (0 and 1 for yes and no, dates as text); bring them to one form. */
function converter(m: ModelStatic<Model>): (row: Row) => Row {
  const attrs = m.getAttributes()
  const booleans = Object.keys(attrs).filter((k) => attrs[k].type instanceof DataTypes.BOOLEAN)
  const dates = Object.keys(attrs).filter((k) => attrs[k].type instanceof DataTypes.DATE)
  const known = new Set(Object.keys(attrs))
  return (row) => {
    const out: Row = {}
    for (const [k, v] of Object.entries(row)) if (known.has(k)) out[k] = v
    for (const k of booleans) if (out[k] != null) out[k] = out[k] === true || out[k] === 1 || out[k] === '1' || out[k] === 't' || out[k] === 'true'
    for (const k of dates) if (out[k] != null && !(out[k] instanceof Date)) out[k] = new Date(out[k] as string)
    return out
  }
}

async function applied(db: Sequelize): Promise<string[]> {
  return (await migrator(db).executed()).map((m) => m.name).sort()
}

export async function copyDatabase(source: Sequelize, target: Sequelize, options: { log?: (line: string) => void; pageSize?: number; /** What to read the source in. */ transaction?: Transaction; /** Others are writing to the source, so a row may come by twice. */ repeats?: boolean } = {}): Promise<CopyReport> {
  const log = options.log ?? (() => undefined)
  const pageSize = options.pageSize ?? 1000
  await migrateUp(target)
  const [have, want] = [await applied(source), await applied(target)]
  if (have.join() !== want.join()) {
    throw new Error('The database to copy from was last used by a different version of Biblionox. Start this version on it once, so it is brought up to date, and then copy.')
  }
  const models = ordered(target)
  const users = models.find((m) => tableOf(m) === 'users')
  if (users && (await users.count())) throw new Error('The database to copy into already has accounts in it. Copy into an empty database.')

  const qi = target.getQueryInterface()
  const sourceSql = source.getQueryInterface().queryGenerator as unknown as { selectQuery(table: string, options: Record<string, unknown>): string }
  // Anything a first start put there goes, so the copy is exact.
  for (const m of [...models].reverse()) await m.destroy({ where: {}, hooks: false })

  const report: CopyReport = { tables: 0, rows: 0 }
  for (const m of models) {
    const table = tableOf(m)
    const convert = converter(m)
    const keys = m.primaryKeyAttributes
    const links = selfLinks(m)
    const later: Row[] = []
    let copied = 0
    let last: unknown
    for (let page = 0; ; page++) {
      // By key where there is one key: skipping ahead by count rereads everything before it, which crawls on millions of rows.
      const paging = keys.length === 1 ? { where: last === undefined ? {} : { [keys[0]]: { [Op.gt]: last } }, limit: pageSize } : { limit: pageSize, offset: page * pageSize }
      const sql = sourceSql.selectQuery(table, { attributes: ['*'], order: keys.map((k) => [k, 'ASC']), ...paging })
      const rows = ((await source.query(sql, { type: QueryTypes.SELECT, raw: true, transaction: options.transaction })) as Row[]).map(convert)
      if (!rows.length) break
      if (keys.length === 1) last = rows[rows.length - 1][keys[0]]
      for (const row of rows) {
        if (links.some((l) => row[l] != null)) {
          later.push({ ...row })
          for (const l of links) row[l] = null
        }
      }
      await qi.bulkInsert(table, rows, (options.repeats ? { ignoreDuplicates: true } : {}) as object, m.getAttributes() as never)
      copied += rows.length
      if (rows.length < pageSize) break
    }
    for (const row of later) {
      const where = Object.fromEntries(keys.map((k) => [k, row[k]]))
      await m.update(Object.fromEntries(links.map((l) => [l, row[l]])), { where, hooks: false, silent: true })
    }
    if (copied) log(`${table}: ${copied}`)
    report.tables++
    report.rows += copied
  }
  return report
}

/**
 * Reads a database that is in use as it was at one moment, without holding up anyone who writes.
 * SQL Server only does that when its owner has allowed it for the database. When it isn't allowed,
 * `exact` is false: rows that belong together may have been read at different moments.
 */
export async function withSnapshot<T>(db: Sequelize, read: (transaction: Transaction | undefined, exact: boolean) => Promise<T>): Promise<T> {
  if (db.getDialect() !== 'mssql') return db.transaction({ isolationLevel: Transaction.ISOLATION_LEVELS.REPEATABLE_READ }, (transaction) => read(transaction, true))
  const [row] = (await db.query('SELECT snapshot_isolation_state AS state FROM sys.databases WHERE database_id = DB_ID()', { type: QueryTypes.SELECT })) as { state: number }[]
  if (row?.state !== 1) return read(undefined, false)
  return db.transaction({ isolationLevel: 'SNAPSHOT' as Transaction.ISOLATION_LEVELS }, (transaction) => read(transaction, true))
}

/**
 * Makes a SQLite copy whole again when its rows were read at different moments: a link to a row
 * that isn't in it is emptied, or its row goes when it can't do without the link. That touches only
 * what was being added or deleted while the copy was made.
 */
export async function dropDangling(db: Sequelize): Promise<number> {
  const rows = async <R>(sql: string) => (await db.query(sql, { type: QueryTypes.SELECT, raw: true })) as R[]
  const q = (name: string) => `\`${name.replaceAll('`', '``')}\``
  let fixed = 0
  // Removing a row can leave others pointing at it, so this looks again until all is well.
  for (;;) {
    const broken = await rows<{ table: string; rowid: number; fkid: number }>('PRAGMA foreign_key_check')
    if (!broken.length) return fixed
    for (const { table, rowid, fkid } of broken) {
      const from = (await rows<{ id: number; from: string }>(`PRAGMA foreign_key_list(${q(table)})`)).find((k) => k.id === fkid)!.from
      const column = (await rows<{ name: string; notnull: number; pk: number }>(`PRAGMA table_info(${q(table)})`)).find((c) => c.name === from)!
      await db.query(column.notnull || column.pk ? `DELETE FROM ${q(table)} WHERE rowid = ${Number(rowid)}` : `UPDATE ${q(table)} SET ${q(from)} = NULL WHERE rowid = ${Number(rowid)}`)
      fixed++
    }
  }
}

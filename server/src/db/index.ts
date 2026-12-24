import { constants, existsSync } from 'node:fs'
import { access, mkdir } from 'node:fs/promises'
import path from 'node:path'
import { Sequelize, Transaction } from 'sequelize'
import { readDbConfig, type DbConfig } from './config.js'
import { UUID } from '../ids.js'

function dialectOptions(config: DbConfig): Record<string, unknown> | undefined {
  const rejectUnauthorized = config.sslVerify !== false
  switch (config.dialect) {
    case 'mssql':
      // SQL Server always encrypts; DB_SSL turns on certificate checking.
      return { options: { encrypt: true, trustServerCertificate: !config.ssl || !rejectUnauthorized } }
    case 'postgres':
    case 'mysql':
    case 'mariadb':
      return config.ssl ? { ssl: { rejectUnauthorized } } : undefined
    default:
      return undefined
  }
}


/**
 * Sequelize writes every text value as Unicode (N'…') on SQL Server. Ids are kept in CHAR columns,
 * and comparing those with Unicode text makes SQL Server convert and read the whole table instead
 * of using the index. Ids are plain ASCII, so they are written as plain text.
 */
function plainIds(sequelize: Sequelize) {
  const generator = sequelize.getQueryInterface().queryGenerator as { escape(value: unknown, ...rest: unknown[]): string }
  const escape = generator.escape.bind(generator)
  generator.escape = (value, ...rest) => {
    const sql = escape(value, ...rest)
    return typeof value === 'string' && UUID.test(value) && sql === `N'${value}'` ? sql.slice(1) : sql
  }
}

/** How long a SQLite statement waits for another one's write to finish. */
const SQLITE_WAIT_MS = 15_000

/**
 * SQLite allows one write at a time, and every transaction has a connection of its own. The driver
 * gives up on a busy file after a second, which a library scan on a slow disk can easily take, so
 * someone saving a rating during a scan would get an error. Wait longer instead.
 */
function waitForSqliteWrites(sequelize: Sequelize) {
  type Connection = { configure(option: 'busyTimeout', ms: number): void }
  const manager = sequelize.connectionManager as unknown as { getConnection(options?: unknown): Promise<Connection> }
  const getConnection = manager.getConnection.bind(manager)
  const patient = new WeakSet<Connection>()
  manager.getConnection = async (options) => {
    const connection = await getConnection(options)
    if (!patient.has(connection)) {
      patient.add(connection)
      connection.configure('busyTimeout', SQLITE_WAIT_MS)
    }
    return connection
  }
}

export function createSequelize(config: DbConfig = readDbConfig()): Sequelize {
  const { dialect, storage, host, port, database, username, password } = config
  const sequelize = new Sequelize({
    dialect,
    storage,
    host,
    port,
    database,
    username,
    password,
    logging: false,
    // A SQLite transaction that reads before it writes can't wait its turn to write: when another
    // one got there first it fails at once. Taking the turn at the start makes it wait.
    ...(dialect === 'sqlite' ? { transactionType: Transaction.TYPES.IMMEDIATE } : {}),
    dialectOptions: dialectOptions(config)
  })
  if (dialect === 'sqlite') waitForSqliteWrites(sequelize)
  if (dialect === 'mssql') plainIds(sequelize)
  return sequelize
}

/** Creates the database on the server when it isn't there yet and the account is allowed to. Quietly does nothing otherwise. */
async function createIfMissing(config: DbConfig): Promise<boolean> {
  const name = config.database ?? ''
  if (config.dialect === 'sqlite' || !/^[A-Za-z0-9_-]+$/.test(name)) return false
  // Each server has a database that is always there to connect to first.
  const home = { postgres: 'postgres', mysql: undefined, mariadb: undefined, mssql: 'master' }[config.dialect]
  const admin = createSequelize({ ...config, database: home })
  try {
    switch (config.dialect) {
      case 'postgres': {
        const [found] = await admin.query('SELECT 1 FROM pg_database WHERE datname = :name', { replacements: { name } })
        if (found.length) return false
        await admin.query(`CREATE DATABASE "${name}"`)
        return true
      }
      case 'mssql':
        await admin.query(`IF DB_ID('${name}') IS NULL CREATE DATABASE [${name}]`)
        return true
      default:
        await admin.query(`CREATE DATABASE IF NOT EXISTS \`${name}\` CHARACTER SET utf8mb4`)
        return true
    }
  } catch {
    return false
  } finally {
    await admin.close().catch(() => undefined)
  }
}

/**
 * Connects at startup. A database server started alongside (the usual compose file) may need a
 * moment, so this waits for it, DB_WAIT_SECONDS at most (60). A database that doesn't exist yet
 * is created when the account may do that; SQL Server never makes one by itself.
 */
/**
 * SQLite can't open its file in a folder the server may not write to, and the driver then
 * never answers, so the server would stop without a word. Say what is wrong instead.
 */
async function checkSqliteFolder(storage: string): Promise<void> {
  const folder = path.dirname(path.resolve(storage))
  const who = typeof process.getuid === 'function' ? ` as user ${process.getuid()}:${process.getgid?.()}` : ''
  try {
    await mkdir(folder, { recursive: true })
    await access(folder, constants.W_OK)
    if (existsSync(storage)) await access(storage, constants.W_OK)
  } catch (err) {
    throw new Error(`Can't write the database at ${storage}${who}: ${err instanceof Error ? err.message : String(err)}. Give that user write access to ${folder} (in Docker, the folder mounted at /data).`, { cause: err })
  }
}

export async function connectDatabase(config: DbConfig = readDbConfig(), env: NodeJS.ProcessEnv = process.env): Promise<Sequelize> {
  const wait = Number(env.DB_WAIT_SECONDS ?? 60)
  const until = Date.now() + (Number.isFinite(wait) && wait >= 0 ? wait : 60) * 1000
  let triedCreating = false
  if (config.dialect === 'sqlite' && config.storage && config.storage !== ':memory:') await checkSqliteFolder(config.storage)
  for (;;) {
    const sequelize = createSequelize(config)
    try {
      await sequelize.authenticate()
      return sequelize
    } catch (err) {
      await sequelize.close().catch(() => undefined)
      if (config.dialect === 'sqlite') throw err
      if (!triedCreating) {
        triedCreating = true
        if (await createIfMissing(config)) continue
      }
      if (Date.now() >= until) {
        const where = `${config.dialect} at ${config.host}:${config.port}, database "${config.database}", user "${config.username}"`
        const why = err instanceof Error ? err.message : String(err)
        // A database server's own certificate is self-signed unless someone installed a real one.
        const advice = /self.signed|certificate|CERT_/i.test(why)
          ? "The server's certificate can't be checked. If it is your own server with its built-in certificate, set DB_SSL_VERIFY=false."
          : 'Check DB_HOST, DB_PORT, DB_NAME, DB_USER and DB_PASSWORD (or DATABASE_URL), and that the database exists.'
        throw new Error(`Could not connect to ${where}: ${why}. ${advice}`, { cause: err })
      }
      // Not up yet: creating is worth one more try once the server answers.
      triedCreating = false
      await new Promise((r) => setTimeout(r, 2000))
    }
  }
}

export { readDbConfig, DIALECTS, type Dialect, type DbConfig } from './config.js'

import { Sequelize } from 'sequelize'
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
    dialectOptions: dialectOptions(config)
  })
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
export async function connectDatabase(config: DbConfig = readDbConfig(), env: NodeJS.ProcessEnv = process.env): Promise<Sequelize> {
  const wait = Number(env.DB_WAIT_SECONDS ?? 60)
  const until = Date.now() + (Number.isFinite(wait) && wait >= 0 ? wait : 60) * 1000
  let triedCreating = false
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
        throw new Error(`Could not connect to ${where}: ${err instanceof Error ? err.message : String(err)}. Check DB_HOST, DB_PORT, DB_NAME, DB_USER and DB_PASSWORD (or DATABASE_URL), and that the database exists.`, { cause: err })
      }
      // Not up yet: creating is worth one more try once the server answers.
      triedCreating = false
      await new Promise((r) => setTimeout(r, 2000))
    }
  }
}

export { readDbConfig, DIALECTS, type Dialect, type DbConfig } from './config.js'

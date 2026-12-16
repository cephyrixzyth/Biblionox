import { Sequelize } from 'sequelize'
import { readDbConfig, type DbConfig } from './config.js'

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

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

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

export { readDbConfig, DIALECTS, type Dialect, type DbConfig } from './config.js'

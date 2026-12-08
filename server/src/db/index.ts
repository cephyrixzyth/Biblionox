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

export function createSequelize(config: DbConfig = readDbConfig()): Sequelize {
  const { dialect, storage, host, port, database, username, password } = config
  return new Sequelize({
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
}

export { readDbConfig, DIALECTS, type Dialect, type DbConfig } from './config.js'

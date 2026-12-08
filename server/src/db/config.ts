export const DIALECTS = ['sqlite', 'postgres', 'mysql', 'mariadb', 'mssql'] as const
export type Dialect = (typeof DIALECTS)[number]

export interface DbConfig {
  dialect: Dialect
  storage?: string
  host?: string
  port?: number
  database?: string
  username?: string
  password?: string
  /** Connect over TLS. Needed for MySQL 8 accounts that use caching_sha2_password. */
  ssl?: boolean
  /** Verify the server certificate when ssl is on. Turn off only for self-signed test servers. */
  sslVerify?: boolean
}

const DEFAULT_PORTS: Record<Exclude<Dialect, 'sqlite'>, number> = {
  postgres: 5432,
  mysql: 3306,
  mariadb: 3306,
  mssql: 1433
}

/** Reads the database choice from the environment. SQLite is the default. */
export function readDbConfig(env: NodeJS.ProcessEnv = process.env): DbConfig {
  const raw = (env.DB_DIALECT ?? 'sqlite').toLowerCase()
  if (!(DIALECTS as readonly string[]).includes(raw)) {
    throw new Error(`DB_DIALECT must be one of ${DIALECTS.join(', ')}; got "${raw}"`)
  }
  const dialect = raw as Dialect
  if (dialect === 'sqlite') {
    return { dialect, storage: env.DB_STORAGE ?? ':memory:' }
  }
  return {
    dialect,
    host: env.DB_HOST ?? 'localhost',
    port: env.DB_PORT ? Number(env.DB_PORT) : DEFAULT_PORTS[dialect],
    database: env.DB_NAME ?? 'biblionox',
    username: env.DB_USER ?? 'biblionox',
    password: env.DB_PASSWORD ?? '',
    ssl: flag(env.DB_SSL, false),
    sslVerify: flag(env.DB_SSL_VERIFY, true)
  }
}

function flag(value: string | undefined, fallback: boolean): boolean {
  if (value === undefined || value === '') return fallback
  return ['1', 'true', 'yes', 'on'].includes(value.toLowerCase())
}

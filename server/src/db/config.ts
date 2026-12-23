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

const URL_SCHEMES: Record<string, Dialect> = { postgres: 'postgres', postgresql: 'postgres', mysql: 'mysql', mariadb: 'mariadb', mssql: 'mssql', sqlserver: 'mssql', sqlite: 'sqlite' }

/**
 * DATABASE_URL: the whole connection in one line, as many hosts and database services hand it
 * out. postgres://user:password@host:5432/name, with ?ssl=true (or sslmode=require) for TLS.
 */
function fromUrl(raw: string, env: NodeJS.ProcessEnv): DbConfig {
  let url: URL
  try {
    url = new URL(raw)
  } catch {
    throw new Error('DATABASE_URL is not an address like postgres://user:password@host:5432/biblionox')
  }
  const dialect = URL_SCHEMES[url.protocol.replace(/:$/, '').toLowerCase()]
  if (!dialect) throw new Error(`DATABASE_URL must start with one of ${Object.keys(URL_SCHEMES).join(', ')}`)
  if (dialect === 'sqlite') return { dialect, storage: decodeURIComponent(url.pathname) || ':memory:' }
  const q = url.searchParams
  const sslmode = (q.get('sslmode') ?? '').toLowerCase()
  return {
    dialect,
    host: url.hostname || 'localhost',
    port: url.port ? Number(url.port) : DEFAULT_PORTS[dialect],
    database: decodeURIComponent(url.pathname.replace(/^\//, '')) || 'biblionox',
    username: decodeURIComponent(url.username) || 'biblionox',
    password: decodeURIComponent(url.password),
    ssl: flag(q.get('ssl') ?? undefined, sslmode ? !['disable', 'allow', 'prefer'].includes(sslmode) : flag(env.DB_SSL, false)),
    // sslverify=false accepts a self-signed certificate, as sslmode=require does.
    sslVerify: flag(q.get('sslverify') ?? undefined, sslmode === 'require' ? false : flag(env.DB_SSL_VERIFY, true))
  }
}

/** Reads the database choice from the environment. SQLite is the default. */
export function readDbConfig(env: NodeJS.ProcessEnv = process.env): DbConfig {
  if (env.DATABASE_URL?.trim()) return fromUrl(env.DATABASE_URL.trim(), env)
  // Unraid and Compose pass a field left empty as an empty value; that means "not set" here.
  const raw = (env.DB_DIALECT?.trim() || 'sqlite').toLowerCase()
  if (!(DIALECTS as readonly string[]).includes(raw)) {
    throw new Error(`DB_DIALECT must be one of ${DIALECTS.join(', ')}; got "${raw}"`)
  }
  const dialect = raw as Dialect
  if (dialect === 'sqlite') {
    return { dialect, storage: env.DB_STORAGE?.trim() || ':memory:' }
  }
  return {
    dialect,
    host: env.DB_HOST?.trim() || 'localhost',
    port: env.DB_PORT?.trim() ? Number(env.DB_PORT) : DEFAULT_PORTS[dialect],
    database: env.DB_NAME?.trim() || 'biblionox',
    username: env.DB_USER?.trim() || 'biblionox',
    password: env.DB_PASSWORD ?? '',
    ssl: flag(env.DB_SSL, false),
    sslVerify: flag(env.DB_SSL_VERIFY, true)
  }
}

function flag(value: string | undefined, fallback: boolean): boolean {
  if (value === undefined || value === '') return fallback
  return ['1', 'true', 'yes', 'on'].includes(value.toLowerCase())
}

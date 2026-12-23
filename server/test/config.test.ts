import { describe, expect, it } from 'vitest'
import { readDbConfig } from '../src/db/config.js'
import { createSequelize } from '../src/db/index.js'

describe('readDbConfig', () => {
  it('defaults to sqlite', () => {
    expect(readDbConfig({}).dialect).toBe('sqlite')
  })
  it('fills default ports per dialect', () => {
    expect(readDbConfig({ DB_DIALECT: 'postgres' }).port).toBe(5432)
    expect(readDbConfig({ DB_DIALECT: 'mssql' }).port).toBe(1433)
    expect(readDbConfig({ DB_DIALECT: 'MariaDB' }).dialect).toBe('mariadb')
  })
  it('reads TLS flags, verifying certificates by default', () => {
    expect(readDbConfig({ DB_DIALECT: 'mysql', DB_SSL: 'true' })).toMatchObject({ ssl: true, sslVerify: true })
    expect(readDbConfig({ DB_DIALECT: 'mysql', DB_SSL: '1', DB_SSL_VERIFY: 'false' })).toMatchObject({ ssl: true, sslVerify: false })
    expect(readDbConfig({ DB_DIALECT: 'postgres' }).ssl).toBe(false)
  })

  it('treats fields left empty as not set, as the Unraid template passes them', () => {
    expect(readDbConfig({ DB_DIALECT: '', DATABASE_URL: '', DB_STORAGE: '/data/biblionox.db' })).toEqual({ dialect: 'sqlite', storage: '/data/biblionox.db' })
    expect(readDbConfig({ DB_DIALECT: 'postgres', DB_HOST: '', DB_PORT: '', DB_NAME: '', DB_USER: '', DB_PASSWORD: '', DB_SSL: '', DB_SSL_VERIFY: '' })).toEqual({
      dialect: 'postgres',
      host: 'localhost',
      port: 5432,
      database: 'biblionox',
      username: 'biblionox',
      password: '',
      ssl: false,
      sslVerify: true
    })
  })
  it('writes ids as plain text on SQL Server, so looking books up by id can use the index', () => {
    const db = createSequelize(readDbConfig({ DB_DIALECT: 'mssql', DB_NAME: 'x', DB_USER: 'x', DB_PASSWORD: 'x' }))
    expect(db.escape('3f2504e0-4f89-41d3-9a0c-0305e82c3301')).toBe("'3f2504e0-4f89-41d3-9a0c-0305e82c3301'")
    expect(db.escape('Café')).toBe("N'Café'")
  })
  it('rejects unknown dialects', () => {
    expect(() => readDbConfig({ DB_DIALECT: 'oracle' })).toThrow(/DB_DIALECT/)
  })
})

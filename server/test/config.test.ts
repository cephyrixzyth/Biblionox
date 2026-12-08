import { describe, expect, it } from 'vitest'
import { readDbConfig } from '../src/db/config.js'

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
  it('rejects unknown dialects', () => {
    expect(() => readDbConfig({ DB_DIALECT: 'oracle' })).toThrow(/DB_DIALECT/)
  })
})

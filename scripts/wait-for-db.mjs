// Waits until the database in DB_* is ready, creating it first on SQL Server.
import { Sequelize } from 'sequelize'

const { DB_DIALECT: dialect, DB_HOST: host, DB_PORT, DB_NAME, DB_USER: username, DB_PASSWORD: password } = process.env
const port = Number(DB_PORT)
const opts = { dialect, host, port, username, password, logging: false }
if (dialect === 'mssql') opts.dialectOptions = { options: { trustServerCertificate: true } }
// MySQL 8 accounts need TLS; the CI server uses a self-signed certificate.
if (process.env.DB_SSL === 'true') opts.dialectOptions = { ssl: { rejectUnauthorized: process.env.DB_SSL_VERIFY !== 'false' } }

let lastError = ''
for (let attempt = 1; attempt <= 90; attempt++) {
  try {
    const db = new Sequelize({ ...opts, database: dialect === 'mssql' ? 'master' : DB_NAME })
    await db.authenticate()
    if (dialect === 'mssql') await db.query(`IF DB_ID('${DB_NAME}') IS NULL CREATE DATABASE [${DB_NAME}]`)
    await db.close()
    console.log(`${dialect} ready after ${attempt} attempt(s)`)
    process.exit(0)
  } catch (err) {
    lastError = err instanceof Error ? err.message : String(err)
    await new Promise((r) => setTimeout(r, 2000))
  }
}
console.error(`${dialect} did not become ready: ${lastError}`)
process.exit(1)

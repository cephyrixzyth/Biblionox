import { mkdtempSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { issueToken, resetSigningKeyCache } from '../src/auth/index.js'
import { createSequelize } from '../src/db/index.js'
import { migrator } from '../src/db/migrate.js'
import { initModels, User } from '../src/model/index.js'

/** A freshly migrated database for one test file. */
export async function freshDatabase() {
  const sequelize = createSequelize()
  initModels(sequelize)
  const umzug = migrator(sequelize)
  await umzug.down({ to: 0 })
  await umzug.up()
  resetSigningKeyCache()
  return sequelize
}

export async function userWithToken(username: string, role: 'admin' | 'user' | 'guest' = 'admin') {
  const user = await User.create({ username, role })
  return { user, id: user.get('id') as string, auth: { Authorization: `Bearer ${await issueToken(user.get('id') as string)}` } }
}

export const tempDir = (prefix: string) => mkdtempSync(path.join(os.tmpdir(), `bnx-${prefix}-`))

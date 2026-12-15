import type { Sequelize } from 'sequelize'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { decrypt, encrypt, resetSecretsKeyCache } from '../src/acquisition/secrets.js'
import { authenticateToken, issueToken, resetSigningKeyCache } from '../src/auth/index.js'
import { Setting, User } from '../src/model/index.js'
import { freshDatabase } from './helpers.js'

let sequelize: Sequelize
let userId = ''
const envKey = process.env.SECRETS_KEY

beforeAll(async () => {
  delete process.env.SECRETS_KEY
  sequelize = await freshDatabase()
  userId = (await User.create({ username: 'first', role: 'admin' })).get('id') as string
})
afterAll(async () => {
  if (envKey !== undefined) process.env.SECRETS_KEY = envKey
  await sequelize.close()
})

describe('keys made on first use', () => {
  it('people who sign in at the same moment on a new server all stay signed in', async () => {
    await Setting.destroy({ where: { key: 'tokenSecret' } })
    resetSigningKeyCache()
    const tokens = await Promise.all(Array.from({ length: 6 }, () => issueToken(userId)))
    for (const t of tokens) expect((await authenticateToken(t))?.user.get('id')).toBe(userId)
    // Also after a restart, when the key comes from the database.
    resetSigningKeyCache()
    for (const t of tokens) expect((await authenticateToken(t))?.user.get('id')).toBe(userId)
  })

  it('secrets stored at the same moment can all be read after a restart', async () => {
    await Setting.destroy({ where: { key: 'secretsKey' } })
    resetSecretsKeyCache()
    const stored = await Promise.all(['a', 'b', 'c', 'd', 'e', 'f'].map((s) => encrypt(s)))
    resetSecretsKeyCache()
    expect(await Promise.all(stored.map((s) => decrypt(s)))).toEqual(['a', 'b', 'c', 'd', 'e', 'f'])
  })
})

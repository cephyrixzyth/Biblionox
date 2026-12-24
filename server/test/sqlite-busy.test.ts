import path from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { createSequelize } from '../src/db/index.js'
import { tempDir } from './helpers.js'

const sequelize = createSequelize({ dialect: 'sqlite', storage: path.join(tempDir('busy'), 'busy.sqlite') })
afterAll(() => sequelize.close())

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

describe('writing to SQLite while something else is writing', () => {
  it('waits for its turn instead of failing', async () => {
    await sequelize.query('CREATE TABLE notes (n INTEGER)')
    let started = () => {}
    const open = new Promise<void>((resolve) => (started = resolve))
    // Longer than the second the driver waits on its own.
    const long = sequelize.transaction(async (transaction) => {
      await sequelize.query('INSERT INTO notes VALUES (1)', { transaction })
      started()
      await sleep(1500)
    })
    await open
    await Promise.all([
      long,
      sequelize.query('INSERT INTO notes VALUES (2)'),
      // Reads first, then writes: the kind that can't wait once it has begun.
      sequelize.transaction(async (transaction) => {
        await sequelize.query('SELECT n FROM notes', { transaction })
        await sequelize.query('INSERT INTO notes VALUES (3)', { transaction })
      })
    ])
    const [rows] = await sequelize.query('SELECT n FROM notes ORDER BY n')
    expect(rows).toEqual([{ n: 1 }, { n: 2 }, { n: 3 }])
  })
})

import { afterAll, beforeAll, expect, it } from 'vitest'
import type { Sequelize } from 'sequelize'
import { migrateUp } from '../src/db/migrate.js'
import { freshDatabase } from './helpers.js'

let sequelize: Sequelize

beforeAll(async () => {
  sequelize = await freshDatabase()
})

afterAll(async () => {
  await sequelize.close()
})

it('finishes migrations that stopped halfway, instead of failing on what they already made', async () => {
  const qi = sequelize.getQueryInterface()
  const before = Object.keys(await qi.describeTable('users')).sort()
  // As if the server stopped inside these: their tables, columns and indexes exist, but they are
  // not recorded as done. One only adds columns, one makes tables and indexes, one alters a column.
  await sequelize.query("DELETE FROM schema_migrations WHERE name IN ('0035-user-access', '0050-trackers', '0061-work-change-time', '0079-print-wishlist')")
  // And one step of a migration really is missing.
  await qi.removeIndex('tracker_links', 'tracker_links_remote')
  const again = await migrateUp(sequelize)
  expect(again.sort()).toEqual(['0035-user-access', '0050-trackers', '0061-work-change-time', '0079-print-wishlist'])
  expect(Object.keys(await qi.describeTable('users')).sort()).toEqual(before)
  const indexes = (await qi.showIndex('tracker_links')) as { name: string }[]
  expect(indexes.some((i) => i.name === 'tracker_links_remote')).toBe(true)
  expect(await migrateUp(sequelize)).toEqual([])
})

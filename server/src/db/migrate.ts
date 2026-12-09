import { Sequelize } from 'sequelize'
import { SequelizeStorage, Umzug } from 'umzug'
import * as m0001 from './migrations/0001-library-model.js'
import * as m0002 from './migrations/0002-import-map.js'
import * as m0003 from './migrations/0003-settings.js'
import * as m0004 from './migrations/0004-jobs-plugins.js'

// Listed explicitly so the built server needs no file globbing.
const MIGRATIONS = [
  { name: '0001-library-model', ...m0001 },
  { name: '0002-import-map', ...m0002 },
  { name: '0003-settings', ...m0003 },
  { name: '0004-jobs-plugins', ...m0004 }
]

export function migrator(sequelize: Sequelize) {
  return new Umzug({
    migrations: MIGRATIONS,
    context: sequelize.getQueryInterface(),
    storage: new SequelizeStorage({ sequelize, tableName: 'schema_migrations' }),
    logger: undefined
  })
}

export async function migrateUp(sequelize: Sequelize): Promise<string[]> {
  return (await migrator(sequelize).up()).map((m) => m.name)
}

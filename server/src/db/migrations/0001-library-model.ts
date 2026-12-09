import { DataTypes, type QueryInterface } from 'sequelize'

// Column helpers that behave the same on every supported database.
const id = () => ({ type: DataTypes.UUID, primaryKey: true, allowNull: false })
const ref = (table: string, onDelete: 'CASCADE' | 'SET NULL' | 'NO ACTION', allowNull = false) => ({
  type: DataTypes.UUID,
  allowNull,
  references: { model: table, key: 'id' },
  onDelete,
  onUpdate: 'NO ACTION'
})
const str = (len = 255, allowNull = true) => ({ type: DataTypes.STRING(len), allowNull })
const text = () => ({ type: DataTypes.TEXT, allowNull: true })
const bool = (defaultValue = false) => ({ type: DataTypes.BOOLEAN, allowNull: false, defaultValue })
const stamps = () => ({
  createdAt: { type: DataTypes.DATE, allowNull: false },
  updatedAt: { type: DataTypes.DATE, allowNull: false }
})
// Monitoring is three separate flags, so "monitored but excluded" and "unmonitored but wanted" stay expressible.
const monitoring = () => ({ status: str(20), monitored: bool(false), excluded: bool(false) })

export async function up({ context: qi }: { context: QueryInterface }): Promise<void> {
  await qi.createTable('users', {
    id: id(),
    username: { ...str(100, false), unique: true },
    passwordHash: str(255),
    role: { ...str(20, false), defaultValue: 'user' },
    ...stamps()
  })

  await qi.createTable('libraries', {
    id: id(),
    name: str(255, false),
    type: str(20, false),
    folders: text(),
    settings: text(),
    ...stamps()
  })

  await qi.createTable('works', {
    id: id(),
    title: str(500, false),
    sortTitle: str(500),
    subtitle: str(500),
    description: text(),
    language: str(35),
    externalIds: text(),
    missingSince: { type: DataTypes.DATE, allowNull: true },
    missingChecks: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 0 },
    ...monitoring(),
    ...stamps()
  })
  await qi.addIndex('works', ['sortTitle'])

  await qi.createTable('contributors', {
    id: id(),
    name: str(255, false),
    sortName: str(255),
    externalIds: text(),
    ...stamps()
  })
  await qi.addIndex('contributors', ['name'])

  await qi.createTable('series', {
    id: id(),
    name: str(500, false),
    kind: { ...str(20, false), defaultValue: 'series' },
    description: text(),
    externalIds: text(),
    ...monitoring(),
    ...stamps()
  })

  await qi.createTable('work_contributors', {
    id: id(),
    workId: ref('works', 'CASCADE'),
    contributorId: ref('contributors', 'CASCADE'),
    role: str(20, false),
    position: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 0 }
  })
  await qi.addIndex('work_contributors', ['workId'])
  await qi.addIndex('work_contributors', ['contributorId'])

  await qi.createTable('work_series', {
    id: id(),
    workId: ref('works', 'CASCADE'),
    seriesId: ref('series', 'CASCADE'),
    position: str(20)
  })
  await qi.addIndex('work_series', ['seriesId'])
  await qi.addIndex('work_series', ['workId'])

  await qi.createTable('editions', {
    id: id(),
    workId: ref('works', 'CASCADE'),
    format: str(20, false),
    language: str(35),
    publisher: str(255),
    releaseDate: str(10),
    isbn: str(17),
    asin: str(20),
    abridged: bool(false),
    durationSec: { type: DataTypes.DOUBLE, allowNull: true },
    pageCount: { type: DataTypes.INTEGER, allowNull: true },
    // A translation, other narration or dramatisation of another edition.
    linkedEditionId: ref('editions', 'NO ACTION', true),
    linkType: str(20),
    ...monitoring(),
    ...stamps()
  })
  await qi.addIndex('editions', ['workId'])
  await qi.addIndex('editions', ['isbn'])
  await qi.addIndex('editions', ['asin'])

  await qi.createTable('edition_contributors', {
    id: id(),
    editionId: ref('editions', 'CASCADE'),
    contributorId: ref('contributors', 'CASCADE'),
    role: str(20, false),
    position: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 0 }
  })
  await qi.addIndex('edition_contributors', ['editionId'])

  await qi.createTable('holdings', {
    id: id(),
    editionId: ref('editions', 'CASCADE'),
    libraryId: ref('libraries', 'SET NULL', true),
    kind: str(20, false),
    store: str(40),
    storeRef: str(255),
    room: str(120),
    shelf: str(120),
    condition: str(40),
    folder: text(),
    ...stamps()
  })
  await qi.addIndex('holdings', ['editionId'])
  await qi.addIndex('holdings', ['libraryId'])

  await qi.createTable('files', {
    id: id(),
    holdingId: ref('holdings', 'CASCADE'),
    path: { type: DataTypes.TEXT, allowNull: false },
    // Paths can be longer than any portable unique index allows, so uniqueness is on a hash.
    pathHash: { ...str(64, false), unique: true },
    size: { type: DataTypes.BIGINT, allowNull: true },
    contentHash: str(64),
    mtime: { type: DataTypes.DATE, allowNull: true },
    mime: str(100),
    trackIndex: { type: DataTypes.INTEGER, allowNull: true },
    durationSec: { type: DataTypes.DOUBLE, allowNull: true },
    chapters: text(),
    tags: text(),
    ...stamps()
  })
  await qi.addIndex('files', ['holdingId'])
  await qi.addIndex('files', ['contentHash'])

  await qi.createTable('progress_events', {
    id: id(),
    userId: ref('users', 'CASCADE'),
    holdingId: ref('holdings', 'CASCADE'),
    // Fraction of the whole holding, 0 to 1; maps positions across formats.
    fraction: { type: DataTypes.DOUBLE, allowNull: false, defaultValue: 0 },
    positionSec: { type: DataTypes.DOUBLE, allowNull: true },
    locator: text(),
    finished: bool(false),
    device: str(120),
    // Millisecond precision: MySQL and MariaDB keep only whole seconds by default, which would
    // make two positions saved in the same second impossible to order.
    at: { type: DataTypes.DATE(3), allowNull: false }
  })
  await qi.addIndex('progress_events', ['userId', 'holdingId', 'at'])

  await qi.createTable('loans', {
    id: id(),
    holdingId: ref('holdings', 'CASCADE'),
    borrower: str(255, false),
    outAt: { type: DataTypes.DATE, allowNull: false },
    dueAt: { type: DataTypes.DATE, allowNull: true },
    returnedAt: { type: DataTypes.DATE, allowNull: true },
    note: text(),
    ...stamps()
  })
  await qi.addIndex('loans', ['holdingId'])

  await qi.createTable('metadata_values', {
    id: id(),
    entityType: str(20, false),
    entityId: { type: DataTypes.UUID, allowNull: false },
    field: str(60, false),
    // "user" for an override, or "provider:<id>" for a provider snapshot.
    source: str(80, false),
    value: text(),
    ...stamps()
  })
  await qi.addIndex('metadata_values', ['entityType', 'entityId', 'field'])
}

export async function down({ context: qi }: { context: QueryInterface }): Promise<void> {
  for (const table of [
    'metadata_values',
    'loans',
    'progress_events',
    'files',
    'holdings',
    'edition_contributors',
    'editions',
    'work_series',
    'work_contributors',
    'series',
    'contributors',
    'works',
    'libraries',
    'users'
  ]) {
    await qi.dropTable(table)
  }
}

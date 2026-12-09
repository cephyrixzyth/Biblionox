import { DataTypes, type QueryInterface } from 'sequelize'

// Comic and manga sources: connections to source plugins, series followed at a source, and every
// chapter seen there. Work, series, library and holding ids are plain columns, as in 0021: SQL
// Server refuses a second cascade path, and code tidies rows that point at removed records.
// Each column gets its own definition object: some dialects write into it while creating the table.
const col = {
  get id() {
    return { type: DataTypes.UUID, primaryKey: true, allowNull: false }
  },
  get text() {
    return { type: DataTypes.TEXT, allowNull: true }
  },
  get uuidRef() {
    return { type: DataTypes.UUID, allowNull: true }
  },
  get when() {
    return { type: DataTypes.DATE(3), allowNull: true }
  },
  get stamps() {
    return { createdAt: { type: DataTypes.DATE(3), allowNull: false }, updatedAt: { type: DataTypes.DATE(3), allowNull: false } }
  }
}

export async function up({ context: qi }: { context: QueryInterface }): Promise<void> {
  await qi.createTable('source_connections', {
    id: col.id,
    name: { type: DataTypes.STRING(120), allowNull: false },
    pluginId: { type: DataTypes.STRING(120), allowNull: false },
    // Connection settings (JSON); secret fields are encrypted.
    settings: col.text,
    enabled: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: true },
    priority: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 25 },
    // Show catalogues marked as adult content.
    allowNsfw: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false },
    lastError: col.text,
    failingSince: col.when,
    ...col.stamps
  })

  await qi.createTable('comic_follows', {
    id: col.id,
    connectionId: { type: DataTypes.UUID, allowNull: false, references: { model: 'source_connections', key: 'id' }, onDelete: 'CASCADE' },
    catalogueId: { type: DataTypes.STRING(120), allowNull: false },
    seriesKey: { type: DataTypes.STRING(500), allowNull: false },
    title: { type: DataTypes.STRING(500), allowNull: false },
    // What the source says about the series (JSON): authors, artists, cover, status and so on.
    info: col.text,
    // The library's series record the chapters are filed under.
    seriesId: col.uuidRef,
    libraryId: col.uuidRef,
    // all (every chapter), new (only chapters found after following) or none (track only)
    monitor: { type: DataTypes.STRING(10), allowNull: false },
    // Scanlator preferences (JSON): prefer and block lists, patience in days.
    groups: col.text,
    // Ask less often when the series is quiet.
    smartChecks: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: true },
    lastCheckedAt: col.when,
    nextCheckAt: col.when,
    lastFoundAt: col.when,
    checkFailures: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 0 },
    lastError: col.text,
    createdBy: col.uuidRef,
    ...col.stamps
  })
  await qi.addIndex('comic_follows', ['connectionId', 'catalogueId', 'seriesKey'], { unique: true, name: 'comic_follows_source_key' })
  await qi.addIndex('comic_follows', ['nextCheckAt'])

  await qi.createTable('comic_chapters', {
    id: col.id,
    followId: { type: DataTypes.UUID, allowNull: false, references: { model: 'comic_follows', key: 'id' }, onDelete: 'CASCADE' },
    chapterKey: { type: DataTypes.STRING(500), allowNull: false },
    name: { type: DataTypes.STRING(500), allowNull: false },
    // Chapter number for sorting and matching; numberText keeps how it was written ("14.5").
    number: { type: DataTypes.DOUBLE, allowNull: true },
    numberText: { type: DataTypes.STRING(20), allowNull: true },
    volume: { type: DataTypes.STRING(20), allowNull: true },
    scanlator: { type: DataTypes.STRING(255), allowNull: true },
    url: col.text,
    uploadedAt: col.when,
    foundAt: { type: DataTypes.DATE(3), allowNull: false },
    // new, wanted, waiting, queued, downloading, downloaded, failed, skipped or ignored
    status: { type: DataTypes.STRING(20), allowNull: false },
    // Why it is skipped or waiting, in plain words.
    reason: col.text,
    pageCount: { type: DataTypes.INTEGER, allowNull: true },
    attempts: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 0 },
    error: col.text,
    workId: col.uuidRef,
    holdingId: col.uuidRef,
    downloadedAt: col.when,
    ...col.stamps
  })
  await qi.addIndex('comic_chapters', ['followId', 'chapterKey'], { unique: true, name: 'comic_chapters_follow_key' })
  await qi.addIndex('comic_chapters', ['status'])
  await qi.addIndex('comic_chapters', ['foundAt'])
}

export async function down({ context: qi }: { context: QueryInterface }): Promise<void> {
  for (const t of ['comic_chapters', 'comic_follows', 'source_connections']) await qi.dropTable(t)
}

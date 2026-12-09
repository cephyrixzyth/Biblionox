import { DataTypes, type QueryInterface } from 'sequelize'

// Acquisition: indexers and download clients (each backed by a plugin), quality profiles,
// follows, the wanted list, downloads, the release blocklist and requests. Work and library ids
// are plain columns: works already cascade into editions and holdings, and SQL Server refuses a
// second cascade path. Code removes rows that point at a deleted work.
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
  get stamps() {
    return { createdAt: { type: DataTypes.DATE(3), allowNull: false }, updatedAt: { type: DataTypes.DATE(3), allowNull: false } }
  }
}

export async function up({ context: qi }: { context: QueryInterface }): Promise<void> {
  // One configured connection to an indexer plugin (settings JSON, secret fields encrypted).
  await qi.createTable('indexers', {
    id: col.id,
    name: { type: DataTypes.STRING(120), allowNull: false },
    pluginId: { type: DataTypes.STRING(120), allowNull: false },
    settings: col.text,
    enabled: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: true },
    priority: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 25 },
    // Media kinds (JSON list) this indexer is asked about.
    kinds: col.text,
    // Checked by the regular feed sync.
    rss: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: true },
    lastError: col.text,
    failingSince: { type: DataTypes.DATE(3), allowNull: true },
    ...col.stamps
  })

  await qi.createTable('download_clients', {
    id: col.id,
    name: { type: DataTypes.STRING(120), allowNull: false },
    pluginId: { type: DataTypes.STRING(120), allowNull: false },
    settings: col.text,
    enabled: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: true },
    priority: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 25 },
    category: { type: DataTypes.STRING(120), allowNull: true },
    // The client's path for finished downloads, and the same folder as this server sees it.
    remotePath: col.text,
    localPath: col.text,
    // Remove the download from the client after import (never for torrents still seeding).
    removeAfterImport: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false },
    lastError: col.text,
    ...col.stamps
  })

  await qi.createTable('quality_profiles', {
    id: col.id,
    name: { type: DataTypes.STRING(120), allowNull: false },
    kind: { type: DataTypes.STRING(20), allowNull: false },
    // Rule set as JSON: formats in order of preference, sizes, words, languages, cut-off.
    rules: col.text,
    isDefault: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false },
    ...col.stamps
  })

  // An author, series or comic run to watch for new books.
  await qi.createTable('follows', {
    id: col.id,
    kind: { type: DataTypes.STRING(20), allowNull: false },
    name: { type: DataTypes.STRING(500), allowNull: false },
    contributorId: col.uuidRef,
    seriesId: col.uuidRef,
    libraryId: col.uuidRef,
    // Formats (JSON list) to want for each new book.
    formats: col.text,
    profileIds: col.text,
    // Only books released after this date are wanted (ISO date); null wants the back catalogue too.
    since: { type: DataTypes.STRING(10), allowNull: true },
    lastCheckedAt: { type: DataTypes.DATE(3), allowNull: true },
    createdBy: col.uuidRef,
    ...col.stamps
  })
  await qi.addIndex('follows', ['kind', 'name'])

  // One wanted format of one work.
  await qi.createTable('wanted_items', {
    id: col.id,
    workId: { type: DataTypes.UUID, allowNull: false },
    format: { type: DataTypes.STRING(20), allowNull: false },
    libraryId: col.uuidRef,
    profileId: col.uuidRef,
    // wanted, upcoming, grabbed, imported or ignored
    status: { type: DataTypes.STRING(20), allowNull: false },
    releaseDate: { type: DataTypes.STRING(10), allowNull: true },
    followId: col.uuidRef,
    requestId: col.uuidRef,
    lastSearchedAt: { type: DataTypes.DATE(3), allowNull: true },
    searchCount: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 0 },
    ...col.stamps
  })
  await qi.addIndex('wanted_items', ['workId', 'format'], { unique: true, name: 'wanted_items_work_format' })
  await qi.addIndex('wanted_items', ['status', 'releaseDate'])

  await qi.createTable('downloads', {
    id: col.id,
    wantedId: col.uuidRef,
    workId: col.uuidRef,
    format: { type: DataTypes.STRING(20), allowNull: false },
    indexerId: col.uuidRef,
    clientId: { type: DataTypes.UUID, allowNull: false },
    protocol: { type: DataTypes.STRING(20), allowNull: false },
    title: { type: DataTypes.STRING(500), allowNull: false },
    guid: { type: DataTypes.STRING(500), allowNull: false },
    // The release as the indexer gave it, plus its score (JSON).
    release: col.text,
    // The download client's id for it.
    ref: { type: DataTypes.STRING(255), allowNull: true },
    // sent, downloading, completed, importing, imported, failed or removed
    status: { type: DataTypes.STRING(20), allowNull: false },
    progress: { type: DataTypes.DOUBLE, allowNull: false, defaultValue: 0 },
    outputPath: col.text,
    error: col.text,
    // Import checks and their outcome (JSON).
    report: col.text,
    holdingId: col.uuidRef,
    // Manual grab from interactive search, a request, or automatic.
    origin: { type: DataTypes.STRING(20), allowNull: false },
    ...col.stamps
  })
  await qi.addIndex('downloads', ['status'])
  await qi.addIndex('downloads', ['workId'])

  await qi.createTable('release_blocklist', {
    id: col.id,
    guid: { type: DataTypes.STRING(500), allowNull: false },
    indexerId: col.uuidRef,
    title: { type: DataTypes.STRING(500), allowNull: false },
    reason: col.text,
    workId: col.uuidRef,
    createdAt: { type: DataTypes.DATE(3), allowNull: false }
  })
  await qi.addIndex('release_blocklist', ['guid'])

  await qi.createTable('book_requests', {
    id: col.id,
    userId: { type: DataTypes.UUID, allowNull: false, references: { model: 'users', key: 'id' }, onDelete: 'CASCADE', onUpdate: 'NO ACTION' },
    title: { type: DataTypes.STRING(500), allowNull: false },
    author: { type: DataTypes.STRING(255), allowNull: true },
    isbn: { type: DataTypes.STRING(17), allowNull: true },
    format: { type: DataTypes.STRING(20), allowNull: false },
    // The metadata match the requester picked (JSON).
    candidate: col.text,
    // pending, approved, declined, downloading, available or failed
    status: { type: DataTypes.STRING(20), allowNull: false },
    note: col.text,
    reply: col.text,
    decidedBy: col.uuidRef,
    decidedAt: { type: DataTypes.DATE(3), allowNull: true },
    workId: col.uuidRef,
    wantedId: col.uuidRef,
    ...col.stamps
  })
  await qi.addIndex('book_requests', ['userId', 'createdAt'])
  await qi.addIndex('book_requests', ['status'])
}

export async function down({ context: qi }: { context: QueryInterface }): Promise<void> {
  for (const t of ['book_requests', 'release_blocklist', 'downloads', 'wanted_items', 'follows', 'quality_profiles', 'download_clients', 'indexers']) await qi.dropTable(t)
}

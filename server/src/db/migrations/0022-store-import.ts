import { DataTypes, type QueryInterface } from 'sequelize'

// Store import: accounts linked at an online store (each backed by a store plugin) and the titles
// in each account's library. Work, holding and user ids are plain columns, as in 0021: SQL Server
// refuses a second cascade path, and code tidies rows that point at a removed work.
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
  await qi.createTable('store_accounts', {
    id: col.id,
    // The person who linked it; they and admins can see and use it.
    userId: { type: DataTypes.UUID, allowNull: false },
    pluginId: { type: DataTypes.STRING(120), allowNull: false },
    store: { type: DataTypes.STRING(40), allowNull: false },
    name: { type: DataTypes.STRING(255), allowNull: false },
    region: { type: DataTypes.STRING(20), allowNull: true },
    // Extra regions (JSON list) included in library syncs.
    regions: col.text,
    // linking, linked or sign-in (the sign-in stopped working)
    status: { type: DataTypes.STRING(20), allowNull: false },
    // Encrypted sign-in data and encrypted state of a sign-in in progress.
    credentials: col.text,
    pending: col.text,
    // Fingerprint of the key the credentials were sealed with, to spot a changed SECRETS_KEY.
    keyFingerprint: { type: DataTypes.STRING(16), allowNull: true },
    libraryId: col.uuidRef,
    scan: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: true },
    autoDownload: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false },
    // The store asked us to slow down: no downloads before this time.
    pausedUntil: col.when,
    lastSyncAt: col.when,
    lastCheckAt: col.when,
    // Result of the last self-check (JSON list of checks).
    lastCheck: col.text,
    lastError: col.text,
    ...col.stamps
  })
  await qi.addIndex('store_accounts', ['userId'])

  await qi.createTable('store_titles', {
    id: col.id,
    accountId: { type: DataTypes.UUID, allowNull: false, references: { model: 'store_accounts', key: 'id' }, onDelete: 'CASCADE' },
    storeId: { type: DataTypes.STRING(120), allowNull: false },
    // ebook, audiobook or podcast
    kind: { type: DataTypes.STRING(20), allowNull: false },
    title: { type: DataTypes.STRING(500), allowNull: false },
    // What the store says about the title (JSON): authors, narrators, series, cover and so on.
    info: col.text,
    // Data the plugin needs again at download time (JSON).
    extra: col.text,
    region: { type: DataTypes.STRING(20), allowNull: true },
    purchasedAt: col.when,
    downloadable: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: true },
    // new, queued, downloading, unlocking, filing, imported, failed, unavailable or excluded
    status: { type: DataTypes.STRING(20), allowNull: false },
    // Stage detail for the queue, 0 to 1.
    progress: { type: DataTypes.DOUBLE, allowNull: false, defaultValue: 0 },
    error: col.text,
    // Why the last attempt failed: throttled, sign-in, licence, network, disk, unlock or other.
    errorKind: { type: DataTypes.STRING(20), allowNull: true },
    attempts: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 0 },
    retryAfter: col.when,
    workId: col.uuidRef,
    // The "held at the store" copy and, once downloaded, the local copy.
    storeHoldingId: col.uuidRef,
    localHoldingId: col.uuidRef,
    downloadedAt: col.when,
    lastSeenAt: col.when,
    ...col.stamps
  })
  await qi.addIndex('store_titles', ['accountId', 'storeId'], { unique: true, name: 'store_titles_account_store_id' })
  await qi.addIndex('store_titles', ['status'])
  await qi.addIndex('store_titles', ['workId'])
}

export async function down({ context: qi }: { context: QueryInterface }): Promise<void> {
  for (const t of ['store_titles', 'store_accounts']) await qi.dropTable(t)
}

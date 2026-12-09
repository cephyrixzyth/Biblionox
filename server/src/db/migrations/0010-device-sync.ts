import { DataTypes, type QueryInterface } from 'sequelize'

const id = () => ({ type: DataTypes.UUID, primaryKey: true, allowNull: false })
const ref = (table: string, onDelete: 'CASCADE' | 'SET NULL', allowNull = false) => ({
  type: DataTypes.UUID,
  allowNull,
  references: { model: table, key: 'id' },
  onDelete,
  onUpdate: 'NO ACTION'
})
const str = (len = 255, allowNull = true) => ({ type: DataTypes.STRING(len), allowNull })
const text = () => ({ type: DataTypes.TEXT, allowNull: true })
const stamps = () => ({
  createdAt: { type: DataTypes.DATE(3), allowNull: false },
  updatedAt: { type: DataTypes.DATE(3), allowNull: false }
})

export async function up({ context: qi }: { context: QueryInterface }): Promise<void> {
  // A reader app or e-reader linked to an account: KOReader sync, a Kobo, an OPDS client or an
  // email address. Secrets are stored only as hashes.
  await qi.createTable('devices', {
    id: id(),
    userId: ref('users', 'CASCADE'),
    // kosync, kobo, opds or email
    kind: str(20, false),
    name: str(120, false),
    // SHA-256 of the token in the device's URL (Kobo, OPDS). Every device gets one, because SQL
    // Server's unique index treats NULLs as equal.
    tokenHash: { ...str(64, false), unique: true },
    // SHA-256 of the KOReader sync key (the MD5 the app sends).
    secretHash: str(64),
    settings: text(),
    lastSeenAt: { type: DataTypes.DATE(3), allowNull: true },
    ...stamps()
  })
  await qi.addIndex('devices', ['userId', 'kind'])

  // Hashes KOReader uses to name a document, so its positions can be matched to a file.
  await qi.createTable('document_hashes', {
    fileId: { ...ref('files', 'CASCADE'), primaryKey: true },
    // MD5 of twelve 1 KiB samples (KOReader's default "binary" method).
    partialMd5: str(32, false),
    // MD5 of the file name (KOReader's "file name" method).
    nameMd5: str(32, false),
    size: { type: DataTypes.BIGINT, allowNull: true },
    mtime: { type: DataTypes.DATE, allowNull: true },
    ...stamps()
  })
  await qi.addIndex('document_hashes', ['partialMd5'])
  await qi.addIndex('document_hashes', ['nameMd5'])

  // KOReader positions, kept exactly as sent so they read back byte for byte.
  await qi.createTable('kosync_progress', {
    id: id(),
    userId: ref('users', 'CASCADE'),
    document: str(255, false),
    progress: { type: DataTypes.TEXT, allowNull: false },
    percentage: { type: DataTypes.DOUBLE, allowNull: false },
    device: str(255, false),
    deviceId: str(255),
    metadata: text(),
    // Unix seconds, set by the server.
    timestamp: { type: DataTypes.BIGINT, allowNull: false },
    holdingId: ref('holdings', 'SET NULL', true),
    ...stamps()
  })
  await qi.addIndex('kosync_progress', ['userId', 'document'], { unique: true, name: 'kosync_progress_doc' })

  // Reading state as a Kobo reports it, per user and book.
  await qi.createTable('kobo_reading_states', {
    id: id(),
    userId: ref('users', 'CASCADE'),
    holdingId: ref('holdings', 'CASCADE'),
    // ReadyToRead, Reading or Finished
    status: str(20, false),
    timesStartedReading: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 0 },
    lastTimeStartedReading: { type: DataTypes.DATE(3), allowNull: true },
    progressPercent: { type: DataTypes.DOUBLE, allowNull: true },
    contentSourceProgressPercent: { type: DataTypes.DOUBLE, allowNull: true },
    locationValue: text(),
    locationType: str(40),
    locationSource: text(),
    spentReadingMinutes: { type: DataTypes.INTEGER, allowNull: true },
    remainingTimeMinutes: { type: DataTypes.INTEGER, allowNull: true },
    ...stamps()
  })
  await qi.addIndex('kobo_reading_states', ['userId', 'holdingId'], { unique: true, name: 'kobo_reading_states_book' })
  await qi.addIndex('kobo_reading_states', ['userId', 'updatedAt'])

  // Books a Kobo already has, so the next sync sends only what changed.
  await qi.createTable('kobo_synced_books', {
    id: id(),
    deviceId: ref('devices', 'CASCADE'),
    holdingId: { type: DataTypes.UUID, allowNull: false },
    archived: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false },
    syncedAt: { type: DataTypes.DATE(3), allowNull: false },
    ...stamps()
  })
  await qi.addIndex('kobo_synced_books', ['deviceId', 'holdingId'], { unique: true, name: 'kobo_synced_books_unique' })
}

export async function down({ context: qi }: { context: QueryInterface }): Promise<void> {
  await qi.dropTable('kobo_synced_books')
  await qi.dropTable('kobo_reading_states')
  await qi.dropTable('kosync_progress')
  await qi.dropTable('document_hashes')
  await qi.dropTable('devices')
}

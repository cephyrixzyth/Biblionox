import { DataTypes, type QueryInterface } from 'sequelize'

// Reading trackers and highlight services a person links (each backed by a tracker plugin), the
// books and series linked to an entry there, and which highlights were already sent. User, work
// and series ids are plain columns: SQL Server refuses a second cascade path, and code tidies
// rows that point at something removed.
// Each column gets its own definition object: some dialects write into it while creating the table.
const col = {
  get id() {
    return { type: DataTypes.UUID, primaryKey: true, allowNull: false }
  },
  get text() {
    return { type: DataTypes.TEXT, allowNull: true }
  },
  get when() {
    return { type: DataTypes.DATE(3), allowNull: true }
  },
  get stamps() {
    return { createdAt: { type: DataTypes.DATE(3), allowNull: false }, updatedAt: { type: DataTypes.DATE(3), allowNull: false } }
  }
}

export async function up({ context: qi }: { context: QueryInterface }): Promise<void> {
  await qi.createTable('tracker_accounts', {
    id: col.id,
    userId: { type: DataTypes.UUID, allowNull: false },
    pluginId: { type: DataTypes.STRING(120), allowNull: false },
    // The account name on the service, once linked.
    name: { type: DataTypes.STRING(255), allowNull: true },
    // linking, linked or sign-in (the sign-in stopped working)
    status: { type: DataTypes.STRING(20), allowNull: false },
    // The plugin's connection settings (JSON, secret fields encrypted), encrypted sign-in data and
    // the encrypted state of a sign-in in progress.
    settings: col.text,
    credentials: col.text,
    pending: col.text,
    keyFingerprint: { type: DataTypes.STRING(16), allowNull: true },
    // What to sync, as JSON: push, pull, ratings, highlights.
    options: col.text,
    lastSyncAt: col.when,
    lastPullAt: col.when,
    // Summary of the last sync (JSON) and its error, if it failed.
    lastResult: col.text,
    lastError: col.text,
    ...col.stamps
  })
  await qi.addIndex('tracker_accounts', ['userId'])

  await qi.createTable('tracker_links', {
    id: col.id,
    accountId: { type: DataTypes.UUID, allowNull: false, references: { model: 'tracker_accounts', key: 'id' }, onDelete: 'CASCADE' },
    // work or series (manga and comics are tracked per series)
    subjectType: { type: DataTypes.STRING(10), allowNull: false },
    subjectId: { type: DataTypes.UUID, allowNull: false },
    // linked, unmatched (no confident match: someone picks one) or ignored
    status: { type: DataTypes.STRING(12), allowNull: false },
    remoteId: { type: DataTypes.STRING(120), allowNull: true },
    url: { type: DataTypes.STRING(500), allowNull: true },
    title: { type: DataTypes.STRING(500), allowNull: true },
    // Candidates for an unmatched link (JSON), and the state last sent or received (JSON).
    candidates: col.text,
    lastSent: col.text,
    lastSentAt: col.when,
    ...col.stamps
  })
  await qi.addIndex('tracker_links', ['accountId', 'subjectType', 'subjectId'], { unique: true, name: 'tracker_links_subject' })
  await qi.addIndex('tracker_links', ['accountId', 'remoteId'], { name: 'tracker_links_remote' })

  await qi.createTable('tracker_exports', {
    id: col.id,
    accountId: { type: DataTypes.UUID, allowNull: false, references: { model: 'tracker_accounts', key: 'id' }, onDelete: 'CASCADE' },
    annotationId: { type: DataTypes.UUID, allowNull: false },
    // Hash of the text and note sent, so an edited highlight is sent again.
    digest: { type: DataTypes.STRING(64), allowNull: false },
    sentAt: { type: DataTypes.DATE(3), allowNull: false }
  })
  await qi.addIndex('tracker_exports', ['accountId', 'annotationId'], { unique: true, name: 'tracker_exports_annotation' })
}

export async function down({ context: qi }: { context: QueryInterface }): Promise<void> {
  await qi.dropTable('tracker_exports')
  await qi.dropTable('tracker_links')
  await qi.dropTable('tracker_accounts')
}

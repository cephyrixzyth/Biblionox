import { DataTypes, type QueryInterface } from 'sequelize'

// Files found in the inbox folder, waiting for someone to review and accept them.
export async function up({ context: qi }: { context: QueryInterface }): Promise<void> {
  await qi.createTable('inbox_items', {
    id: { type: DataTypes.UUID, primaryKey: true, allowNull: false },
    // A single file, or a folder of audio tracks that belong together.
    path: { type: DataTypes.TEXT, allowNull: false },
    pathHash: { type: DataTypes.STRING(64), allowNull: false, unique: true },
    // new, accepted or rejected
    status: { type: DataTypes.STRING(20), allowNull: false },
    format: { type: DataTypes.STRING(20), allowNull: false },
    // What the scan worked out: title, authors, series, files and so on (JSON).
    detected: { type: DataTypes.TEXT, allowNull: true },
    // Metadata provider matches (JSON).
    candidates: { type: DataTypes.TEXT, allowNull: true },
    size: { type: DataTypes.BIGINT, allowNull: true },
    libraryId: { type: DataTypes.UUID, allowNull: true },
    workId: { type: DataTypes.UUID, allowNull: true },
    createdAt: { type: DataTypes.DATE(3), allowNull: false },
    updatedAt: { type: DataTypes.DATE(3), allowNull: false }
  })
  await qi.addIndex('inbox_items', ['status', 'createdAt'])
}

export async function down({ context: qi }: { context: QueryInterface }): Promise<void> {
  await qi.dropTable('inbox_items')
}

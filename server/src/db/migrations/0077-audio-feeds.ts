import { DataTypes, type QueryInterface } from 'sequelize'

// Private podcast-style feeds of an audiobook, so it plays in any podcast app. The address carries
// a key; only its hash is kept.
export async function up({ context: qi }: { context: QueryInterface }): Promise<void> {
  await qi.createTable('audio_feeds', {
    id: { type: DataTypes.UUID, primaryKey: true, allowNull: false },
    tokenHash: { type: DataTypes.STRING(64), allowNull: false, unique: true },
    userId: { type: DataTypes.UUID, allowNull: false, references: { model: 'users', key: 'id' }, onDelete: 'CASCADE' },
    workId: { type: DataTypes.UUID, allowNull: false, references: { model: 'works', key: 'id' }, onDelete: 'CASCADE' },
    holdingId: { type: DataTypes.UUID, allowNull: false },
    lastUsedAt: { type: DataTypes.DATE, allowNull: true },
    createdAt: { type: DataTypes.DATE, allowNull: false }
  })
  await qi.addIndex('audio_feeds', ['userId', 'workId'])
}

export async function down({ context: qi }: { context: QueryInterface }): Promise<void> {
  await qi.dropTable('audio_feeds')
}

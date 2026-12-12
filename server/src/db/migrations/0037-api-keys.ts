import { DataTypes, type QueryInterface } from 'sequelize'

// Named API keys for scripts and other apps. Only a hash of each key is kept; the prefix finds it.
export async function up({ context: qi }: { context: QueryInterface }): Promise<void> {
  await qi.createTable('api_keys', {
    id: { type: DataTypes.UUID, primaryKey: true, allowNull: false },
    userId: { type: DataTypes.UUID, allowNull: false, references: { model: 'users', key: 'id' }, onDelete: 'CASCADE', onUpdate: 'NO ACTION' },
    name: { type: DataTypes.STRING(120), allowNull: false },
    prefix: { type: DataTypes.STRING(16), allowNull: false, unique: true },
    keyHash: { type: DataTypes.STRING(64), allowNull: false },
    readOnly: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false },
    expiresAt: { type: DataTypes.DATE(3), allowNull: true },
    lastUsedAt: { type: DataTypes.DATE(3), allowNull: true },
    revokedAt: { type: DataTypes.DATE(3), allowNull: true },
    createdAt: { type: DataTypes.DATE(3), allowNull: false }
  })
  await qi.addIndex('api_keys', ['userId'])
}

export async function down({ context: qi }: { context: QueryInterface }): Promise<void> {
  await qi.dropTable('api_keys')
}

import { DataTypes, type QueryInterface } from 'sequelize'

// Links that show one book or one shelf to anyone who has them. Only a hash of each link's key is
// kept. The shelf has no reference: it and the link both go with their owner, and SQL Server
// refuses two such paths to one table. A link whose shelf is gone shows nothing.
export async function up({ context: qi }: { context: QueryInterface }): Promise<void> {
  await qi.createTable('share_links', {
    id: { type: DataTypes.UUID, primaryKey: true, allowNull: false },
    tokenHash: { type: DataTypes.STRING(64), allowNull: false, unique: true },
    userId: { type: DataTypes.UUID, allowNull: false, references: { model: 'users', key: 'id' }, onDelete: 'CASCADE' },
    workId: { type: DataTypes.UUID, allowNull: true, references: { model: 'works', key: 'id' }, onDelete: 'CASCADE' },
    shelfId: { type: DataTypes.UUID, allowNull: true },
    downloads: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false },
    expiresAt: { type: DataTypes.DATE(3), allowNull: true },
    lastUsedAt: { type: DataTypes.DATE(3), allowNull: true },
    createdAt: { type: DataTypes.DATE(3), allowNull: false }
  })
  await qi.addIndex('share_links', ['userId'], { name: 'share_links_user' })
}

export async function down({ context: qi }: { context: QueryInterface }): Promise<void> {
  await qi.dropTable('share_links')
}

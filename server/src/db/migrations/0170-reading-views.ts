import { DataTypes, type QueryInterface } from 'sequelize'

// How one person likes a comic shown: per book, or for every book of a series. The target is a
// work or a series, so it has no foreign key; a row left behind by a removed one is never read.
export async function up({ context: qi }: { context: QueryInterface }): Promise<void> {
  await qi.createTable('reading_views', {
    id: { type: DataTypes.UUID, primaryKey: true, allowNull: false },
    userId: { type: DataTypes.UUID, allowNull: false, references: { model: 'users', key: 'id' }, onDelete: 'CASCADE', onUpdate: 'NO ACTION' },
    scope: { type: DataTypes.STRING(10), allowNull: false },
    targetId: { type: DataTypes.UUID, allowNull: false },
    settings: { type: DataTypes.TEXT, allowNull: true },
    createdAt: { type: DataTypes.DATE(3), allowNull: false },
    updatedAt: { type: DataTypes.DATE(3), allowNull: false }
  })
  await qi.addIndex('reading_views', ['userId', 'scope', 'targetId'], { unique: true, name: 'reading_views_target' })
}

export async function down({ context: qi }: { context: QueryInterface }): Promise<void> {
  await qi.dropTable('reading_views')
}

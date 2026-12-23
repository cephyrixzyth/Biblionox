import { DataTypes, type QueryInterface } from 'sequelize'

// A like on one line of the activity list. The list is read live from the journal, so a line is
// named by a key made from the row behind it (see social/reactions.ts), not by a row of its own.
export async function up({ context: qi }: { context: QueryInterface }): Promise<void> {
  await qi.createTable('social_likes', {
    id: { type: DataTypes.UUID, primaryKey: true, allowNull: false },
    itemKey: { type: DataTypes.STRING(120), allowNull: false },
    // Whose activity it is. No cascade (a second cascade path from users); removed in code.
    ownerId: { type: DataTypes.UUID, allowNull: false },
    userId: { type: DataTypes.UUID, allowNull: false, references: { model: 'users', key: 'id' }, onDelete: 'CASCADE', onUpdate: 'NO ACTION' },
    createdAt: { type: DataTypes.DATE(3), allowNull: false }
  })
  await qi.addIndex('social_likes', ['itemKey', 'userId'], { unique: true, name: 'social_likes_item_user' })
  await qi.addIndex('social_likes', ['ownerId'])
}

export async function down({ context: qi }: { context: QueryInterface }): Promise<void> {
  await qi.dropTable('social_likes')
}

import { DataTypes, type QueryInterface } from 'sequelize'

// A comment on one line of the activity list, keyed the same way as a like.
export async function up({ context: qi }: { context: QueryInterface }): Promise<void> {
  await qi.createTable('social_comments', {
    id: { type: DataTypes.UUID, primaryKey: true, allowNull: false },
    itemKey: { type: DataTypes.STRING(120), allowNull: false },
    // Whose activity it is. No cascade (a second cascade path from users); removed in code.
    ownerId: { type: DataTypes.UUID, allowNull: false },
    userId: { type: DataTypes.UUID, allowNull: false, references: { model: 'users', key: 'id' }, onDelete: 'CASCADE', onUpdate: 'NO ACTION' },
    text: { type: DataTypes.TEXT, allowNull: false },
    createdAt: { type: DataTypes.DATE(3), allowNull: false }
  })
  await qi.addIndex('social_comments', ['itemKey', 'createdAt'])
  await qi.addIndex('social_comments', ['ownerId'])
}

export async function down({ context: qi }: { context: QueryInterface }): Promise<void> {
  await qi.dropTable('social_comments')
}

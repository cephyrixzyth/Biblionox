import { DataTypes, type QueryInterface } from 'sequelize'

// Whose activity a person has chosen to follow. Following only narrows the activity list: it
// never shows anything the follower couldn't already see.
export async function up({ context: qi }: { context: QueryInterface }): Promise<void> {
  await qi.createTable('social_follows', {
    id: { type: DataTypes.UUID, primaryKey: true, allowNull: false },
    followerId: { type: DataTypes.UUID, allowNull: false, references: { model: 'users', key: 'id' }, onDelete: 'CASCADE', onUpdate: 'NO ACTION' },
    // No cascade here: two cascade paths from users to one table are refused by SQL Server.
    // Deleting a person removes these rows in code (see forgetPerson in social/together.ts).
    followeeId: { type: DataTypes.UUID, allowNull: false },
    createdAt: { type: DataTypes.DATE(3), allowNull: false }
  })
  await qi.addIndex('social_follows', ['followerId', 'followeeId'], { unique: true, name: 'social_follows_pair' })
  await qi.addIndex('social_follows', ['followeeId'])
}

export async function down({ context: qi }: { context: QueryInterface }): Promise<void> {
  await qi.dropTable('social_follows')
}

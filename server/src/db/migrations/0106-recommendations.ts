import { DataTypes, type QueryInterface } from 'sequelize'

const user = { type: DataTypes.UUID, allowNull: false, references: { model: 'users', key: 'id' }, onDelete: 'CASCADE', onUpdate: 'NO ACTION' }

// A book one person recommends to another person on this server.
export async function up({ context: qi }: { context: QueryInterface }): Promise<void> {
  await qi.createTable('recommendations', {
    id: { type: DataTypes.UUID, primaryKey: true, allowNull: false },
    fromUserId: user,
    // No cascade here: two cascade paths from users to one table are refused by SQL Server.
    // Deleting a person removes these rows in code (see social/recommend.ts).
    toUserId: { type: DataTypes.UUID, allowNull: false },
    workId: { type: DataTypes.UUID, allowNull: false, references: { model: 'works', key: 'id' }, onDelete: 'CASCADE', onUpdate: 'NO ACTION' },
    note: { type: DataTypes.TEXT, allowNull: true },
    dismissedAt: { type: DataTypes.DATE(3), allowNull: true },
    createdAt: { type: DataTypes.DATE(3), allowNull: false },
    updatedAt: { type: DataTypes.DATE(3), allowNull: false }
  })
  await qi.addIndex('recommendations', ['fromUserId', 'toUserId', 'workId'], { unique: true, name: 'recommendations_from_to_work' })
  await qi.addIndex('recommendations', ['toUserId', 'createdAt'])
}

export async function down({ context: qi }: { context: QueryInterface }): Promise<void> {
  await qi.dropTable('recommendations')
}

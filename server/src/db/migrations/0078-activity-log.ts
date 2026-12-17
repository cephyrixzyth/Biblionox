import { DataTypes, type QueryInterface } from 'sequelize'

// Who changed what in the library: an admin's audit trail and each book's history.
export async function up({ context: qi }: { context: QueryInterface }): Promise<void> {
  await qi.createTable('activity_events', {
    id: { type: DataTypes.UUID, primaryKey: true, allowNull: false },
    at: { type: DataTypes.DATE(3), allowNull: false },
    // Null for the server itself (scans, scheduled jobs).
    userId: { type: DataTypes.UUID, allowNull: true },
    username: { type: DataTypes.STRING(100), allowNull: true },
    action: { type: DataTypes.STRING(120), allowNull: false },
    workId: { type: DataTypes.UUID, allowNull: true },
    summary: { type: DataTypes.TEXT, allowNull: true }
  })
  await qi.addIndex('activity_events', ['at'])
  await qi.addIndex('activity_events', ['workId', 'at'])
}

export async function down({ context: qi }: { context: QueryInterface }): Promise<void> {
  await qi.dropTable('activity_events')
}

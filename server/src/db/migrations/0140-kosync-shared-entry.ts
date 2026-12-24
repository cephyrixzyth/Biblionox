import { DataTypes, type QueryInterface } from 'sequelize'

// Which shared progress entry a KOReader device's last save made. When the newest entry for the
// book is a different one, it came from another reader, and KOReader is offered that place.
export async function up({ context: qi }: { context: QueryInterface }): Promise<void> {
  await qi.addColumn('kosync_progress', 'eventId', { type: DataTypes.UUID, allowNull: true })
}

export async function down({ context: qi }: { context: QueryInterface }): Promise<void> {
  await qi.removeColumn('kosync_progress', 'eventId')
}

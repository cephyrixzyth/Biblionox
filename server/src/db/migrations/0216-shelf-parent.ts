import { DataTypes, type QueryInterface } from 'sequelize'

// A shelf can stand inside another. No foreign key: SQL Server won't have one that points back at
// its own table and clears itself, so removing a shelf moves what was inside it up (api/shelves.ts).
export async function up({ context: qi }: { context: QueryInterface }): Promise<void> {
  await qi.addColumn('reading_shelves', 'parentId', { type: DataTypes.UUID, allowNull: true })
}

export async function down({ context: qi }: { context: QueryInterface }): Promise<void> {
  await qi.removeColumn('reading_shelves', 'parentId')
}

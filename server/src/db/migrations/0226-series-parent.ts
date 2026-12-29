import { DataTypes, type QueryInterface } from 'sequelize'

// A series can be part of a bigger one, at a place in it. No foreign key, for the same reason as
// shelves (0216): SQL Server won't have one that points back at its own table and clears itself.
export async function up({ context: qi }: { context: QueryInterface }): Promise<void> {
  await qi.addColumn('series', 'parentId', { type: DataTypes.UUID, allowNull: true })
  await qi.addColumn('series', 'parentPlace', { type: DataTypes.STRING(20), allowNull: true })
}

export async function down({ context: qi }: { context: QueryInterface }): Promise<void> {
  await qi.removeColumn('series', 'parentPlace')
  await qi.removeColumn('series', 'parentId')
}

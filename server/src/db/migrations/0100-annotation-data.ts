import { DataTypes, type QueryInterface } from 'sequelize'

// Where a mark sits on a page, as JSON: the boxes of a PDF highlight, the spot of a pinned note,
// or the pen strokes of a drawing. A page of handwriting outgrows a plain TEXT column on MySQL
// and MariaDB (64 KB), so this one is the long kind.
export async function up({ context: qi }: { context: QueryInterface }): Promise<void> {
  await qi.addColumn('annotations', 'data', { type: DataTypes.TEXT('long'), allowNull: true })
}

export async function down({ context: qi }: { context: QueryInterface }): Promise<void> {
  await qi.removeColumn('annotations', 'data')
}

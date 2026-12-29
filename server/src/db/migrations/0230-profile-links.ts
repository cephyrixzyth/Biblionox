import { DataTypes, type QueryInterface } from 'sequelize'

// A share link can show a person's reading instead of a book or shelf: the name they chose for it and which parts.
export async function up({ context: qi }: { context: QueryInterface }): Promise<void> {
  await qi.addColumn('share_links', 'profile', { type: DataTypes.TEXT, allowNull: true })
}

export async function down({ context: qi }: { context: QueryInterface }): Promise<void> {
  await qi.removeColumn('share_links', 'profile')
}

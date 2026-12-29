import { DataTypes, type QueryInterface } from 'sequelize'

// An audiobook made from an ebook can have a voice for each character: who has which, as JSON.
export async function up({ context: qi }: { context: QueryInterface }): Promise<void> {
  await qi.addColumn('narrations', 'voices', { type: DataTypes.TEXT, allowNull: true })
}

export async function down({ context: qi }: { context: QueryInterface }): Promise<void> {
  await qi.removeColumn('narrations', 'voices')
}

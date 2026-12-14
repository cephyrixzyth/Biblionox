import { DataTypes, type QueryInterface } from 'sequelize'

export async function up({ context: qi }: { context: QueryInterface }) {
  await qi.createTable('comic_list_sources', {
    arcId: { type: DataTypes.UUID, primaryKey: true, references: { model: 'series', key: 'id' }, onDelete: 'CASCADE' },
    userId: { type: DataTypes.UUID, primaryKey: true, references: { model: 'users', key: 'id' }, onDelete: 'CASCADE' },
    xml: { type: DataTypes.TEXT('long'), allowNull: false }
  })
}

export async function down({ context: qi }: { context: QueryInterface }) {
  await qi.dropTable('comic_list_sources')
}

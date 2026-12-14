import { DataTypes, type QueryInterface } from 'sequelize'

export async function up({ context: qi }: { context: QueryInterface }) {
  await qi.createTable('periodical_issues', {
    workId: { type: DataTypes.UUID, primaryKey: true, references: { model: 'works', key: 'id' }, onDelete: 'CASCADE' },
    seriesId: { type: DataTypes.UUID, allowNull: false, references: { model: 'series', key: 'id' }, onDelete: 'CASCADE' },
    issueDate: { type: DataTypes.STRING(10), allowNull: false },
    volume: DataTypes.STRING(50),
    issueLabel: DataTypes.STRING(100)
  })
  await qi.addIndex('periodical_issues', ['seriesId', 'issueDate'])
}

export async function down({ context: qi }: { context: QueryInterface }) {
  await qi.dropTable('periodical_issues')
}

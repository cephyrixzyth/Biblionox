import { DataTypes, type QueryInterface } from 'sequelize'

// What a book's details were before each change to them, so a change can be undone.
export async function up({ context: qi }: { context: QueryInterface }): Promise<void> {
  const long = ['mysql', 'mariadb'].includes(qi.sequelize.getDialect()) ? DataTypes.TEXT('long') : DataTypes.TEXT
  await qi.createTable('work_changes', {
    id: { type: DataTypes.UUID, primaryKey: true, allowNull: false },
    workId: { type: DataTypes.UUID, allowNull: false, references: { model: 'works', key: 'id' }, onDelete: 'CASCADE', onUpdate: 'NO ACTION' },
    seq: { type: DataTypes.INTEGER, allowNull: false },
    kind: { type: DataTypes.STRING(10), allowNull: false },
    // Names rather than links, so the list still reads right when the account or the source is gone.
    by: { type: DataTypes.STRING(100), allowNull: true },
    from: { type: DataTypes.STRING(80), allowNull: true },
    before: { type: long, allowNull: false },
    createdAt: { type: DataTypes.DATE(3), allowNull: false }
  })
  await qi.addIndex('work_changes', ['workId', 'seq'])
}

export async function down({ context: qi }: { context: QueryInterface }): Promise<void> {
  await qi.dropTable('work_changes')
}

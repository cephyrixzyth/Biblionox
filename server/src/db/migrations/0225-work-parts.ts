import { DataTypes, type QueryInterface } from 'sequelize'

// The stories, essays or poems inside one book, and who has read which.
export async function up({ context: qi }: { context: QueryInterface }): Promise<void> {
  await qi.createTable('work_parts', {
    id: { type: DataTypes.UUID, primaryKey: true, allowNull: false },
    workId: { type: DataTypes.UUID, allowNull: false, references: { model: 'works', key: 'id' }, onDelete: 'CASCADE', onUpdate: 'NO ACTION' },
    position: { type: DataTypes.INTEGER, allowNull: false },
    title: { type: DataTypes.STRING(300), allowNull: false },
    authors: { type: DataTypes.STRING(300), allowNull: true }
  })
  await qi.addIndex('work_parts', ['workId'])
  await qi.createTable('work_part_reads', {
    id: { type: DataTypes.UUID, primaryKey: true, allowNull: false },
    partId: { type: DataTypes.UUID, allowNull: false, references: { model: 'work_parts', key: 'id' }, onDelete: 'CASCADE', onUpdate: 'NO ACTION' },
    userId: { type: DataTypes.UUID, allowNull: false, references: { model: 'users', key: 'id' }, onDelete: 'CASCADE', onUpdate: 'NO ACTION' },
    readAt: { type: DataTypes.DATE(3), allowNull: false }
  })
  await qi.addIndex('work_part_reads', ['userId', 'partId'], { unique: true, name: 'work_part_reads_user_part' })
}

export async function down({ context: qi }: { context: QueryInterface }): Promise<void> {
  await qi.dropTable('work_part_reads')
  await qi.dropTable('work_parts')
}

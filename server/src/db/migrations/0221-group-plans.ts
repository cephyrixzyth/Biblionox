import { DataTypes, type QueryInterface } from 'sequelize'
import { dropColumn } from '../drop-column.js'

// A reading group's next meeting, and the books it votes on for its next read.
export async function up({ context: qi }: { context: QueryInterface }): Promise<void> {
  await qi.addColumn('reading_groups', 'meetAt', { type: DataTypes.DATE(3), allowNull: true })
  await qi.addColumn('reading_groups', 'meetPlace', { type: DataTypes.STRING(200), allowNull: true })
  await qi.addColumn('reading_groups', 'readTo', { type: DataTypes.DOUBLE, allowNull: true })
  await qi.createTable('reading_group_picks', {
    id: { type: DataTypes.UUID, primaryKey: true, allowNull: false },
    groupId: { type: DataTypes.UUID, allowNull: false, references: { model: 'reading_groups', key: 'id' }, onDelete: 'CASCADE', onUpdate: 'NO ACTION' },
    // No link to works: the group's own book leads there already, one path too many for SQL Server.
    workId: { type: DataTypes.UUID, allowNull: false },
    addedBy: { type: DataTypes.UUID, allowNull: false },
    createdAt: { type: DataTypes.DATE(3), allowNull: false }
  })
  await qi.addIndex('reading_group_picks', ['groupId', 'workId'], { unique: true, name: 'reading_group_picks_group_work' })
  await qi.createTable('reading_group_votes', {
    id: { type: DataTypes.UUID, primaryKey: true, allowNull: false },
    pickId: { type: DataTypes.UUID, allowNull: false, references: { model: 'reading_group_picks', key: 'id' }, onDelete: 'CASCADE', onUpdate: 'NO ACTION' },
    userId: { type: DataTypes.UUID, allowNull: false },
    createdAt: { type: DataTypes.DATE(3), allowNull: false }
  })
  await qi.addIndex('reading_group_votes', ['pickId', 'userId'], { unique: true, name: 'reading_group_votes_pick_user' })
}

export async function down({ context: qi }: { context: QueryInterface }): Promise<void> {
  await qi.dropTable('reading_group_votes')
  await qi.dropTable('reading_group_picks')
  for (const c of ['readTo', 'meetPlace', 'meetAt']) await dropColumn(qi, 'reading_groups', c)
}

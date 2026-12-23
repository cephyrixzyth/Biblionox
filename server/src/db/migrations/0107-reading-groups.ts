import { DataTypes, type QueryInterface } from 'sequelize'

const group = { type: DataTypes.UUID, allowNull: false, references: { model: 'reading_groups', key: 'id' }, onDelete: 'CASCADE', onUpdate: 'NO ACTION' }

// Reading together: a few people read the same book and leave notes along the way.
export async function up({ context: qi }: { context: QueryInterface }): Promise<void> {
  await qi.createTable('reading_groups', {
    id: { type: DataTypes.UUID, primaryKey: true, allowNull: false },
    workId: { type: DataTypes.UUID, allowNull: false, references: { model: 'works', key: 'id' }, onDelete: 'CASCADE', onUpdate: 'NO ACTION' },
    name: { type: DataTypes.STRING(120), allowNull: true },
    createdBy: { type: DataTypes.UUID, allowNull: false },
    createdAt: { type: DataTypes.DATE(3), allowNull: false },
    updatedAt: { type: DataTypes.DATE(3), allowNull: false }
  })
  await qi.addIndex('reading_groups', ['workId'])

  // People leave these tables in code when their account is deleted (social/together.ts): a
  // cascade from users as well as from reading_groups is one path too many for SQL Server.
  await qi.createTable('reading_group_members', {
    id: { type: DataTypes.UUID, primaryKey: true, allowNull: false },
    groupId: group,
    userId: { type: DataTypes.UUID, allowNull: false },
    invitedBy: { type: DataTypes.UUID, allowNull: true },
    // Null until the person says yes: nobody's place in a book is shown before that.
    joinedAt: { type: DataTypes.DATE(3), allowNull: true },
    createdAt: { type: DataTypes.DATE(3), allowNull: false }
  })
  await qi.addIndex('reading_group_members', ['groupId', 'userId'], { unique: true, name: 'reading_group_members_group_user' })
  await qi.addIndex('reading_group_members', ['userId'])

  await qi.createTable('reading_group_notes', {
    id: { type: DataTypes.UUID, primaryKey: true, allowNull: false },
    groupId: group,
    userId: { type: DataTypes.UUID, allowNull: false },
    // How far into the book the note was written, 0 to 1. Others see it once they get there.
    fraction: { type: DataTypes.DOUBLE, allowNull: false },
    text: { type: DataTypes.TEXT, allowNull: false },
    createdAt: { type: DataTypes.DATE(3), allowNull: false }
  })
  await qi.addIndex('reading_group_notes', ['groupId', 'fraction'])
}

export async function down({ context: qi }: { context: QueryInterface }): Promise<void> {
  await qi.dropTable('reading_group_notes')
  await qi.dropTable('reading_group_members')
  await qi.dropTable('reading_groups')
}

import { DataTypes, type QueryInterface } from 'sequelize'

// Rooms and shelves for physical copies, and loan reminders.
export async function up({ context: qi }: { context: QueryInterface }): Promise<void> {
  await qi.createTable('rooms', {
    id: { type: DataTypes.UUID, primaryKey: true, allowNull: false },
    name: { type: DataTypes.STRING(120), allowNull: false },
    note: { type: DataTypes.TEXT, allowNull: true },
    position: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 0 },
    createdAt: { type: DataTypes.DATE, allowNull: false },
    updatedAt: { type: DataTypes.DATE, allowNull: false }
  })
  await qi.createTable('shelves', {
    id: { type: DataTypes.UUID, primaryKey: true, allowNull: false },
    roomId: {
      type: DataTypes.UUID,
      allowNull: false,
      references: { model: 'rooms', key: 'id' },
      onDelete: 'CASCADE',
      onUpdate: 'NO ACTION'
    },
    name: { type: DataTypes.STRING(120), allowNull: false },
    note: { type: DataTypes.TEXT, allowNull: true },
    position: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 0 },
    createdAt: { type: DataTypes.DATE, allowNull: false },
    updatedAt: { type: DataTypes.DATE, allowNull: false }
  })
  await qi.addIndex('shelves', ['roomId'])

  // No foreign key: holdings already sit on a cascade path from works. Deleting a shelf clears
  // this column in code. The room and shelf text columns keep a readable copy of the names.
  await qi.addColumn('holdings', 'shelfId', { type: DataTypes.UUID, allowNull: true })
  await qi.addIndex('holdings', ['shelfId'])

  await qi.addColumn('loans', 'contact', { type: DataTypes.STRING(255), allowNull: true })
  await qi.addColumn('loans', 'remindedAt', { type: DataTypes.DATE, allowNull: true })
}

export async function down({ context: qi }: { context: QueryInterface }): Promise<void> {
  await qi.removeColumn('loans', 'remindedAt')
  await qi.removeColumn('loans', 'contact')
  await qi.removeIndex('holdings', ['shelfId'])
  await qi.removeColumn('holdings', 'shelfId')
  await qi.dropTable('shelves')
  await qi.dropTable('rooms')
}

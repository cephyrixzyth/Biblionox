import { DataTypes, type QueryInterface } from 'sequelize'

// Each person's Up Next list: the audiobooks to play after the current one, in order.
// holdingId has no foreign key: holdings already cascade from works, and a second cascade path
// into this table is refused by some databases. A queued copy that has gone is skipped on read.
export async function up({ context: qi }: { context: QueryInterface }): Promise<void> {
  await qi.createTable('play_queue_items', {
    id: { type: DataTypes.UUID, primaryKey: true, allowNull: false },
    userId: {
      type: DataTypes.UUID,
      allowNull: false,
      references: { model: 'users', key: 'id' },
      onDelete: 'CASCADE',
      onUpdate: 'NO ACTION'
    },
    workId: {
      type: DataTypes.UUID,
      allowNull: false,
      references: { model: 'works', key: 'id' },
      onDelete: 'CASCADE',
      onUpdate: 'NO ACTION'
    },
    holdingId: { type: DataTypes.UUID, allowNull: true },
    position: { type: DataTypes.INTEGER, allowNull: false },
    createdAt: { type: DataTypes.DATE(3), allowNull: false }
  })
  await qi.addIndex('play_queue_items', ['userId', 'position'])
  await qi.addIndex('play_queue_items', ['workId'])
}

export async function down({ context: qi }: { context: QueryInterface }): Promise<void> {
  await qi.dropTable('play_queue_items')
}

import { DataTypes, type QueryInterface } from 'sequelize'

// The undo log for renames, refiles and inbox moves. One batch per action; the newest 20 are kept.
export async function up({ context: qi }: { context: QueryInterface }): Promise<void> {
  await qi.createTable('file_batches', {
    id: { type: DataTypes.UUID, primaryKey: true, allowNull: false },
    // rename or inbox
    kind: { type: DataTypes.STRING(20), allowNull: false },
    label: { type: DataTypes.STRING(500), allowNull: false },
    // applied or undone
    status: { type: DataTypes.STRING(20), allowNull: false },
    // For inbox batches, the inbox item the move came from.
    ref: { type: DataTypes.UUID, allowNull: true },
    count: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 0 },
    undoneAt: { type: DataTypes.DATE(3), allowNull: true },
    createdAt: { type: DataTypes.DATE(3), allowNull: false },
    updatedAt: { type: DataTypes.DATE(3), allowNull: false }
  })
  await qi.addIndex('file_batches', ['createdAt'])

  await qi.createTable('file_operations', {
    id: { type: DataTypes.UUID, primaryKey: true, allowNull: false },
    batchId: {
      type: DataTypes.UUID,
      allowNull: false,
      references: { model: 'file_batches', key: 'id' },
      onDelete: 'CASCADE',
      onUpdate: 'NO ACTION'
    },
    seq: { type: DataTypes.INTEGER, allowNull: false },
    fileId: { type: DataTypes.UUID, allowNull: true },
    holdingId: { type: DataTypes.UUID, allowNull: true },
    fromPath: { type: DataTypes.TEXT, allowNull: false },
    toPath: { type: DataTypes.TEXT, allowNull: false },
    // Holding folder before and after, so undo restores it exactly.
    fromFolder: { type: DataTypes.TEXT, allowNull: true },
    toFolder: { type: DataTypes.TEXT, allowNull: true }
  })
  await qi.addIndex('file_operations', ['batchId', 'seq'])
}

export async function down({ context: qi }: { context: QueryInterface }): Promise<void> {
  await qi.dropTable('file_operations')
  await qi.dropTable('file_batches')
}

import { DataTypes, type QueryInterface } from 'sequelize'

// Audiobooks made from an ebook by a speech server. textFileId and holdingId are plain columns
// (no foreign key) because works, holdings and files already cascade into each other, and SQL
// Server refuses a second cascade path.
export async function up({ context: qi }: { context: QueryInterface }): Promise<void> {
  await qi.createTable('narrations', {
    id: { type: DataTypes.UUID, primaryKey: true, allowNull: false },
    workId: {
      type: DataTypes.UUID,
      allowNull: false,
      references: { model: 'works', key: 'id' },
      onDelete: 'CASCADE',
      onUpdate: 'NO ACTION'
    },
    textFileId: { type: DataTypes.UUID, allowNull: false },
    voice: { type: DataTypes.STRING(100), allowNull: false },
    speed: { type: DataTypes.DOUBLE, allowNull: false, defaultValue: 1 },
    // queued, running, ready, failed or cancelled
    status: { type: DataTypes.STRING(20), allowNull: false },
    stage: { type: DataTypes.STRING(20), allowNull: true },
    progress: { type: DataTypes.DOUBLE, allowNull: false, defaultValue: 0 },
    error: { type: DataTypes.TEXT, allowNull: true },
    jobId: { type: DataTypes.UUID, allowNull: true },
    // The audiobook copy it made.
    holdingId: { type: DataTypes.UUID, allowNull: true },
    createdBy: { type: DataTypes.UUID, allowNull: true },
    createdAt: { type: DataTypes.DATE(3), allowNull: false },
    updatedAt: { type: DataTypes.DATE(3), allowNull: false }
  })
  await qi.addIndex('narrations', ['workId'])
}

export async function down({ context: qi }: { context: QueryInterface }): Promise<void> {
  await qi.dropTable('narrations')
}

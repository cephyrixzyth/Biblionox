import { DataTypes, type QueryInterface } from 'sequelize'

// Short tags a person puts on their highlights. userId is a plain column: accounts already cascade
// into annotations, and SQL Server refuses a second cascade path.
export async function up({ context: qi }: { context: QueryInterface }): Promise<void> {
  await qi.createTable('annotation_topics', {
    id: { type: DataTypes.UUID, primaryKey: true, allowNull: false },
    annotationId: {
      type: DataTypes.UUID,
      allowNull: false,
      references: { model: 'annotations', key: 'id' },
      onDelete: 'CASCADE',
      onUpdate: 'NO ACTION'
    },
    userId: { type: DataTypes.UUID, allowNull: false },
    name: { type: DataTypes.STRING(60), allowNull: false },
    // Folded to lower case without accents, so "Café" and "cafe" are one topic on every database.
    norm: { type: DataTypes.STRING(60), allowNull: false }
  })
  await qi.addIndex('annotation_topics', ['annotationId', 'norm'], { unique: true, name: 'annotation_topics_once' })
  await qi.addIndex('annotation_topics', ['userId', 'norm'], { name: 'annotation_topics_user' })
}

export async function down({ context: qi }: { context: QueryInterface }): Promise<void> {
  await qi.dropTable('annotation_topics')
}

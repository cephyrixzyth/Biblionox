import { DataTypes, type QueryInterface } from 'sequelize'

// One table for every highlight, note and bookmark: made in the readers, synced from devices or
// imported from files. workId and holdingId are plain columns (no foreign key) because works and
// holdings already cascade into each other, and SQL Server refuses a second cascade path.
export async function up({ context: qi }: { context: QueryInterface }): Promise<void> {
  await qi.createTable('annotations', {
    id: { type: DataTypes.UUID, primaryKey: true, allowNull: false },
    userId: {
      type: DataTypes.UUID,
      allowNull: false,
      references: { model: 'users', key: 'id' },
      onDelete: 'CASCADE',
      onUpdate: 'NO ACTION'
    },
    workId: { type: DataTypes.UUID, allowNull: true },
    holdingId: { type: DataTypes.UUID, allowNull: true },
    // highlight, note or bookmark
    kind: { type: DataTypes.STRING(20), allowNull: false },
    text: { type: DataTypes.TEXT, allowNull: true },
    note: { type: DataTypes.TEXT, allowNull: true },
    // EPUB CFI, "page:<n>", a device position, or JSON for richer positions
    locator: { type: DataTypes.TEXT, allowNull: true },
    chapter: { type: DataTypes.STRING(500), allowNull: true },
    color: { type: DataTypes.STRING(30), allowNull: true },
    // app, koreader, kobo, kindle-clippings, ...
    source: { type: DataTypes.STRING(40), allowNull: false },
    // Stable id within the source, so re-imports and re-syncs update instead of duplicating.
    // Never null: rows made in the app use their own id.
    externalKey: { type: DataTypes.STRING(128), allowNull: false },
    // What the source called the book, kept for rows not yet linked to a work.
    bookTitle: { type: DataTypes.STRING(500), allowNull: true },
    bookAuthor: { type: DataTypes.STRING(255), allowNull: true },
    // Soft delete, so device sync can pass removals on.
    deletedAt: { type: DataTypes.DATE(3), allowNull: true },
    createdAt: { type: DataTypes.DATE(3), allowNull: false },
    updatedAt: { type: DataTypes.DATE(3), allowNull: false }
  })
  await qi.addIndex('annotations', ['userId', 'source', 'externalKey'], { unique: true, name: 'annotations_source_key' })
  await qi.addIndex('annotations', ['userId', 'workId'])
}

export async function down({ context: qi }: { context: QueryInterface }): Promise<void> {
  await qi.dropTable('annotations')
}

import { DataTypes, type QueryInterface } from 'sequelize'

// Full-text search inside books. Each readable file's text is kept in passages; "norm" is the
// same text folded to lower case without accents, so a plain LIKE finds it on every database.
export async function up({ context: qi }: { context: QueryInterface }): Promise<void> {
  await qi.createTable('book_text_files', {
    id: { type: DataTypes.UUID, primaryKey: true, allowNull: false },
    fileId: {
      type: DataTypes.UUID,
      allowNull: false,
      references: { model: 'files', key: 'id' },
      onDelete: 'CASCADE',
      onUpdate: 'NO ACTION'
    },
    // Not a foreign key: works already reach files through editions and holdings, and some
    // databases refuse two delete paths to one table.
    workId: { type: DataTypes.UUID, allowNull: false },
    mtime: { type: DataTypes.DATE(3), allowNull: true },
    size: { type: DataTypes.BIGINT, allowNull: true },
    status: { type: DataTypes.STRING(10), allowNull: false },
    passages: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 0 },
    error: { type: DataTypes.TEXT, allowNull: true },
    indexedAt: { type: DataTypes.DATE(3), allowNull: false }
  })
  await qi.addIndex('book_text_files', ['fileId'], { unique: true, name: 'book_text_files_file' })
  await qi.addIndex('book_text_files', ['workId'])

  await qi.createTable('book_text', {
    id: { type: DataTypes.UUID, primaryKey: true, allowNull: false },
    textFileId: {
      type: DataTypes.UUID,
      allowNull: false,
      references: { model: 'book_text_files', key: 'id' },
      onDelete: 'CASCADE',
      onUpdate: 'NO ACTION'
    },
    workId: { type: DataTypes.UUID, allowNull: false },
    seq: { type: DataTypes.INTEGER, allowNull: false },
    // The section inside the book (an EPUB spine item), so a reader can open there.
    href: { type: DataTypes.STRING(500), allowNull: true },
    chapter: { type: DataTypes.STRING(500), allowNull: true },
    text: { type: DataTypes.TEXT, allowNull: false },
    norm: { type: DataTypes.TEXT, allowNull: false }
  })
  await qi.addIndex('book_text', ['textFileId', 'seq'])
  await qi.addIndex('book_text', ['workId'])
}

export async function down({ context: qi }: { context: QueryInterface }): Promise<void> {
  await qi.dropTable('book_text')
  await qi.dropTable('book_text_files')
}

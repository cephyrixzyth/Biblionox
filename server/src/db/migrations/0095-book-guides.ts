import { DataTypes, type QueryInterface } from 'sequelize'

// "The story so far" and the guide to a book's characters and terms, written by the AI service
// the server owner set up. A guide belongs to one read text file and is cut into parts in
// reading order; a reader is only ever shown parts that end before their place in the book.
export async function up({ context: qi }: { context: QueryInterface }): Promise<void> {
  await qi.createTable('book_guides', {
    id: { type: DataTypes.UUID, primaryKey: true, allowNull: false },
    textFileId: {
      type: DataTypes.UUID,
      allowNull: false,
      references: { model: 'book_text_files', key: 'id' },
      onDelete: 'CASCADE',
      onUpdate: 'NO ACTION'
    },
    // Not a foreign key: works already reach files another way (see 0056).
    workId: { type: DataTypes.UUID, allowNull: false },
    // When the text this guide was cut from was read; a newer reading of the file starts the guide again.
    textIndexedAt: { type: DataTypes.DATE(3), allowNull: false },
    model: { type: DataTypes.STRING(200), allowNull: true },
    parts: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 0 },
    chars: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 0 },
    // The last part anyone has asked for; the job writes parts up to here and no further.
    wantedPart: { type: DataTypes.INTEGER, allowNull: false, defaultValue: -1 },
    jobId: { type: DataTypes.UUID, allowNull: true },
    createdAt: { type: DataTypes.DATE(3), allowNull: false },
    updatedAt: { type: DataTypes.DATE(3), allowNull: false }
  })
  await qi.addIndex('book_guides', ['textFileId'], { unique: true, name: 'book_guides_text_file' })

  await qi.createTable('book_guide_parts', {
    id: { type: DataTypes.UUID, primaryKey: true, allowNull: false },
    guideId: {
      type: DataTypes.UUID,
      allowNull: false,
      references: { model: 'book_guides', key: 'id' },
      onDelete: 'CASCADE',
      onUpdate: 'NO ACTION'
    },
    idx: { type: DataTypes.INTEGER, allowNull: false },
    // The passages (book_text.seq) this part covers, both ends included.
    fromSeq: { type: DataTypes.INTEGER, allowNull: false },
    toSeq: { type: DataTypes.INTEGER, allowNull: false },
    // Characters of book text before this part, and in it.
    startChar: { type: DataTypes.INTEGER, allowNull: false },
    chars: { type: DataTypes.INTEGER, allowNull: false },
    chapter: { type: DataTypes.STRING(500), allowNull: true },
    // Empty until the part is written.
    summary: { type: DataTypes.TEXT, allowNull: true },
    story: { type: DataTypes.TEXT, allowNull: true },
    entries: { type: DataTypes.TEXT, allowNull: true },
    writtenAt: { type: DataTypes.DATE(3), allowNull: true }
  })
  await qi.addIndex('book_guide_parts', ['guideId', 'idx'], { unique: true, name: 'book_guide_parts_order' })
}

export async function down({ context: qi }: { context: QueryInterface }): Promise<void> {
  await qi.dropTable('book_guide_parts')
  await qi.dropTable('book_guides')
}

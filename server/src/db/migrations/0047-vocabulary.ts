import { DataTypes, type QueryInterface } from 'sequelize'

// Words a person saves while reading, with where they met them and how well they know them.
// workId is a plain column (no foreign key), as on annotations, to keep one cascade path for
// SQL Server; a removed book leaves its words in the list.
export async function up({ context: qi }: { context: QueryInterface }): Promise<void> {
  await qi.createTable('vocabulary_words', {
    id: { type: DataTypes.UUID, primaryKey: true, allowNull: false },
    userId: {
      type: DataTypes.UUID,
      allowNull: false,
      references: { model: 'users', key: 'id' },
      onDelete: 'CASCADE',
      onUpdate: 'NO ACTION'
    },
    // As saved, and in lower case for finding it again.
    word: { type: DataTypes.STRING(200), allowNull: false },
    term: { type: DataTypes.STRING(200), allowNull: false },
    language: { type: DataTypes.STRING(35), allowNull: false },
    // The sentence it was found in.
    context: { type: DataTypes.TEXT, allowNull: true },
    definition: { type: DataTypes.TEXT, allowNull: true },
    note: { type: DataTypes.TEXT, allowNull: true },
    workId: { type: DataTypes.UUID, allowNull: true },
    locator: { type: DataTypes.TEXT, allowNull: true },
    // new, learning or known
    state: { type: DataTypes.STRING(10), allowNull: false },
    // How many times it was looked up or saved again.
    lookups: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 1 },
    createdAt: { type: DataTypes.DATE(3), allowNull: false },
    updatedAt: { type: DataTypes.DATE(3), allowNull: false }
  })
  await qi.addIndex('vocabulary_words', ['userId', 'language', 'term'], { unique: true, name: 'vocabulary_words_user_term' })
  await qi.addIndex('vocabulary_words', ['userId', 'workId'])
}

export async function down({ context: qi }: { context: QueryInterface }): Promise<void> {
  await qi.dropTable('vocabulary_words')
}

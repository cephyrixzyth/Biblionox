import { DataTypes, type QueryInterface } from 'sequelize'

// Reading history brought in from another app (a Goodreads or StoryGraph export) or a tracker,
// for books that aren't in the library yet. Each row becomes the person's status, rating and
// reads on the book once it arrives. Rows for books already in the library never land here.
export async function up({ context: qi }: { context: QueryInterface }): Promise<void> {
  await qi.createTable('history_pending', {
    id: { type: DataTypes.UUID, primaryKey: true, allowNull: false },
    userId: { type: DataTypes.UUID, allowNull: false },
    // csv-goodreads, csv-storygraph or a tracker plugin id
    source: { type: DataTypes.STRING(40), allowNull: false },
    // The book's id at the source, so a second import updates instead of adding.
    externalId: { type: DataTypes.STRING(120), allowNull: false },
    title: { type: DataTypes.STRING(500), allowNull: false },
    author: { type: DataTypes.STRING(255), allowNull: true },
    isbn: { type: DataTypes.STRING(17), allowNull: true },
    // Status, rating, review, dates, shelves (JSON).
    data: { type: DataTypes.TEXT, allowNull: true },
    // Set when the book turned up and the history was applied.
    workId: { type: DataTypes.UUID, allowNull: true },
    appliedAt: { type: DataTypes.DATE(3), allowNull: true },
    createdAt: { type: DataTypes.DATE(3), allowNull: false },
    updatedAt: { type: DataTypes.DATE(3), allowNull: false }
  })
  await qi.addIndex('history_pending', ['userId', 'source', 'externalId'], { unique: true, name: 'history_pending_source' })
  await qi.addIndex('history_pending', ['isbn'])
}

export async function down({ context: qi }: { context: QueryInterface }): Promise<void> {
  await qi.dropTable('history_pending')
}

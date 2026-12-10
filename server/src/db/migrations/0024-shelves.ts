import { DataTypes, type QueryInterface } from 'sequelize'

// Reading shelves (the physical ones are in 'shelves'): each person's own lists of books. A manual
// shelf holds the books put on it; a smart shelf holds a saved filter (rules, as JSON) and shows
// whatever matches it at the time.
export async function up({ context: qi }: { context: QueryInterface }): Promise<void> {
  await qi.createTable('reading_shelves', {
    id: { type: DataTypes.UUID, primaryKey: true, allowNull: false },
    userId: {
      type: DataTypes.UUID,
      allowNull: false,
      references: { model: 'users', key: 'id' },
      onDelete: 'CASCADE',
      onUpdate: 'NO ACTION'
    },
    name: { type: DataTypes.STRING(120), allowNull: false },
    // manual or smart
    kind: { type: DataTypes.STRING(10), allowNull: false },
    rules: { type: DataTypes.TEXT, allowNull: true },
    createdAt: { type: DataTypes.DATE(3), allowNull: false },
    updatedAt: { type: DataTypes.DATE(3), allowNull: false }
  })
  await qi.addIndex('reading_shelves', ['userId'])

  await qi.createTable('reading_shelf_items', {
    id: { type: DataTypes.UUID, primaryKey: true, allowNull: false },
    shelfId: {
      type: DataTypes.UUID,
      allowNull: false,
      references: { model: 'reading_shelves', key: 'id' },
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
    createdAt: { type: DataTypes.DATE(3), allowNull: false }
  })
  await qi.addIndex('reading_shelf_items', ['shelfId', 'workId'], { unique: true, name: 'reading_shelf_items_shelf_work' })
  await qi.addIndex('reading_shelf_items', ['workId'])
}

export async function down({ context: qi }: { context: QueryInterface }): Promise<void> {
  await qi.dropTable('reading_shelf_items')
  await qi.dropTable('reading_shelves')
}

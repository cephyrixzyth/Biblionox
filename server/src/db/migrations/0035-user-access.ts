import { DataTypes, type QueryInterface } from 'sequelize'

// Per-person access: which libraries someone sees, whether they may download, the highest age
// rating they see, tags hidden from them, and a kids mode. Works get an age rating and a list of
// tags that the limits can match.
const ref = (table: string) => ({
  type: DataTypes.UUID,
  allowNull: false,
  references: { model: table, key: 'id' },
  onDelete: 'CASCADE',
  onUpdate: 'NO ACTION'
})

export async function up({ context: qi }: { context: QueryInterface }): Promise<void> {
  // A new definition object per column: MSSQL changes the one it is given.
  await qi.addColumn('users', 'allLibraries', { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: true })
  await qi.addColumn('users', 'canDownload', { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: true })
  await qi.addColumn('users', 'maxAgeRating', { type: DataTypes.INTEGER, allowNull: true })
  await qi.addColumn('users', 'includeUnrated', { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: true })
  await qi.addColumn('users', 'hiddenTags', { type: DataTypes.TEXT, allowNull: true })
  await qi.addColumn('users', 'kidsMode', { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false })
  await qi.addColumn('users', 'kidsPinHash', { type: DataTypes.STRING(255), allowNull: true })
  await qi.addColumn('users', 'disabled', { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false })
  // Tokens issued before this time stop working ("sign out everywhere").
  await qi.addColumn('users', 'tokensValidAfter', { type: DataTypes.DATE(3), allowNull: true })

  await qi.addColumn('works', 'ageRating', { type: DataTypes.INTEGER, allowNull: true })

  await qi.createTable('user_library_grants', {
    id: { type: DataTypes.UUID, primaryKey: true, allowNull: false },
    userId: ref('users'),
    libraryId: ref('libraries'),
    createdAt: { type: DataTypes.DATE, allowNull: false }
  })
  await qi.addIndex('user_library_grants', ['userId', 'libraryId'], { unique: true, name: 'user_library_grants_user_library' })
  await qi.addIndex('user_library_grants', ['libraryId'])

  await qi.createTable('work_tags', {
    id: { type: DataTypes.UUID, primaryKey: true, allowNull: false },
    workId: ref('works'),
    // Lower case, so matching ignores case on every database.
    tag: { type: DataTypes.STRING(120), allowNull: false },
    createdAt: { type: DataTypes.DATE, allowNull: false }
  })
  await qi.addIndex('work_tags', ['workId', 'tag'], { unique: true, name: 'work_tags_work_tag' })
  await qi.addIndex('work_tags', ['tag'])
}

export async function down({ context: qi }: { context: QueryInterface }): Promise<void> {
  await qi.dropTable('work_tags')
  await qi.dropTable('user_library_grants')
  await qi.removeColumn('works', 'ageRating')
  for (const c of ['tokensValidAfter', 'disabled', 'kidsPinHash', 'kidsMode', 'hiddenTags', 'includeUnrated', 'maxAgeRating', 'canDownload', 'allLibraries']) {
    await qi.removeColumn('users', c)
  }
}

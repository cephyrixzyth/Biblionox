import { DataTypes, type QueryInterface } from 'sequelize'

const stamps = () => ({ createdAt: { type: DataTypes.DATE(3), allowNull: false }, updatedAt: { type: DataTypes.DATE(3), allowNull: false } })
const id = () => ({ type: DataTypes.UUID, primaryKey: true, allowNull: false })
const work = (allowNull: boolean) => ({ type: DataTypes.UUID, allowNull, references: { model: 'works', key: 'id' }, onDelete: 'CASCADE', onUpdate: 'NO ACTION' })

// Books made from the web: articles saved from a page, and serials that grow as their feed does.
export async function up({ context: qi }: { context: QueryInterface }): Promise<void> {
  await qi.createTable('web_articles', {
    id: id(),
    workId: work(false),
    url: { type: DataTypes.TEXT, allowNull: false },
    urlHash: { type: DataTypes.STRING(64), allowNull: false },
    site: { type: DataTypes.STRING(200), allowNull: true },
    savedBy: { type: DataTypes.UUID, allowNull: true },
    ...stamps()
  })
  await qi.addIndex('web_articles', ['urlHash'], { unique: true, name: 'web_articles_url' })
  await qi.addIndex('web_articles', ['workId'])

  await qi.createTable('serials', {
    id: id(),
    // Empty until the first chapter is in. Taking the book out of the library ends the following.
    workId: work(true),
    fileId: { type: DataTypes.UUID, allowNull: true },
    libraryId: { type: DataTypes.UUID, allowNull: true },
    addedBy: { type: DataTypes.UUID, allowNull: true },
    feedUrl: { type: DataTypes.TEXT, allowNull: false },
    feedHash: { type: DataTypes.STRING(64), allowNull: false },
    title: { type: DataTypes.STRING(500), allowNull: false },
    author: { type: DataTypes.STRING(255), allowNull: true },
    description: { type: DataTypes.TEXT, allowNull: true },
    siteUrl: { type: DataTypes.TEXT, allowNull: true },
    imageUrl: { type: DataTypes.TEXT, allowNull: true },
    language: { type: DataTypes.STRING(35), allowNull: true },
    pages: { type: DataTypes.STRING(10), allowNull: false },
    paused: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false },
    checkEveryHours: { type: DataTypes.INTEGER, allowNull: false },
    etag: { type: DataTypes.STRING(255), allowNull: true },
    lastModified: { type: DataTypes.STRING(100), allowNull: true },
    lastCheckedAt: { type: DataTypes.DATE(3), allowNull: true },
    nextCheckAt: { type: DataTypes.DATE(3), allowNull: true },
    lastError: { type: DataTypes.TEXT, allowNull: true },
    failures: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 0 },
    ...stamps()
  })
  await qi.addIndex('serials', ['feedHash'], { unique: true, name: 'serials_feed' })
  await qi.addIndex('serials', ['workId'])
  await qi.addIndex('serials', ['nextCheckAt'])

  await qi.createTable('serial_chapters', {
    id: id(),
    serialId: { type: DataTypes.UUID, allowNull: false, references: { model: 'serials', key: 'id' }, onDelete: 'CASCADE', onUpdate: 'NO ACTION' },
    number: { type: DataTypes.INTEGER, allowNull: false },
    guidHash: { type: DataTypes.STRING(64), allowNull: false },
    title: { type: DataTypes.STRING(500), allowNull: false },
    link: { type: DataTypes.TEXT, allowNull: true },
    publishedAt: { type: DataTypes.DATE(3), allowNull: true },
    status: { type: DataTypes.STRING(10), allowNull: false },
    tries: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 0 },
    html: { type: DataTypes.TEXT('long'), allowNull: true },
    ...stamps()
  })
  await qi.addIndex('serial_chapters', ['serialId', 'guidHash'], { unique: true, name: 'serial_chapters_guid' })
  await qi.addIndex('serial_chapters', ['serialId', 'number'], { name: 'serial_chapters_number' })
}

export async function down({ context: qi }: { context: QueryInterface }): Promise<void> {
  await qi.dropTable('serial_chapters')
  await qi.dropTable('serials')
  await qi.dropTable('web_articles')
}

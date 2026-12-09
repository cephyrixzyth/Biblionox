import { DataTypes, type QueryInterface } from 'sequelize'

// Read-along: one row per pairing of an ebook file with an audiobook. The sync map and the
// marked-up chapters are stored gzipped in `data`, so a database backup carries them; they took
// the alignment service minutes to hours to make. textFileId and audioHoldingId are plain
// columns (no foreign key) because works, holdings and files already cascade into each other,
// and SQL Server refuses a second cascade path.
export async function up({ context: qi }: { context: QueryInterface }): Promise<void> {
  await qi.createTable('readalongs', {
    id: { type: DataTypes.UUID, primaryKey: true, allowNull: false },
    workId: {
      type: DataTypes.UUID,
      allowNull: false,
      references: { model: 'works', key: 'id' },
      onDelete: 'CASCADE',
      onUpdate: 'NO ACTION'
    },
    textFileId: { type: DataTypes.UUID, allowNull: false },
    audioHoldingId: { type: DataTypes.UUID, allowNull: false },
    // JSON list of the audio file ids, in the order they were aligned.
    audioFileIds: { type: DataTypes.TEXT, allowNull: false },
    // pending until a sync map has been stored, then ready.
    status: { type: DataTypes.STRING(20), allowNull: false },
    language: { type: DataTypes.STRING(35), allowNull: false },
    model: { type: DataTypes.STRING(40), allowNull: true },
    // SHA-256 of the input files' ids, sizes and modification times; a change makes the map stale.
    inputKey: { type: DataTypes.STRING(64), allowNull: false },
    jobId: { type: DataTypes.UUID, allowNull: true },
    stage: { type: DataTypes.STRING(20), allowNull: true },
    progress: { type: DataTypes.DOUBLE, allowNull: false, defaultValue: 0 },
    // JSON: sentence counts and seconds aligned.
    stats: { type: DataTypes.TEXT, allowNull: true },
    // LONGTEXT on MySQL and MariaDB, whose plain TEXT stops at 64 KB; the others have no limit.
    data: { type: ['mysql', 'mariadb'].includes(qi.sequelize.getDialect()) ? DataTypes.TEXT('long') : DataTypes.TEXT, allowNull: true },
    createdBy: { type: DataTypes.UUID, allowNull: true },
    createdAt: { type: DataTypes.DATE(3), allowNull: false },
    updatedAt: { type: DataTypes.DATE(3), allowNull: false }
  })
  await qi.addIndex('readalongs', ['workId'])
  await qi.addIndex('readalongs', ['textFileId', 'audioHoldingId'], { unique: true, name: 'readalongs_pair' })
}

export async function down({ context: qi }: { context: QueryInterface }): Promise<void> {
  await qi.dropTable('readalongs')
}

import { DataTypes, type QueryInterface } from 'sequelize'

// Work sent to a Noctiflux server: a flow run on a file, or a Forge task on an audiobook. Kept
// after it ends for the history list and the space-saved total.
export async function up({ context: qi }: { context: QueryInterface }) {
  await qi.createTable('noctiflux_runs', {
    id: { type: DataTypes.UUID, primaryKey: true, allowNull: false },
    // "flow" or "forge".
    kind: { type: DataTypes.STRING(10), allowNull: false },
    action: { type: DataTypes.STRING(40), allowNull: false },
    // queued, sending, waiting, collecting, done, failed, cancelled
    status: { type: DataTypes.STRING(12), allowNull: false },
    // Not foreign keys: a run outlives the book it changed, and inbox runs have no book at all.
    workId: { type: DataTypes.UUID, allowNull: true },
    holdingId: { type: DataTypes.UUID, allowNull: true },
    fileId: { type: DataTypes.UUID, allowNull: true },
    jobId: { type: DataTypes.UUID, allowNull: true },
    flowUid: { type: DataTypes.STRING(36), allowNull: true },
    flowName: { type: DataTypes.STRING(255), allowNull: true },
    // Noctiflux' id for the work: a file record, a FileDrop receipt or a Forge task.
    remoteId: { type: DataTypes.STRING(100), allowNull: true },
    sourcePath: { type: DataTypes.TEXT, allowNull: false },
    resultPath: { type: DataTypes.TEXT, allowNull: true },
    originalsDir: { type: DataTypes.TEXT, allowNull: true },
    originalSize: { type: DataTypes.BIGINT, allowNull: true },
    finalSize: { type: DataTypes.BIGINT, allowNull: true },
    progress: { type: DataTypes.FLOAT, allowNull: false, defaultValue: 0 },
    // A short outcome for the person, such as "Language: eng" or "Unpacked 12 files".
    summary: { type: DataTypes.TEXT, allowNull: true },
    error: { type: DataTypes.TEXT, allowNull: true },
    requestedBy: { type: DataTypes.UUID, allowNull: true },
    createdAt: { type: DataTypes.DATE(3), allowNull: false },
    updatedAt: { type: DataTypes.DATE(3), allowNull: false },
    finishedAt: { type: DataTypes.DATE(3), allowNull: true }
  })
  await qi.addIndex('noctiflux_runs', ['holdingId'])
  await qi.addIndex('noctiflux_runs', ['status'])
  await qi.addIndex('noctiflux_runs', ['createdAt'])
}

export async function down({ context: qi }: { context: QueryInterface }) {
  await qi.dropTable('noctiflux_runs')
}

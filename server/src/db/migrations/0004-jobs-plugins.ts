import { DataTypes, type QueryInterface } from 'sequelize'

export async function up({ context: qi }: { context: QueryInterface }): Promise<void> {
  await qi.createTable('jobs', {
    id: { type: DataTypes.UUID, primaryKey: true, allowNull: false },
    type: { type: DataTypes.STRING(80), allowNull: false },
    // queued, running, paused, done, failed, cancelled
    status: { type: DataTypes.STRING(20), allowNull: false },
    // Index of the next stage to run; finished stages are never repeated after a restart.
    stage: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 0 },
    payload: { type: DataTypes.TEXT, allowNull: true },
    state: { type: DataTypes.TEXT, allowNull: true },
    progress: { type: DataTypes.DOUBLE, allowNull: false, defaultValue: 0 },
    attempts: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 0 },
    maxAttempts: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 3 },
    error: { type: DataTypes.TEXT, allowNull: true },
    runAfter: { type: DataTypes.DATE(3), allowNull: false },
    lockedBy: { type: DataTypes.STRING(64), allowNull: true },
    lockedAt: { type: DataTypes.DATE(3), allowNull: true },
    finishedAt: { type: DataTypes.DATE(3), allowNull: true },
    createdAt: { type: DataTypes.DATE(3), allowNull: false },
    updatedAt: { type: DataTypes.DATE(3), allowNull: false }
  })
  await qi.addIndex('jobs', ['status', 'runAfter'])

  await qi.createTable('plugins', {
    id: { type: DataTypes.STRING(120), primaryKey: true, allowNull: false },
    version: { type: DataTypes.STRING(40), allowNull: false },
    // builtin, folder or url
    origin: { type: DataTypes.STRING(20), allowNull: false },
    sourceUrl: { type: DataTypes.TEXT, allowNull: true },
    manifest: { type: DataTypes.TEXT, allowNull: false },
    // Permissions the admin approved; a plugin never gets more than this.
    grantedPermissions: { type: DataTypes.TEXT, allowNull: false },
    enabled: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false },
    createdAt: { type: DataTypes.DATE, allowNull: false },
    updatedAt: { type: DataTypes.DATE, allowNull: false }
  })

  await qi.createTable('plugin_scopes', {
    id: { type: DataTypes.UUID, primaryKey: true, allowNull: false },
    pluginId: {
      type: DataTypes.STRING(120),
      allowNull: false,
      references: { model: 'plugins', key: 'id' },
      onDelete: 'CASCADE',
      onUpdate: 'NO ACTION'
    },
    // "global", "library:<id>" or "user:<id>"
    scope: { type: DataTypes.STRING(60), allowNull: false },
    enabled: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: true },
    settings: { type: DataTypes.TEXT, allowNull: true },
    createdAt: { type: DataTypes.DATE, allowNull: false },
    updatedAt: { type: DataTypes.DATE, allowNull: false }
  })
  await qi.addIndex('plugin_scopes', ['pluginId', 'scope'], { unique: true, name: 'plugin_scopes_unique' })
}

export async function down({ context: qi }: { context: QueryInterface }): Promise<void> {
  await qi.dropTable('plugin_scopes')
  await qi.dropTable('plugins')
  await qi.dropTable('jobs')
}

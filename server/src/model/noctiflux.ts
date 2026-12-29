import { DataTypes, Model, type Sequelize } from 'sequelize'

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export class NoctifluxRun extends Model<any, any> {}

export const NOCTIFLUX_RUN_STATUSES = ['queued', 'sending', 'waiting', 'collecting', 'done', 'failed', 'cancelled'] as const
export type NoctifluxRunStatus = (typeof NOCTIFLUX_RUN_STATUSES)[number]

/** Called from initModels. */
export function initNoctifluxModels(sequelize: Sequelize) {
  NoctifluxRun.init(
    {
      id: { type: DataTypes.UUID, primaryKey: true, defaultValue: DataTypes.UUIDV4 },
      kind: { type: DataTypes.STRING(10), allowNull: false, validate: { isIn: [['flow', 'forge', 'own']] } },
      action: { type: DataTypes.STRING(40), allowNull: false },
      status: { type: DataTypes.STRING(12), allowNull: false, defaultValue: 'queued', validate: { isIn: [NOCTIFLUX_RUN_STATUSES as unknown as string[]] } },
      workId: DataTypes.UUID,
      holdingId: DataTypes.UUID,
      fileId: DataTypes.UUID,
      jobId: DataTypes.UUID,
      flowUid: DataTypes.STRING(36),
      flowName: DataTypes.STRING(255),
      remoteId: DataTypes.STRING(100),
      sourcePath: { type: DataTypes.TEXT, allowNull: false },
      resultPath: DataTypes.TEXT,
      originalsDir: DataTypes.TEXT,
      originalSize: DataTypes.BIGINT,
      finalSize: DataTypes.BIGINT,
      progress: { type: DataTypes.FLOAT, allowNull: false, defaultValue: 0 },
      summary: DataTypes.TEXT,
      error: DataTypes.TEXT,
      requestedBy: DataTypes.UUID,
      createdAt: DataTypes.DATE(3),
      updatedAt: DataTypes.DATE(3),
      finishedAt: DataTypes.DATE(3)
    },
    { sequelize, tableName: 'noctiflux_runs' }
  )
}

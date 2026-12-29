import { DataTypes, Model, type Sequelize } from 'sequelize'
import type { Series, Work } from './index.js'

export class PeriodicalIssue extends Model {}

export function initPeriodicalIssue(sequelize: Sequelize, work: typeof Work, series: typeof Series) {
  PeriodicalIssue.init(
    {
      workId: { type: DataTypes.UUID, primaryKey: true },
      seriesId: { type: DataTypes.UUID, allowNull: false },
      issueDate: { type: DataTypes.STRING(10), allowNull: false },
      volume: DataTypes.STRING(50),
      issueLabel: DataTypes.STRING(100)
    },
    { sequelize, tableName: 'periodical_issues', timestamps: false }
  )
  PeriodicalIssue.belongsTo(work, { foreignKey: 'workId', as: 'work' })
  work.hasOne(PeriodicalIssue, { foreignKey: 'workId', as: 'periodicalIssue' })
  PeriodicalIssue.belongsTo(series, { foreignKey: 'seriesId', as: 'series' })
}

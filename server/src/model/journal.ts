import { DataTypes, Model, type Sequelize } from 'sequelize'
import { uuidKey } from './columns.js'

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export class WorkUserState extends Model<any, any> {}
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export class Read extends Model<any, any> {}
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export class ReadingSession extends Model<any, any> {}
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export class ReadingGoal extends Model<any, any> {}

/** Statuses a person can set on a book. With none set, the status comes from progress. */
export const USER_STATUSES = ['want', 'reading', 'paused', 'finished', 'dnf'] as const
export type UserStatus = (typeof USER_STATUSES)[number]
export const READ_OUTCOMES = ['reading', 'finished', 'dnf'] as const
export type ReadOutcome = (typeof READ_OUTCOMES)[number]
export const SESSION_KINDS = ['read', 'listen'] as const
export const GOAL_METRICS = ['books', 'minutes', 'pages', 'days'] as const
export const GOAL_PERIODS = ['day', 'week', 'month', 'year'] as const
export type GoalPeriod = (typeof GOAL_PERIODS)[number]

/** Ratings run 0.25 to 5 in quarter stars, which covers whole, half and quarter-star sources. */
export function isRating(v: unknown): v is number {
  return typeof v === 'number' && v >= 0.25 && v <= 5 && Number.isInteger(v * 4)
}

/** Called from initModels. */
export function initJournalModels(sequelize: Sequelize) {
  const userId = { type: DataTypes.UUID, allowNull: false }
  WorkUserState.init(
    {
      id: uuidKey,
      userId,
      workId: { type: DataTypes.UUID, allowNull: false },
      status: { type: DataTypes.STRING(12), allowNull: true, validate: { isIn: [USER_STATUSES as unknown as string[]] } },
      rating: { type: DataTypes.DOUBLE, allowNull: true, validate: { quarter: (v: unknown) => { if (v != null && !isRating(v)) throw new Error('rating must be 0.25 to 5 in quarter stars') } } },
      review: { type: DataTypes.TEXT, allowNull: true },
      reviewSpoilers: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false },
      favourite: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false },
      private: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false },
      wantPrint: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false },
      wantPrintAt: DataTypes.DATE(3),
      /** The day this person wants it finished by, as YYYY-MM-DD. */
      finishBy: { type: DataTypes.STRING(10), allowNull: true },
      createdAt: DataTypes.DATE(3),
      updatedAt: DataTypes.DATE(3)
    },
    { sequelize, tableName: 'work_user_states' }
  )
  Read.init(
    {
      id: uuidKey,
      userId,
      workId: { type: DataTypes.UUID, allowNull: false },
      startedAt: { type: DataTypes.DATE(3), allowNull: true },
      finishedAt: { type: DataTypes.DATE(3), allowNull: true },
      outcome: { type: DataTypes.STRING(12), allowNull: false, validate: { isIn: [READ_OUTCOMES as unknown as string[]] } },
      source: { type: DataTypes.STRING(40), allowNull: false, defaultValue: 'manual' },
      externalId: { type: DataTypes.STRING(120), allowNull: true },
      note: { type: DataTypes.TEXT, allowNull: true },
      createdAt: DataTypes.DATE(3),
      updatedAt: DataTypes.DATE(3)
    },
    { sequelize, tableName: 'reads' }
  )
  ReadingSession.init(
    {
      id: uuidKey,
      userId,
      holdingId: { type: DataTypes.UUID, allowNull: false },
      kind: { type: DataTypes.STRING(8), allowNull: false, validate: { isIn: [SESSION_KINDS as unknown as string[]] } },
      device: { type: DataTypes.STRING(120), allowNull: true },
      startedAt: { type: DataTypes.DATE(3), allowNull: false },
      endedAt: { type: DataTypes.DATE(3), allowNull: false },
      seconds: { type: DataTypes.INTEGER, allowNull: false },
      fromFraction: { type: DataTypes.DOUBLE, allowNull: true },
      toFraction: { type: DataTypes.DOUBLE, allowNull: true },
      pages: { type: DataTypes.INTEGER, allowNull: true },
      /** One of SITTING_MOODS (journal/sitting.ts). */
      mood: { type: DataTypes.STRING(16), allowNull: true },
      createdAt: DataTypes.DATE(3)
    },
    { sequelize, tableName: 'reading_sessions', updatedAt: false }
  )
  ReadingGoal.init(
    {
      id: uuidKey,
      userId,
      metric: { type: DataTypes.STRING(12), allowNull: false, validate: { isIn: [GOAL_METRICS as unknown as string[]] } },
      year: { type: DataTypes.INTEGER, allowNull: true },
      /** Null is what the metric has always meant: a year for books, a day for minutes. */
      period: { type: DataTypes.STRING(8), allowNull: true, validate: { isIn: [GOAL_PERIODS as unknown as string[]] } },
      target: { type: DataTypes.INTEGER, allowNull: false, validate: { min: 1 } },
      createdAt: DataTypes.DATE(3),
      updatedAt: DataTypes.DATE(3)
    },
    { sequelize, tableName: 'reading_goals' }
  )
}

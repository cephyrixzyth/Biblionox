import { DataTypes, type QueryInterface } from 'sequelize'

// The reading journal: what each person thinks of a book and when they read it.
//  - work_user_states: one row per person and work: a status they set themselves (want to read,
//    paused, did not finish...), a star rating, a review, favourite and private flags. With no
//    status set, the status shown is worked out from progress as before.
//  - reads: each time through a book, with start and finish dates. Re-read counts come from here,
//    and imports (CSV exports, trackers) add rows with their source and the id they had there.
//  - reading_sessions: one row per sitting (reading or listening), for stats and history.
//  - reading_goals: yearly book counts and daily minutes.
// Column definitions are built fresh per column: SQL Server's createTable mutates them.
// Each table hangs off users and one other table only, so SQL Server never sees two cascade paths
// (sessions point at holdings, which already cascade from works, so they keep no workId).
const userRef = () => ({
  type: DataTypes.UUID,
  allowNull: false,
  references: { model: 'users', key: 'id' },
  onDelete: 'CASCADE',
  onUpdate: 'NO ACTION'
})

const workRef = () => ({
  type: DataTypes.UUID,
  allowNull: false,
  references: { model: 'works', key: 'id' },
  onDelete: 'CASCADE',
  onUpdate: 'NO ACTION'
})

export async function up({ context: qi }: { context: QueryInterface }): Promise<void> {
  await qi.createTable('work_user_states', {
    id: { type: DataTypes.UUID, primaryKey: true, allowNull: false },
    userId: userRef(),
    workId: workRef(),
    // want, reading, paused, finished, dnf; null means "from progress"
    status: { type: DataTypes.STRING(12), allowNull: true },
    // 0.25 to 5 in quarter stars
    rating: { type: DataTypes.DOUBLE, allowNull: true },
    review: { type: DataTypes.TEXT, allowNull: true },
    reviewSpoilers: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false },
    favourite: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false },
    // kept out of other people's view and out of tracker sync
    private: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false },
    createdAt: { type: DataTypes.DATE(3), allowNull: false },
    updatedAt: { type: DataTypes.DATE(3), allowNull: false }
  })
  await qi.addIndex('work_user_states', ['userId', 'workId'], { unique: true, name: 'work_user_states_user_work' })
  await qi.addIndex('work_user_states', ['workId'])

  await qi.createTable('reads', {
    id: { type: DataTypes.UUID, primaryKey: true, allowNull: false },
    userId: userRef(),
    workId: workRef(),
    startedAt: { type: DataTypes.DATE(3), allowNull: true },
    finishedAt: { type: DataTypes.DATE(3), allowNull: true },
    // reading, finished, dnf
    outcome: { type: DataTypes.STRING(12), allowNull: false },
    // manual, progress, or an importer / tracker id such as csv-goodreads or hardcover
    source: { type: DataTypes.STRING(40), allowNull: false },
    externalId: { type: DataTypes.STRING(120), allowNull: true },
    createdAt: { type: DataTypes.DATE(3), allowNull: false },
    updatedAt: { type: DataTypes.DATE(3), allowNull: false }
  })
  await qi.addIndex('reads', ['userId', 'workId'])
  await qi.addIndex('reads', ['workId'])
  await qi.addIndex('reads', ['userId', 'source', 'externalId'], { name: 'reads_user_source_external' })

  await qi.createTable('reading_sessions', {
    id: { type: DataTypes.UUID, primaryKey: true, allowNull: false },
    userId: userRef(),
    holdingId: {
      type: DataTypes.UUID,
      allowNull: false,
      references: { model: 'holdings', key: 'id' },
      onDelete: 'CASCADE',
      onUpdate: 'NO ACTION'
    },
    // read or listen
    kind: { type: DataTypes.STRING(8), allowNull: false },
    device: { type: DataTypes.STRING(120), allowNull: true },
    startedAt: { type: DataTypes.DATE(3), allowNull: false },
    endedAt: { type: DataTypes.DATE(3), allowNull: false },
    seconds: { type: DataTypes.INTEGER, allowNull: false },
    fromFraction: { type: DataTypes.DOUBLE, allowNull: true },
    toFraction: { type: DataTypes.DOUBLE, allowNull: true },
    pages: { type: DataTypes.INTEGER, allowNull: true },
    createdAt: { type: DataTypes.DATE(3), allowNull: false }
  })
  await qi.addIndex('reading_sessions', ['userId', 'startedAt'])
  await qi.addIndex('reading_sessions', ['holdingId'])

  await qi.createTable('reading_goals', {
    id: { type: DataTypes.UUID, primaryKey: true, allowNull: false },
    userId: userRef(),
    // books (per year), minutes (per day)
    metric: { type: DataTypes.STRING(12), allowNull: false },
    // the year a book goal is for; null for a daily goal
    year: { type: DataTypes.INTEGER, allowNull: true },
    target: { type: DataTypes.INTEGER, allowNull: false },
    createdAt: { type: DataTypes.DATE(3), allowNull: false },
    updatedAt: { type: DataTypes.DATE(3), allowNull: false }
  })
  await qi.addIndex('reading_goals', ['userId'])
}

export async function down({ context: qi }: { context: QueryInterface }): Promise<void> {
  await qi.dropTable('reading_goals')
  await qi.dropTable('reading_sessions')
  await qi.dropTable('reads')
  await qi.dropTable('work_user_states')
}

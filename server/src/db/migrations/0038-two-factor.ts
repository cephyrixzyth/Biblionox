import { DataTypes, type QueryInterface } from 'sequelize'

// Two-step sign-in with an authenticator app (time-based codes) and one-time recovery codes.
export async function up({ context: qi }: { context: QueryInterface }): Promise<void> {
  // Encrypted with the server's secrets key.
  await qi.addColumn('users', 'totpSecret', { type: DataTypes.TEXT, allowNull: true })
  await qi.addColumn('users', 'totpEnabledAt', { type: DataTypes.DATE(3), allowNull: true })
  // The last code's time step, so a code can't be used twice.
  await qi.addColumn('users', 'totpLastStep', { type: DataTypes.INTEGER, allowNull: true })
  // Hashes of the unused recovery codes, as JSON.
  await qi.addColumn('users', 'recoveryCodes', { type: DataTypes.TEXT, allowNull: true })
}

export async function down({ context: qi }: { context: QueryInterface }): Promise<void> {
  for (const c of ['recoveryCodes', 'totpLastStep', 'totpEnabledAt', 'totpSecret']) await qi.removeColumn('users', c)
}

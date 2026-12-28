import { DataTypes, type QueryInterface } from 'sequelize'

// Reading challenges: a card of prompts to tick off with books. The prompts are kept as JSON on
// the card, as they are only ever read and changed together with it.
export async function up({ context: qi }: { context: QueryInterface }): Promise<void> {
  await qi.createTable('challenges', {
    id: { type: DataTypes.UUID, primaryKey: true, allowNull: false },
    userId: { type: DataTypes.UUID, allowNull: false, references: { model: 'users', key: 'id' }, onDelete: 'CASCADE', onUpdate: 'NO ACTION' },
    name: { type: DataTypes.STRING(120), allowNull: false },
    prompts: { type: DataTypes.TEXT, allowNull: false },
    createdAt: { type: DataTypes.DATE(3), allowNull: false },
    updatedAt: { type: DataTypes.DATE(3), allowNull: false }
  })
  await qi.addIndex('challenges', ['userId'])
}

export async function down({ context: qi }: { context: QueryInterface }): Promise<void> {
  await qi.dropTable('challenges')
}

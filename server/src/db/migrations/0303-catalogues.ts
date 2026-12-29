import { DataTypes, type QueryInterface } from 'sequelize'

// Other servers' and publishers' book catalogues (OPDS) that people can browse and add from.
export async function up({ context: qi }: { context: QueryInterface }): Promise<void> {
  await qi.createTable('catalogues', {
    id: { type: DataTypes.UUID, primaryKey: true, allowNull: false },
    name: { type: DataTypes.STRING(200), allowNull: false },
    url: { type: DataTypes.TEXT, allowNull: false },
    username: { type: DataTypes.STRING(200), allowNull: true },
    password: { type: DataTypes.TEXT, allowNull: true },
    createdAt: { type: DataTypes.DATE(3), allowNull: false },
    updatedAt: { type: DataTypes.DATE(3), allowNull: false }
  })
}

export async function down({ context: qi }: { context: QueryInterface }): Promise<void> {
  await qi.dropTable('catalogues')
}

import { DataTypes, type QueryInterface } from 'sequelize'
import { dropColumn } from '../drop-column.js'

// What someone records about a printed copy: when it was bought and for how much, whether it is
// signed or a first edition, and a note.
const COLUMNS = {
  boughtOn: { type: DataTypes.STRING(10), allowNull: true },
  price: { type: DataTypes.DOUBLE, allowNull: true },
  currency: { type: DataTypes.STRING(3), allowNull: true },
  signed: { type: DataTypes.BOOLEAN, allowNull: true },
  firstEdition: { type: DataTypes.BOOLEAN, allowNull: true },
  note: { type: DataTypes.STRING(1000), allowNull: true }
}

export async function up({ context: qi }: { context: QueryInterface }): Promise<void> {
  for (const [name, column] of Object.entries(COLUMNS)) await qi.addColumn('holdings', name, column)
}

export async function down({ context: qi }: { context: QueryInterface }): Promise<void> {
  for (const name of Object.keys(COLUMNS)) await dropColumn(qi, 'holdings', name)
}

import { DataTypes, type Model } from 'sequelize'

/** A TEXT column holding JSON, so every database stores it the same way. */
export function jsonColumn(field: string, fallback: unknown = null) {
  return {
    type: DataTypes.TEXT,
    allowNull: true,
    get(this: Model) {
      const raw = this.getDataValue(field) as string | null
      return raw == null ? fallback : JSON.parse(raw)
    },
    set(this: Model, value: unknown) {
      this.setDataValue(field, value == null ? null : JSON.stringify(value))
    }
  }
}

export const uuidKey = { type: DataTypes.UUID, primaryKey: true, defaultValue: DataTypes.UUIDV4 }

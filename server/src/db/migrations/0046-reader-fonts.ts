import { DataTypes, type QueryInterface } from 'sequelize'

// Fonts a person uploads for the ebook reader. The file is kept base64-encoded in the row, so a
// database backup carries it and every database stores it the same way.
export async function up({ context: qi }: { context: QueryInterface }): Promise<void> {
  await qi.createTable('reader_fonts', {
    id: { type: DataTypes.UUID, primaryKey: true, allowNull: false },
    userId: {
      type: DataTypes.UUID,
      allowNull: false,
      references: { model: 'users', key: 'id' },
      onDelete: 'CASCADE',
      onUpdate: 'NO ACTION'
    },
    family: { type: DataTypes.STRING(100), allowNull: false },
    // woff2, woff, ttf or otf
    format: { type: DataTypes.STRING(10), allowNull: false },
    size: { type: DataTypes.INTEGER, allowNull: false },
    // LONGTEXT on MySQL and MariaDB, whose plain TEXT stops at 64 KB.
    data: { type: ['mysql', 'mariadb'].includes(qi.sequelize.getDialect()) ? DataTypes.TEXT('long') : DataTypes.TEXT, allowNull: false },
    createdAt: { type: DataTypes.DATE(3), allowNull: false },
    updatedAt: { type: DataTypes.DATE(3), allowNull: false }
  })
  await qi.addIndex('reader_fonts', ['userId', 'family'], { unique: true, name: 'reader_fonts_user_family' })
}

export async function down({ context: qi }: { context: QueryInterface }): Promise<void> {
  await qi.dropTable('reader_fonts')
}

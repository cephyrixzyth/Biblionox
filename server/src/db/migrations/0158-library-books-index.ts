import type { QueryInterface } from 'sequelize'

// Listing one library looks up every copy in it to find its edition. With the edition in the index
// the database needn't open each copy, which halves the time in a library of tens of thousands.
// The new index is added first: MySQL won't let go of the only index behind a foreign key.
export async function up({ context: qi }: { context: QueryInterface }): Promise<void> {
  await qi.addIndex('holdings', ['libraryId', 'editionId'])
  await qi.removeIndex('holdings', ['libraryId'])
}

export async function down({ context: qi }: { context: QueryInterface }): Promise<void> {
  await qi.addIndex('holdings', ['libraryId'])
  await qi.removeIndex('holdings', ['libraryId', 'editionId'])
}

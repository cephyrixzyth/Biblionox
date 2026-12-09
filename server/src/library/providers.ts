/** Metadata providers in priority order, from METADATA_PROVIDERS (comma-separated plugin ids). */
export const providerOrder = () => (process.env.METADATA_PROVIDERS ?? 'builtin.open-library,builtin.google-books').split(',').map((s) => s.trim()).filter(Boolean)

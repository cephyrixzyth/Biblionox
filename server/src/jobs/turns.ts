const turns = new Map<string, Promise<unknown>>()

/**
 * Runs work that shares a key one piece at a time, in the order asked for. For work on one
 * record that both a scheduled round and a person can start: a tracker account's sync, a
 * followed series' check. Two at once would each add the same rows and one would fail.
 */
export function inTurn<T>(key: string, fn: () => Promise<T>): Promise<T> {
  const mine = (turns.get(key) ?? Promise.resolve()).then(fn, fn)
  const settled = mine.catch(() => undefined)
  turns.set(key, settled)
  void settled.then(() => {
    if (turns.get(key) === settled) turns.delete(key)
  })
  return mine
}

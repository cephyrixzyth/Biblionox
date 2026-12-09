import { existsSync } from 'node:fs'
import path from 'node:path'

/**
 * Path of a compiled module next to this one. Workers can only load JavaScript, so when the
 * server runs from TypeScript sources (tests, development) this points into dist/ instead.
 */
export function compiled(dir: string, name: string): string {
  const local = path.join(dir, `${name}.js`)
  if (existsSync(local)) return local
  const parts = dir.split(path.sep)
  const src = parts.lastIndexOf('src')
  if (src === -1) return local
  parts[src] = 'dist'
  return path.join(parts.join(path.sep), `${name}.js`)
}

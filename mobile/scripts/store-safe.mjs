// Checks that the phone apps stay fit for the app stores: no source plugins, no download
// engines and no DRM tools on the device. Those features live on the server only.
//
//   node scripts/store-safe.mjs            checks the app's source and dependencies
//   node scripts/store-safe.mjs --bundle d also checks a built bundle folder (expo export output)
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { dirname, join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'

const app = join(dirname(fileURLToPath(import.meta.url)), '..')
const problems = []

/** Code the app must never import: the plugin SDK, the server, its plugins and services. */
const FORBIDDEN_IMPORTS = [/@biblionox\/(sdk|server|aligner)/, /(^|\/)server\/src\//, /(^|\/)plugins\//, /(^|\/)services\//]

/** Server-only API areas the app must not call. Requests are fine: the server decides on them. */
const FORBIDDEN_API = [/\/api\/v2\/(stores|plugins|acquisition|indexers|clients)\b/, /\/api\/v2\/comics\/sources/, /\/kobo\//]

/** Words for features that stay on the server. Checked in the app's own code, not in libraries. */
const FORBIDDEN_WORDS = [/\btorznab\b/i, /\bnewznab\b/i, /\bprowlarr\b/i, /\bslskd\b/i, /\bdebrid\b/i, /\btorrent\b/i, /\bdrm\b/i, /\bdecrypt/i, /\bactivation[ _-]?bytes\b/i, /\bwidevine\b/i, /\bextension[ -]?host\b/i]

/** Running downloaded code: the stores forbid it and it would let plugins in by the back door. */
const FORBIDDEN_CODE = [/\beval\s*\(/, /\bnew\s+Function\s*\(/]

/** Dependencies that would bring server-only features onto the phone. */
const FORBIDDEN_PACKAGES = [/^@biblionox\/(sdk|server)/, /torrent/i, /^webtorrent/, /drm/i, /^node-rsa$/]

function walk(dir, out = []) {
  for (const name of readdirSync(dir)) {
    if (name === 'node_modules' || name.startsWith('.') || name === 'dist' || name === 'android' || name === 'ios') continue
    const p = join(dir, name)
    if (statSync(p).isDirectory()) walk(p, out)
    else if (/\.(ts|tsx|js|mjs|json)$/.test(name) && !name.endsWith('.generated.ts')) out.push(p)
  }
  return out
}

const own = [...walk(join(app, 'app')), ...walk(join(app, 'src')), ...walk(join(app, 'reader-web')), join(app, 'app.config.ts')]
for (const file of own) {
  const text = readFileSync(file, 'utf8')
  const rel = relative(app, file)
  for (const m of text.matchAll(/(?:from|import|require)\s*\(?\s*['"]([^'"]+)['"]/g)) {
    if (FORBIDDEN_IMPORTS.some((r) => r.test(m[1]))) problems.push(`${rel}: imports ${m[1]}`)
  }
  for (const r of [...FORBIDDEN_API, ...FORBIDDEN_WORDS, ...FORBIDDEN_CODE]) if (r.test(text)) problems.push(`${rel}: matches ${r}`)
}

const pkg = JSON.parse(readFileSync(join(app, 'package.json'), 'utf8'))
for (const name of Object.keys(pkg.dependencies ?? {})) if (FORBIDDEN_PACKAGES.some((r) => r.test(name))) problems.push(`package.json: depends on ${name}`)

// The shared API client ships in the app too, so it gets the same API check.
const shared = join(app, '../packages/api-client/src')
for (const name of readdirSync(shared)) {
  const text = readFileSync(join(shared, name), 'utf8')
  for (const r of FORBIDDEN_API) if (r.test(text)) problems.push(`packages/api-client/src/${name}: matches ${r}`)
}

const at = process.argv.indexOf('--bundle')
if (at > 0) {
  const dir = process.argv[at + 1]
  const bundles = walk(dir).concat(readdirSync(dir, { recursive: true }).map((n) => join(dir, String(n))).filter((p) => /\.(hbc|js)$/.test(p)))
  if (!bundles.length) problems.push(`no bundles found in ${dir}`)
  for (const file of new Set(bundles)) {
    const text = readFileSync(file, 'latin1')
    for (const r of FORBIDDEN_API) if (r.test(text)) problems.push(`${relative(dir, file)}: bundle matches ${r}`)
  }
}

if (problems.length) {
  console.error(`Store-safe check failed:\n${problems.map((p) => `  ${p}`).join('\n')}`)
  process.exit(1)
}
console.log(`Store-safe check passed (${own.length} app files${at > 0 ? ', plus the built bundle' : ''}).`)

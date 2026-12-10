#!/usr/bin/env node
// Refuses content that must stay local: personal paths, email addresses, LAN
// addresses and any term on the private denylist. The denylist itself is never
// committed: it is read from .local/denylist.txt or the LEAK_DENYLIST variable.
//
// Usage:
//   node scripts/leak-scan.mjs --staged         staged changes (pre-commit)
//   node scripts/leak-scan.mjs --all            every tracked file (CI)
//   node scripts/leak-scan.mjs --file <path>    one file, e.g. a commit message
//   node scripts/leak-scan.mjs --commits <range> commit messages in a git range (CI)
// A line can opt out of a rule with the marker "leak-scan:allow".
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'

const SKIP_FILES = new Set(['LICENSE', 'package-lock.json'])
const SKIP_EXT = /\.(png|jpe?g|gif|webp|ico|woff2?|ttf|otf)$/i

const RULES = [
  { name: 'Windows path', re: /\b[A-Za-z]:\\(?:[\w .-]+\\?)+/ },
  { name: 'home directory path', re: /(?:\/Users\/|\/home\/)(?!runner\b|node\b|user\b)[\w.-]+/ },
  {
    name: 'email address',
    re: /[\w.+-]+@(?!(?:example\.(?:com|org|net)|users\.noreply\.github\.com|anthropic\.com)\b)[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}\b/
  },
  { name: 'LAN address', re: /\b(?:10\.\d{1,3}|192\.168|172\.(?:1[6-9]|2\d|3[01]))\.\d{1,3}\.\d{1,3}\b/ }
]

function denylist() {
  let raw = process.env.LEAK_DENYLIST ?? ''
  if (existsSync('.local/denylist.txt')) raw += '\n' + readFileSync('.local/denylist.txt', 'utf8')
  return raw
    .split(/[\n,]/)
    .map((s) => s.trim())
    .filter((s) => s && !s.startsWith('#'))
}

function escape(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

const git = (...args) => execFileSync('git', args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })

function sources(mode, arg) {
  if (mode === '--file') return [{ name: arg, text: readFileSync(arg, 'utf8') }]
  if (mode === '--commits') {
    const out = git('log', '--format=%H%x00%B%x01', arg)
    return out
      .split('\x01')
      .filter((c) => c.trim())
      .map((c) => {
        const [sha, body] = c.trim().split('\x00')
        return { name: `commit ${sha.slice(0, 10)}`, text: body }
      })
  }
  const files =
    mode === '--staged'
      ? git('diff', '--cached', '--name-only', '--diff-filter=ACMR', '-z').split('\0')
      : git('ls-files', '-z').split('\0')
  return files
    .filter((f) => f && !SKIP_FILES.has(f.split('/').pop()) && !SKIP_EXT.test(f))
    .map((f) => ({
      name: f,
      text: mode === '--staged' ? git('show', `:${f}`) : existsSync(f) ? readFileSync(f, 'utf8') : ''
    }))
}

const [mode = '--all', arg] = process.argv.slice(2)
const rules = [...RULES]
for (const term of denylist()) rules.push({ name: 'denylisted term', re: new RegExp(`\\b${escape(term)}\\b`, 'i') })

let problems = 0
for (const { name, text } of sources(mode, arg)) {
  if (text.includes('\0')) continue
  // Paths of files are checked too, so a file name can't leak a term either.
  const lines = [name, ...text.split('\n')]
  lines.forEach((line, i) => {
    if (line.includes('leak-scan:allow')) return
    for (const rule of rules) {
      if (rule.re.test(line)) {
        problems++
        // Never echo the match: CI logs must not repeat what was caught.
        console.error(`${name}:${i === 0 ? 'name' : i}: ${rule.name}`)
      }
    }
  })
}

if (problems) {
  console.error(`\nleak-scan: ${problems} problem(s). Move local-only material to .local/ or remove it.`)
  process.exit(1)
}
console.log('leak-scan: clean')

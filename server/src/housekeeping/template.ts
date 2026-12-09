/** Values a path template can use. Missing ones render empty. */
export interface TemplateValues {
  author?: string
  authors?: string
  title?: string
  subtitle?: string
  series?: string
  position?: string
  year?: string
  narrator?: string
  isbn?: string
  format?: string
}

export const DEFAULT_TEMPLATE = '{author}/[{series}/][{position} - ]{title}'
export const TEMPLATE_TOKENS: (keyof TemplateValues)[] = ['author', 'authors', 'title', 'subtitle', 'series', 'position', 'year', 'narrator', 'isbn', 'format']

const RESERVED = /^(con|prn|aux|nul|com\d|lpt\d)$/i

/** Makes one path segment safe on Windows, macOS and Linux. */
export function safeSegment(s: string): string {
  let out = s
    .normalize('NFC')
    // eslint-disable-next-line no-control-regex -- control characters are not allowed in file names
    .replace(/[<>:"/\\|?*\u0000-\u001f]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/[. ]+$/, '')
  if (out.length > 150) out = out.slice(0, 150).trim()
  if (RESERVED.test(out)) out += '_'
  return out
}

export function templateProblems(template: string): string[] {
  const problems: string[] = []
  for (const m of template.matchAll(/\{(\w+)\}/g)) {
    if (!TEMPLATE_TOKENS.includes(m[1] as keyof TemplateValues)) problems.push(`Unknown field {${m[1]}}`)
  }
  if (!/\{title\}/.test(template)) problems.push('The template needs {title}, or books would land in the same folder')
  if (/\.\./.test(template) || template.startsWith('/')) problems.push('The template must stay inside the library folder')
  let depth = 0
  for (const ch of template) {
    if (ch === '[') depth++
    if (ch === ']') depth--
    if (depth < 0 || depth > 1) problems.push('Optional parts in [ ] cannot be nested or unbalanced')
  }
  if (depth !== 0) problems.push('Optional parts in [ ] cannot be nested or unbalanced')
  return [...new Set(problems)]
}

/**
 * Renders a template into path segments. "{field}" inserts a value; "[...]" is dropped when any
 * field inside it is empty; a segment that ends up empty is dropped.
 */
export function renderTemplate(template: string, values: TemplateValues): string[] {
  const fill = (part: string) => part.replace(/\{(\w+)\}/g, (_m, k: string) => (values[k as keyof TemplateValues] ?? '').replace(/[/\\]/g, '-'))
  const expanded = template.replace(/\[([^\]]*)\]/g, (_m, inner: string) => {
    const fields = [...inner.matchAll(/\{(\w+)\}/g)].map((m) => m[1] as keyof TemplateValues)
    return fields.every((f) => values[f]?.trim()) ? inner : ''
  })
  return fill(expanded)
    .split('/')
    .map(safeSegment)
    .filter(Boolean)
}

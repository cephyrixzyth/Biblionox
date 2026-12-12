import { XMLParser } from 'fast-xml-parser'
import { APP_NAME } from '../meta.js'

export interface OpmlFeed {
  title?: string
  feedUrl: string
}

const parser = new XMLParser({ ignoreAttributes: false, attributeNamePrefix: '@_', parseAttributeValue: false, isArray: (name) => name === 'outline' })

type Node = Record<string, unknown>

/** The feeds in an OPML subscription list, in order, each once. Folders are flattened. */
export function parseOpml(xml: string): OpmlFeed[] {
  let doc: Node
  try {
    doc = parser.parse(xml) as Node
  } catch {
    throw new Error('The file is not valid OPML')
  }
  const body = (doc.opml as Node | undefined)?.body as Node | undefined
  if (!body) throw new Error('The file is not an OPML subscription list')
  const out: OpmlFeed[] = []
  const seen = new Set<string>()
  const walk = (outlines: unknown) => {
    for (const o of (Array.isArray(outlines) ? outlines : []) as Node[]) {
      // Apps disagree on the attribute's case.
      const url = (o['@_xmlUrl'] ?? o['@_xmlurl'] ?? o['@_url']) as string | undefined
      if (typeof url === 'string' && /^https?:\/\//i.test(url.trim()) && !seen.has(url.trim())) {
        seen.add(url.trim())
        const title = (o['@_title'] ?? o['@_text']) as string | undefined
        out.push({ feedUrl: url.trim(), ...(typeof title === 'string' && title.trim() ? { title: title.trim() } : {}) })
      }
      walk(o.outline)
    }
  }
  walk(body.outline)
  return out
}

const escape = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')

/** An OPML 2.0 subscription list that other podcast apps can import. */
export function buildOpml(feeds: { title: string; feedUrl: string; siteUrl?: string | null }[], now = new Date()): string {
  const lines = feeds.map(
    (f) => `    <outline type="rss" text="${escape(f.title)}" title="${escape(f.title)}" xmlUrl="${escape(f.feedUrl)}"${f.siteUrl ? ` htmlUrl="${escape(f.siteUrl)}"` : ''}/>`
  )
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<opml version="2.0">',
    '  <head>',
    `    <title>${escape(APP_NAME)} podcast subscriptions</title>`,
    `    <dateCreated>${now.toUTCString()}</dateCreated>`,
    '  </head>',
    '  <body>',
    ...lines,
    '  </body>',
    '</opml>',
    ''
  ].join('\n')
}

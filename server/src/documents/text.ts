import { esc } from './markup.js'

export interface Source {
  html: string
  title?: string
  author?: string
  /** Pictures by their address in the book, such as "images/1.png". */
  images?: Map<string, Uint8Array>
}

/** A text file's contents: by its first bytes where they say, then UTF-8, then old Windows text. */
export function decodeBytes(data: Uint8Array): string {
  if (data[0] === 0xff && data[1] === 0xfe) return new TextDecoder('utf-16le').decode(data)
  if (data[0] === 0xfe && data[1] === 0xff) return new TextDecoder('utf-16be').decode(data)
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(data)
  } catch {
    return new TextDecoder('windows-1252').decode(data)
  }
}

const CHAPTER = /^(?:(?:chapter|part|book|volume|act|scene|cap[ií]tulo|parte|libro|chapitre|partie|livre|kapitel|teil|buch|capitolo)\s+(?:[\divxlc]+|[a-z]+)\b.{0,60}|(?:prologue|epilogue|preface|foreword|introduction|afterword|appendix|pr[oó]logo|ep[ií]logo|introducci[oó]n|prefacio)[.:]?|[ivxlc]{1,7}\.?|\d{1,3}\.)$/i

/** Plain text: paragraphs, and headings where a line reads like the start of a chapter. */
export function fromText(source: string): Source {
  const lines = source.replace(/\r\n?/g, '\n').split('\n').map((l) => l.trimEnd())
  const lengths = lines.filter((l) => l.trim()).map((l) => l.length).sort((a, b) => a - b)
  const usual = lengths[Math.floor(lengths.length * 0.95)] ?? 0
  // Lines broken to fit a screen, with an empty line between paragraphs. Otherwise each line is one.
  const wrapped = lines.some((l, i) => !l.trim() && i > 0 && i < lines.length - 1) && usual <= 100
  const paragraphs: string[][] = []
  let current: string[] = []
  const end = () => {
    if (current.length) paragraphs.push(current)
    current = []
  }
  for (const line of lines) {
    if (line.trim()) current.push(line.trim())
    if (!line.trim() || !wrapped) end()
  }
  end()
  const html = paragraphs.map((p) => {
    if (p.length === 1 && p[0].length <= 80 && CHAPTER.test(p[0])) return `<h1>${esc(p[0])}</h1>`
    // Verse: short lines that each start with a capital keep their breaks.
    const verse = p.length > 2 && p.every((l) => l.length < 60 && /^["'“‘¿¡—-]?\p{Lu}/u.test(l))
    return `<p>${p.map(esc).join(verse ? '<br/>' : ' ')}</p>`
  })
  return { html: html.join('\n') }
}

/** Emphasis, code and links inside a line of Markdown. */
function inline(text: string): string {
  // Code is set aside first, so nothing inside it is taken for emphasis.
  const kept: string[] = []
  const keep = (html: string) => `\ue000${kept.push(html) - 1}\ue000`
  return esc(
    text
      .replace(/\ue000/g, '')
      .replace(/\\([\\`*_{}[\]()#+.!>~-])/g, (_, c: string) => keep(esc(c)))
      .replace(/(`+)(.+?)\1/g, (_, _t, code: string) => keep(`<code>${esc(code.trim())}</code>`))
      .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
      .replace(/<(https?:\/\/[^\s>]+)>/g, (_, url: string) => keep(`<a href="${esc(url)}">${esc(url)}</a>`))
  )
    .replace(/\[([^\]]+)\]\(([^)\s]+)(?:\s+&quot;[^)]*&quot;)?\)/g, '<a href="$2">$1</a>')
    .replace(/(\*\*|__)(?=\S)(.+?)(?<=\S)\1/g, '<strong>$2</strong>')
    .replace(/\*(?=\S)([^*]+?)(?<=\S)\*/g, '<em>$1</em>')
    .replace(/(?<![\p{L}\p{N}_])_(?=\S)([^_]+?)(?<=\S)_(?![\p{L}\p{N}_])/gu, '<em>$1</em>')
    .replace(/~~(?=\S)(.+?)(?<=\S)~~/g, '<s>$1</s>')
    .replace(/\ue000(\d+)\ue000/g, (_, i: string) => kept[Number(i)] ?? '')
}

function markdownBlocks(lines: string[], depth = 0): string {
  const out: string[] = []
  let para: string[] = []
  const end = () => {
    if (para.length) out.push(`<p>${para.map((l) => inline(l.trim()) + (/( {2}|\\)$/.test(l) ? '<br/>' : '')).join(' ')}</p>`)
    para = []
  }
  const ITEM = /^( {0,3})([-*+]|\d{1,9}[.)])\s+(.*)$/
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]
    const fence = /^ {0,3}(```+|~~~+)/.exec(line)
    if (fence) {
      end()
      const code: string[] = []
      while (++i < lines.length && !lines[i].trim().startsWith(fence[1])) code.push(lines[i])
      out.push(`<pre>${esc(code.join('\n'))}</pre>`)
      continue
    }
    const h = /^ {0,3}(#{1,6})\s+(.*?)(?:\s+#+)?\s*$/.exec(line)
    if (h) {
      end()
      out.push(`<h${h[1].length}>${inline(h[2])}</h${h[1].length}>`)
      continue
    }
    if (para.length === 1 && /^ {0,3}(=+|-+)\s*$/.test(line)) {
      const level = line.trim()[0] === '=' ? 1 : 2
      out.push(`<h${level}>${inline(para[0].trim())}</h${level}>`)
      para = []
      continue
    }
    if (/^ {0,3}([-*_])(\s*\1){2,}\s*$/.test(line)) {
      end()
      out.push('<hr/>')
      continue
    }
    if (/^ {0,3}>/.test(line) && depth < 8) {
      end()
      const quoted: string[] = []
      while (i < lines.length && /^ {0,3}>/.test(lines[i])) quoted.push(lines[i++].replace(/^ {0,3}> ?/, ''))
      i--
      out.push(`<blockquote>\n${markdownBlocks(quoted, depth + 1)}\n</blockquote>`)
      continue
    }
    const item = ITEM.exec(line)
    if (item && depth < 8 && (!para.length || !/^\d/.test(item[2]))) {
      end()
      const ordered = /^\d/.test(item[2])
      const items: string[][] = []
      let m: RegExpExecArray | null
      while (i < lines.length) {
        m = ITEM.exec(lines[i])
        if (m && /^\d/.test(m[2]) === ordered) items.push([m[3]])
        else if (items.length && /^( {2,}|\t)\S/.test(lines[i])) items.at(-1)!.push(lines[i].replace(/^( {2,4}|\t)/, ''))
        else if (!lines[i].trim() && (ITEM.test(lines[i + 1] ?? '') || /^( {2,}|\t)\S/.test(lines[i + 1] ?? ''))) items.at(-1)!.push('')
        else break
        i++
      }
      i--
      const list = items.map((l) => {
        while (l.at(-1) === '') l.pop()
        const body = markdownBlocks(l, depth + 1)
        return `<li>${/^<p>(?:(?!<p>).)*<\/p>$/s.test(body) ? body.slice(3, -4) : body}</li>`
      })
      out.push(`<${ordered ? 'ol' : 'ul'}>\n${list.join('\n')}\n</${ordered ? 'ol' : 'ul'}>`)
      continue
    }
    if (!line.trim()) end()
    else para.push(line)
  }
  end()
  return out.join('\n')
}

/** Markdown, with the title and author from the few lines at its top when it has them. */
export function fromMarkdown(source: string): Source {
  let text = source.replace(/^\ufeff/, '').replace(/\r\n?/g, '\n')
  const front = /^---\n([\s\S]*?)\n(?:---|\.\.\.)(?:\n|$)/.exec(text)
  const said = (key: string) => new RegExp(`^${key}:\\s*(.+)$`, 'im').exec(front?.[1] ?? '')?.[1].trim().replace(/^(["'])(.*)\1$/, '$2')
  if (front) text = text.slice(front[0].length)
  return { html: markdownBlocks(text.split('\n')), title: said('title'), author: said('author') }
}

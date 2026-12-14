import { createHash, randomUUID } from 'node:crypto'
import { mkdir, readFile, realpath, stat, unlink, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { XMLParser, XMLValidator } from 'fast-xml-parser'
import { strToU8, zipSync } from 'fflate'
import { addWork } from '../library/catalog.js'
import { pathHash } from '../library/paths.js'
import { File, ImportMap, Library, Work } from '../model/index.js'

interface Reference {
  title: string
  authors: string[]
  url: string
  doi: string
  date: string
  text: string
  attachment: string
}

const SOURCE = 'reference-import-v1'
const string = (value: unknown) => typeof value === 'string' ? value.trim() : ''
const asArray = <T>(value: T | T[] | undefined): T[] => value === undefined ? [] : Array.isArray(value) ? value : [value]
const hash = (value: string) => createHash('sha256').update(value).digest('hex')
const xml = (value: string) => Array.from(value)
  .filter((ch) => {
    const code = ch.codePointAt(0)!
    return code === 9 || code === 10 || code === 13 || (code >= 32 && code < 0xd800) || (code >= 0xe000 && code <= 0xfffd) || code >= 0x10000
  }).join('').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
const plain = (value: string) => value
  .replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1>/gi, '')
  .replace(/<\/?(?:p|br|div|li|h[1-6])\b[^>]*>/gi, '\n')
  .replace(/<[^>]*>/g, '')
  .replace(/&(?:amp|lt|gt|quot|apos|nbsp);/g, (entity) => ({ '&amp;': '&', '&lt;': '<', '&gt;': '>', '&quot;': '"', '&apos;': "'", '&nbsp;': ' ' })[entity]!)
  .trim()

function normalized(input: Record<string, unknown>): Reference {
  let url = ''
  try {
    const parsed = new URL(string(input.url))
    if (['http:', 'https:'].includes(parsed.protocol) && !parsed.username && !parsed.password) url = parsed.href
  } catch { /* A citation may have no URL. */ }
  const date = string(input.date)
  const parsed = Date.parse(date)
  return {
    title: plain(string(input.title)).slice(0, 500),
    authors: asArray(input.authors).map(string).filter(Boolean).slice(0, 32).map((name) => name.slice(0, 255)),
    url,
    doi: string(input.doi).replace(/^https?:\/\/(?:dx\.)?doi\.org\//i, '').slice(0, 255),
    date: Number.isFinite(parsed) ? new Date(parsed).toISOString().slice(0, 10) : '',
    text: plain(string(input.text)).slice(0, 250_000),
    attachment: string(input.attachment)
  }
}

function parseReferences(format: unknown, content: unknown): Reference[] {
  if (typeof content !== 'string' || !content.trim() || Buffer.byteLength(content) > 500_000) throw new Error('Choose a reference file up to 500 KB')
  const input = content.replace(/^\uFEFF/, '')
  let records: Reference[]
  if (format === 'wallabag' || format === 'json') {
    const parsed: unknown = JSON.parse(input)
    if (!Array.isArray(parsed) || parsed.some((row) => !row || typeof row !== 'object' || Array.isArray(row))) throw new Error('Expected a JSON array of publications')
    records = parsed.map((row) => normalized({ ...row, authors: row.authors ?? row.published_by, date: row.date ?? row.published_at ?? row.created_at,
      text: row.text ?? row.content }))
  } else if (format === 'rss') {
    if (/<!DOCTYPE|<!ENTITY/i.test(input) || XMLValidator.validate(input) !== true) throw new Error('Expected an RSS XML file')
    const parsed = new XMLParser({ parseTagValue: false }).parse(input)
    if (!parsed?.rss?.channel) throw new Error('Expected an RSS channel')
    const items = asArray<Record<string, unknown> | null>(parsed.rss.channel.item)
    records = items.map((item) => normalized({ title: item?.title, url: item?.link, authors: item?.['dc:creator'] ?? item?.author, date: item?.pubDate, text: item?.['content:encoded'] ?? item?.description }))
  } else if (format === 'ris') {
    records = input.split(/^ER {2}-.*$/m).filter((part) => /^TY {2}-/m.test(part)).map((part) => {
      const fields = new Map<string, string[]>()
      for (const match of part.matchAll(/^([A-Z0-9]{2}) {2}- *(.*)$/gm)) fields.set(match[1], [...(fields.get(match[1]) ?? []), match[2]])
      const get = (...keys: string[]) => keys.map((key) => fields.get(key)?.[0]).find(Boolean)
      return normalized({ title: get('TI', 'T1'), authors: fields.get('AU') ?? fields.get('A1'), url: get('UR'), doi: get('DO'), date: get('DA', 'PY', 'Y1'), text: get('AB', 'N2'), attachment: get('L1') })
    })
  } else throw new Error('Choose Wallabag JSON, publication JSON, RSS or RIS')
  if (!records.length || records.length > 100) throw new Error('Choose a file containing 1 to 100 publications')
  return records
}

const within = (root: string, file: string) => {
  const relative = path.relative(root, file)
  return !!relative && relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative)
}

export async function referencePreview(libraryId: unknown, format: unknown, input: unknown) {
  const library = typeof libraryId === 'string' ? await Library.findByPk(libraryId) : null
  const folder = (library?.get('folders') as string[] | undefined)?.[0]
  if (library?.get('type') !== 'books' || !folder) throw new Error('Choose a books library with a folder')
  const directory = await realpath(folder)
  const seen = new Set<string>()
  const rows = []
  for (const [index, record] of parseReferences(format, input).entries()) {
    const sourceId = hash(JSON.stringify([libraryId, record.doi.toLowerCase() || record.url || [record.title, record.authors, record.date]]))
    const fingerprint = hash(JSON.stringify(record))
    const identity = { source: SOURCE, sourceType: 'publication', sourceId }
    let problem = ''
    let attachmentPath = ''
    let workId: string | null = null
    let status = 'ready'
    if (!record.title) problem = 'A title is required'
    else if (seen.has(sourceId)) problem = 'Duplicate publication in this file'
    else {
      const mapping = await ImportMap.findOne({ where: identity })
      if (mapping) {
        workId = mapping.get('targetId') as string
        const work = await Work.findByPk(workId)
        const stored = work?.get('externalIds') as Record<string, string> | undefined
        status = stored?.['reference-fingerprint'] === fingerprint ? 'existing' : 'conflict'
        if (status === 'conflict') problem = 'This publication was imported with different content'
      } else if (record.attachment) {
        if (!path.isAbsolute(record.attachment) && !/^[a-z][a-z\d+.-]*:/i.test(record.attachment) && /\.(epub|pdf)$/i.test(record.attachment)) {
          const absolute = await realpath(path.resolve(directory, record.attachment)).catch(() => '')
          if (absolute && within(directory, absolute) && (await stat(absolute)).isFile()) attachmentPath = absolute
        }
        if (!attachmentPath) problem = 'The attachment must be an existing relative PDF or EPUB inside the library'
        else if (await File.count({ where: { pathHash: pathHash(attachmentPath) } })) problem = 'This attachment is already cataloged'
      }
    }
    seen.add(sourceId)
    rows.push({ ...record, index, identity, fingerprint, attachmentPath, workId, problem, status: problem && status === 'ready' ? 'error' : status })
  }
  return { directory, libraryId: library.get('id') as string, rows }
}

export function publicReference(row: Awaited<ReturnType<typeof referencePreview>>['rows'][number]) {
  const { index, title, authors, url, doi, date, attachment, status, problem, workId } = row
  return { index, title, authors, url, doi, date, attachment, status, problem, workId }
}

function articleEpub(record: Reference, id: string) {
  const title = xml(record.title)
  const authors = record.authors.map((name) => `<dc:creator>${xml(name)}</dc:creator>`).join('')
  const source = record.url ? `<p><a href="${xml(record.url)}">${xml(record.url)}</a></p>` : ''
  const body = record.text.split(/\n+/).filter(Boolean).map((paragraph) => `<p>${xml(paragraph)}</p>`).join('')
  return zipSync({
    mimetype: [strToU8('application/epub+zip'), { level: 0 }],
    'META-INF/container.xml': strToU8('<?xml version="1.0"?><container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="book.opf" media-type="application/oebps-package+xml"/></rootfiles></container>'),
    'book.opf': strToU8(`<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="id"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>${title}</dc:title><dc:identifier id="id">urn:uuid:${id}</dc:identifier><dc:language>und</dc:language>${authors}<meta property="dcterms:modified">${new Date().toISOString().slice(0, 19)}Z</meta></metadata><manifest><item id="content" href="article.xhtml" media-type="application/xhtml+xml"/><item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/></manifest><spine><itemref idref="content"/></spine></package>`),
    'nav.xhtml': strToU8(`<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops"><head><title>Contents</title></head><body><nav epub:type="toc"><ol><li><a href="article.xhtml">${title}</a></li></ol></nav></body></html>`),
    'article.xhtml': strToU8(`<html xmlns="http://www.w3.org/1999/xhtml"><head><title>${title}</title></head><body><h1>${title}</h1>${source}${body}</body></html>`)
  })
}

export async function importReferences(libraryId: unknown, format: unknown, input: unknown, selection: unknown) {
  const preview = await referencePreview(libraryId, format, input)
  if (!Array.isArray(selection) || selection.some((index) => !Number.isInteger(index) || !preview.rows.some((row) => row.index === index && ['ready', 'existing'].includes(row.status)))) {
    throw new Error('Choose valid publications from the preview')
  }
  const results = []
  for (const row of preview.rows.filter((item) => selection.includes(item.index))) {
    if (row.status === 'existing') {
      results.push(publicReference(row))
      continue
    }
    let generated: string | undefined
    try {
      let file = row.attachmentPath
      if (!file) {
        const folder = path.join(preview.directory, '.biblionox-references')
        await mkdir(folder, { recursive: true })
        const realFolder = await realpath(folder)
        if (!within(preview.directory, realFolder)) throw new Error('The article storage folder is outside the library')
        const id = randomUUID()
        file = path.join(realFolder, `${id}.epub`)
        await writeFile(file, articleEpub(row, id), { flag: 'wx' })
        generated = file
      }
      const info = await stat(file)
      const workId = await Work.sequelize!.transaction(async (transaction) => {
        const work = await addWork(Work.sequelize!, {
          title: row.title,
          ...(row.text ? { description: row.text.slice(0, 4000) } : {}),
          externalIds: { 'reference-fingerprint': row.fingerprint, ...(row.doi ? { doi: row.doi } : {}), ...(row.url ? { 'reference-url': row.url } : {}) },
          contributors: row.authors.map((name) => ({ name, role: 'author' })),
          editions: [{ format: 'ebook', releaseDate: row.date || undefined, holdings: [{ kind: 'local', libraryId: preview.libraryId, files: [{ path: file, size: info.size, mtime: info.mtime }] }] }]
        }, transaction)
        const id = work.get('id') as string
        await ImportMap.create({ ...row.identity, targetType: 'work', targetId: id }, { transaction })
        return id
      })
      results.push(publicReference({ ...row, status: 'added', workId }))
    } catch (err) {
      if (generated) await unlink(generated)
      results.push(publicReference({ ...row, status: 'error', problem: (err as Error).message }))
    }
  }
  return results
}

export async function ingestLocalReferenceFeed(libraryId: string, relativeFile: string) {
  const library = await Library.findByPk(libraryId)
  const folder = (library?.get('folders') as string[] | undefined)?.[0]
  if (library?.get('type') !== 'books' || !folder || !/\.(rss|xml)$/i.test(relativeFile) || path.isAbsolute(relativeFile)) throw new Error('Choose a local RSS file in a books library')
  const root = await realpath(folder)
  const file = await realpath(path.resolve(root, relativeFile))
  const info = await stat(file)
  if (!within(root, file) || !info.isFile() || info.size > 500_000) throw new Error('The RSS file must be inside the library and at most 500 KB')
  const content = await readFile(file, 'utf8')
  const { rows } = await referencePreview(libraryId, 'rss', content)
  const results = await importReferences(libraryId, 'rss', content, rows.filter((row) => row.status === 'ready').map((row) => row.index))
  return {
    added: results.filter((row) => row.status === 'added').length,
    skipped: rows.filter((row) => row.status === 'existing').length,
    conflicts: rows.filter((row) => row.status === 'conflict').length,
    failed: rows.filter((row) => row.status === 'error').length + results.filter((row) => row.status === 'error').length
  }
}

import { spawn, spawnSync } from 'node:child_process'
import { Op } from 'sequelize'
import { recordProgress } from '../library/progress.js'
import { Contributor, Edition, Holding, Work, WorkContributor, WorkUserState } from '../model/index.js'

let tesseract: string | null | undefined
/** The tesseract command, when it is installed (the OCR image has it). TESSERACT_PATH overrides. */
export function tesseractPath(): string | null {
  if (tesseract !== undefined) return tesseract
  const candidate = process.env.TESSERACT_PATH || 'tesseract'
  try {
    tesseract = spawnSync(candidate, ['--version'], { stdio: 'ignore', timeout: 10_000 }).status === 0 ? candidate : null
  } catch {
    tesseract = null
  }
  return tesseract
}

/**
 * The page number printed on a photo of an open book, from the text OCR found on it. Page
 * numbers sit alone at the top or bottom of a page (or at the start or end of a running head),
 * so only numbers there count. Of two facing pages the later one wins. Numbers above the
 * book's page count are ignored.
 */
export function pageFromText(text: string, pages?: number | null): { page: number | null; candidates: number[] } {
  const lines = text
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => /\w/.test(l))
  const edges = [...lines.slice(0, 3), ...lines.slice(-3)]
  const found = new Set<number>()
  for (const line of edges) {
    const alone = line.match(/^\D{0,3}(\d{1,4})\D{0,3}$/)
    const start = line.match(/^(\d{1,4})\s+\S/)
    const end = line.match(/\S\s+(\d{1,4})$/)
    for (const m of [alone, start, end]) if (m) found.add(Number(m[1]))
  }
  const candidates = [...found].filter((n) => n > 0 && (!pages || n <= pages)).sort((a, b) => a - b)
  return { page: candidates.length ? candidates[candidates.length - 1] : null, candidates }
}

/** The words found on a photo, which is never stored. */
export async function photoText(photo: Buffer, language?: string): Promise<string> {
  const cmd = tesseractPath()
  if (!cmd) throw new Error('Reading photos of pages needs tesseract on the server (the OCR image includes it)')
  return new Promise<string>((resolve, reject) => {
    const child = spawn(cmd, ['stdin', 'stdout', '--psm', '3', ...(language ? ['-l', language] : [])], { stdio: ['pipe', 'pipe', 'pipe'] })
    let out = ''
    child.stdout.on('data', (d) => (out += d))
    child.stderr.on('data', () => undefined)
    const timer = setTimeout(() => child.kill('SIGKILL'), 60_000)
    child.on('error', reject)
    child.on('close', (code) => {
      clearTimeout(timer)
      if (code === 0) resolve(out)
      else reject(new Error("The photo couldn't be read"))
    })
    child.stdin.on('error', () => undefined)
    child.stdin.end(photo)
  })
}

/** Guesses the page number on a photo. */
export async function pageFromPhoto(photo: Buffer, pages?: number | null): Promise<{ page: number | null; candidates: number[] }> {
  return pageFromText(await photoText(photo), pages)
}

/** A physical copy's book and page count, or null when it isn't a physical copy. */
async function physicalCopy(holdingId: string) {
  const h = await Holding.findByPk(holdingId, { include: [{ model: Edition, as: 'edition' }] })
  if (!h || h.get('kind') !== 'physical') return null
  return { holding: h, edition: h.get('edition') as Edition }
}

export async function copyPages(holdingId: string): Promise<number | null> {
  const copy = await physicalCopy(holdingId)
  return copy ? ((copy.edition.get('pageCount') as number | null) ?? null) : null
}

/**
 * Logs the page someone has reached in a print copy. The page count is saved on the edition the
 * first time it is given, so the next time only the page is needed.
 */
export async function logPage(userId: string, holdingId: string, page: number, pages?: number | null) {
  const copy = await physicalCopy(holdingId)
  if (!copy) throw Object.assign(new Error('Not a physical copy'), { name: 'NotFound' })
  if (!Number.isInteger(page) || page < 0) throw new Error('Give the page as a whole number')
  let total = (copy.edition.get('pageCount') as number | null) ?? null
  if (pages !== undefined && pages !== null) {
    if (!Number.isInteger(pages) || pages < 1 || pages > 20_000) throw new Error('Give the number of pages as a whole number')
    if (pages !== total) {
      copy.edition.set('pageCount', pages)
      await copy.edition.save()
      total = pages
    }
  }
  if (!total) throw new Error('How many pages does the book have?')
  if (page > total) throw new Error(`The book has ${total} pages`)
  const finished = page >= total
  await recordProgress({ userId, holdingId, fraction: page / total, locator: `page:${page}`, finished, device: 'print' })
  return { page, pages: total, fraction: page / total, finished }
}

/** Marks or unmarks a book as wanted in print. */
export async function setWantPrint(userId: string, workId: string, want: boolean) {
  const [state] = await WorkUserState.findOrCreate({ where: { userId, workId }, defaults: { userId, workId } })
  state.set({ wantPrint: want, wantPrintAt: want ? new Date() : null })
  await state.save()
  return { workId, wantPrint: want }
}

/** Once a print copy is added, the book comes off everyone's print wishlist. */
export async function boughtInPrint(workId: string) {
  await WorkUserState.update({ wantPrint: false, wantPrintAt: null }, { where: { workId, wantPrint: true } })
}

/** A person's print wishlist, newest first, with authors and whether a print copy turned up since. */
export async function printWishlist(userId: string) {
  const states = await WorkUserState.findAll({ where: { userId, wantPrint: true }, order: [['wantPrintAt', 'DESC']], limit: 1000 })
  const ids = states.map((s) => s.get('workId') as string)
  if (!ids.length) return []
  const works = await Work.findAll({
    where: { id: { [Op.in]: ids } },
    include: [
      { model: WorkContributor, as: 'credits', include: [{ model: Contributor, as: 'contributor' }] },
      { model: Edition, as: 'editions', attributes: ['id', 'format', 'isbn'] }
    ]
  })
  const byId = new Map(works.map((w) => [w.get('id') as string, w]))
  return states.flatMap((s) => {
    const w = byId.get(s.get('workId') as string)
    if (!w) return []
    const editions = (w.get('editions') as Edition[]) ?? []
    return [
      {
        workId: w.get('id') as string,
        title: w.get('title') as string,
        authors: ((w.get('credits') as WorkContributor[]) ?? [])
          .filter((c) => ['author', 'writer'].includes(c.get('role') as string))
          .map((c) => (c.get('contributor') as Contributor).get('name') as string),
        isbn: editions.map((e) => e.get('isbn') as string | null).find(Boolean) ?? null,
        formats: [...new Set(editions.map((e) => e.get('format') as string))],
        since: s.get('wantPrintAt') as Date | null
      }
    ]
  })
}

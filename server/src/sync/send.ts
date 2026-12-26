import { execFile } from 'node:child_process'
import { mkdir, rename, rm, stat, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { promisify } from 'node:util'
import nodemailer, { type Transporter } from 'nodemailer'
import { offload } from '../jobs/offload.js'
import type { JobQueue } from '../jobs/queue.js'
import { Device, Edition, File, Holding, Work } from '../model/index.js'
import { extOf } from './catalog.js'
import { sha256 } from './devices.js'
import type { repairEpubFile } from './epub-repair.js'
import { cacheDir, kepubFor } from './kepub.js'

/**
 * Send to device: converts a book to the format the device wants and emails it. Email
 * goes out only through the SMTP server the admin configures (SMTP_URL and SMTP_FROM);
 * without one, sending is off.
 */

export const SEND_FORMATS = ['original', 'epub', 'kepub', 'pdf'] as const
export type SendFormat = (typeof SEND_FORMATS)[number]

/** Most e-reader mail gateways refuse attachments above about 50 MB. */
export const MAX_ATTACHMENT = 50 * 1024 * 1024

const run = promisify(execFile)

/**
 * Converts between formats. KEPUB from EPUB is built in; anything else needs an external
 * converter command (EBOOK_CONVERT_PATH, for example calibre's ebook-convert), called as
 * `<command> <input> <output>`.
 */
export async function convert(source: string, format: SendFormat): Promise<string> {
  const ext = extOf(source)
  if (format === 'original' || ext === format) return source
  if (format === 'kepub') return kepubFor(ext === 'epub' ? source : await convert(source, 'epub'))
  const command = process.env.EBOOK_CONVERT_PATH
  if (!command) throw new Error(`Converting ${ext.toUpperCase()} to ${format.toUpperCase()} needs a converter; set EBOOK_CONVERT_PATH`)
  const info = await stat(source)
  const dir = path.join(cacheDir(), 'convert')
  await mkdir(dir, { recursive: true })
  const target = path.join(dir, `${sha256(`${source}\0${info.size}\0${info.mtimeMs}`)}.${format}`)
  try {
    await stat(target)
    return target
  } catch {
    // Not converted yet.
  }
  // Made under another name and moved into place, so a conversion that stopped half way is
  // never taken for a finished one. The converter reads the format from the ending, so it stays.
  const making = path.join(dir, `${path.basename(target, `.${format}`)}.${process.pid}-${Date.now()}.making.${format}`)
  try {
    await run(command, [source, making], { timeout: 10 * 60_000, maxBuffer: 16 * 1024 * 1024 })
    await rename(making, target)
  } catch (err) {
    await rm(making, { force: true }).catch(() => undefined)
    throw err
  }
  return target
}

/** The language the library has for a file's book, for one that doesn't say itself. */
async function languageOf(file: File): Promise<string | undefined> {
  const holding = await Holding.findByPk(file.get('holdingId') as string, { include: [{ model: Edition, as: 'edition', include: [{ model: Work, as: 'work' }] }] })
  const edition = holding?.get('edition') as Edition | undefined
  return ((edition?.get('language') ?? (edition?.get('work') as Work | undefined)?.get('language')) as string | null) ?? undefined
}

/**
 * An EPUB with the faults mended that a Kindle's mail service refuses (see epub-repair.ts), as a
 * copy in the cache; the book itself when there is nothing to mend. A book this can't make sense
 * of is sent as it is, and the service has the last word.
 */
export async function mended(source: string, language?: string): Promise<string> {
  const info = await stat(source)
  if (info.size > MAX_ATTACHMENT) return source
  const dir = path.join(cacheDir(), 'convert')
  const target = path.join(dir, `${sha256(`${source}\0${info.size}\0${info.mtimeMs}\0mended\0${language ?? ''}`)}.epub`)
  try {
    await stat(target)
    return target
  } catch {
    // Not mended yet.
  }
  let result: ReturnType<typeof repairEpubFile>
  try {
    result = await offload<typeof result>('sync/epub-repair', 'repairEpubFile', [source, language])
  } catch (err) {
    console.warn(`Could not check ${path.basename(source)} before sending: ${(err as Error).message}`)
    return source
  }
  if (!result) return source
  await mkdir(dir, { recursive: true })
  const making = `${target}.${process.pid}-${Date.now()}.making`
  await writeFile(making, result.out)
  await rename(making, target)
  return target
}

let transport: Transporter | null | undefined

/** Replaces the mail transport, for tests. */
export function setMailTransport(t: Transporter | null) {
  transport = t
}

function mailer(): Transporter | null {
  if (transport !== undefined) return transport
  transport = process.env.SMTP_URL ? nodemailer.createTransport(process.env.SMTP_URL) : null
  return transport
}

/** Sends a plain email, for notifications. */
export async function sendMail(message: { to: string; subject: string; text: string }) {
  const t = mailer()
  const from = process.env.SMTP_FROM
  if (!t || !from) throw new Error('Email is off: set SMTP_URL and SMTP_FROM')
  await t.sendMail({ from, ...message })
}

export function sendingEnabled() {
  return Boolean(mailer() && process.env.SMTP_FROM)
}

/** "device.send": convert, then email. Each stage is kept, so a retry doesn't convert again. */
export function defineSendJobs(queue: JobQueue) {
  queue.define<{ deviceId: string; fileId: string; userId: string }, { output?: string; name?: string; messageId?: string }>('device.send', {
    maxAttempts: 3,
    stages: [
      {
        name: 'convert',
        async run(ctx) {
          const device = await Device.findByPk(ctx.payload.deviceId)
          const file = await File.findByPk(ctx.payload.fileId)
          if (!device || device.get('userId') !== ctx.payload.userId) throw new Error('The device is gone')
          if (!file) throw new Error('The file is gone')
          const format = ((device.get('settings') as { format?: SendFormat }).format ?? 'epub') as SendFormat
          const source = file.get('path') as string
          const output = await convert(source, format)
          ctx.state.output = extOf(output) === 'epub' ? await mended(output, await languageOf(file)) : output
          const base = path.basename(source).replace(/(\.kepub)?\.[^.]+$/, '')
          ctx.state.name = `${base}.${format === 'original' ? extOf(source) === 'kepub' ? 'kepub.epub' : extOf(source) : format === 'kepub' ? 'kepub.epub' : format}`
        }
      },
      {
        name: 'send',
        async run(ctx) {
          const t = mailer()
          const from = process.env.SMTP_FROM
          if (!t || !from) throw new Error('Sending is off: set SMTP_URL and SMTP_FROM')
          const device = await Device.findByPk(ctx.payload.deviceId)
          if (!device) throw new Error('The device is gone')
          const { size } = await stat(ctx.state.output!)
          if (size > MAX_ATTACHMENT) throw new Error(`The book is ${Math.round(size / 1048576)} MB; e-reader mail takes up to 50 MB`)
          const info = await t.sendMail({
            from,
            to: (device.get('settings') as { address: string }).address,
            subject: ctx.state.name,
            text: 'Sent from Biblionox.',
            attachments: [{ filename: ctx.state.name, path: ctx.state.output }]
          })
          ctx.state.messageId = info.messageId
        }
      }
    ]
  })
}

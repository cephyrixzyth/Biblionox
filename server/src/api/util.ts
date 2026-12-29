import type { NextFunction, Request, Response } from 'express'

/**
 * What to answer for a thrown error, for every API route. A plain Error is something the person can fix (a missing
 * field, a wrong value) and its message is shown as a 400, or as the status the error carries.
 * A database error, a file system error or a programming mistake is the server's fault: it is
 * logged in full, and the answer says only that something went wrong, so table names, queries
 * and folder paths never reach the browser.
 */
export function errorAnswer(err: unknown): { status: number; message: string; internal: boolean } {
  if (!(err instanceof Error)) return { status: 400, message: String(err), internal: false }
  // Errors that say what kind they are, wherever in the server they were thrown.
  const named = { BadInput: 400, Forbidden: 403, NotFound: 404 }[err.name]
  if (named) return { status: named, message: err.message, internal: false }
  const status = (err as { status?: unknown }).status
  if (typeof status === 'number' && status >= 400 && status < 600) return { status, message: err.message, internal: status >= 500 }
  // What was sent broke a rule of the data (a duplicate name, a value out of range).
  if (err.name === 'SequelizeValidationError' || err.name === 'SequelizeUniqueConstraintError') {
    return { status: 400, message: err.message.replace(/^Validation error: /, ''), internal: false }
  }
  const fault =
    err.name.startsWith('Sequelize') ||
    err instanceof TypeError ||
    err instanceof ReferenceError ||
    err instanceof RangeError ||
    (/^E[A-Z]+$/.test(String((err as NodeJS.ErrnoException).code ?? '')) && typeof (err as NodeJS.ErrnoException).syscall === 'string')
  return fault ? { status: 500, message: 'Something went wrong on the server', internal: true } : { status: 400, message: err.message, internal: false }
}

/** Runs an async handler; a thrown error becomes a 400 with its message, or a logged 500 when the server is at fault. */
export const wrap =
  (fn: (req: Request, res: Response) => Promise<unknown>) =>
  (req: Request, res: Response) => {
    fn(req, res).catch((err) => {
      const answer = errorAnswer(err)
      if (answer.internal) console.error(`${req.method} ${req.path} failed`, err)
      if (!res.headersSent) res.status(answer.status).json({ error: answer.message })
    })
  }

const KIDS_MODE = 'Turn off kids mode first'

export function adminOnly(req: Request, res: Response, next: NextFunction) {
  if (req.user?.get('role') !== 'admin') return void res.status(403).json({ error: 'Admins only' })
  if (req.user.get('kidsMode')) return void res.status(403).json({ error: KIDS_MODE })
  next()
}

/** Members can change the catalogue; requesters and guests can only look. In kids mode everyone only looks. */
export function memberOnly(req: Request, res: Response, next: NextFunction) {
  if (!['admin', 'user'].includes(req.user?.get('role') as string)) return void res.status(403).json({ error: 'Not allowed for this account' })
  if (req.user!.get('kidsMode')) return void res.status(403).json({ error: KIDS_MODE })
  next()
}

/** Guests can look and listen, but not save things of their own or use the server's voices. */
export function notGuest(req: Request, res: Response, next: NextFunction) {
  if (req.user?.get('role') === 'guest') return void res.status(403).json({ error: 'Not allowed for this account' })
  next()
}

/** The address this server is reached at, for links printed on labels. */
export const publicUrl = (req: Request) => process.env.PUBLIC_URL || `${req.protocol}://${req.get('host')}`

/** Kids mode keeps to a person's own reading: no feed, no groups, nothing sent. */
export function notKids(req: Request, res: Response, next: NextFunction) {
  if (req.user!.get('kidsMode')) return void res.status(403).json({ error: 'Turn off kids mode first' })
  next()
}

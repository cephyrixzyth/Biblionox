import type { NextFunction, Request, Response } from 'express'

/** Runs an async handler; a thrown error becomes a 400 with its message. */
export const wrap =
  (fn: (req: Request, res: Response) => Promise<unknown>) =>
  (req: Request, res: Response) => {
    fn(req, res).catch((err) => {
      if (!res.headersSent) res.status(400).json({ error: err instanceof Error ? err.message : String(err) })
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

/** The address this server is reached at, for links printed on labels. */
export const publicUrl = (req: Request) => process.env.PUBLIC_URL || `${req.protocol}://${req.get('host')}`

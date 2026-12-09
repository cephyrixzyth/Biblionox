import { randomBytes } from 'node:crypto'
import bcrypt from 'bcryptjs'
import type { NextFunction, Request, Response } from 'express'
import { jwtVerify, SignJWT } from 'jose'
import { Setting, User } from '../model/index.js'

let secret: Uint8Array | null = null

/** The token signing key, created on first use and kept in the database. */
async function signingKey(): Promise<Uint8Array> {
  if (secret) return secret
  const row = await Setting.findByPk('tokenSecret')
  let value = row?.get('value') as string | undefined
  if (!value) {
    value = randomBytes(48).toString('base64')
    await Setting.upsert({ key: 'tokenSecret', value })
  }
  secret = new TextEncoder().encode(value)
  return secret
}

export function resetSigningKeyCache() {
  secret = null
}

export async function issueToken(userId: string): Promise<string> {
  return new SignJWT({ sub: userId }).setProtectedHeader({ alg: 'HS256' }).setIssuedAt().sign(await signingKey())
}

export async function hashPassword(password: string) {
  return bcrypt.hash(password, 10)
}

/** Checks a password. Accounts without a password accept only an empty one. */
export async function checkPassword(user: User, password: string): Promise<boolean> {
  const hash = user.get('passwordHash') as string | null
  if (!hash) return password === ''
  return bcrypt.compare(password, hash)
}

export async function userFromToken(token: string | undefined): Promise<User | null> {
  if (!token) return null
  try {
    const { payload } = await jwtVerify(token, await signingKey(), { algorithms: ['HS256'] })
    return payload.sub ? await User.findByPk(payload.sub) : null
  } catch {
    return null
  }
}

declare module 'express-serve-static-core' {
  interface Request {
    user?: User
  }
}

/** Accepts "Authorization: Bearer <token>" or ?token= (needed for media URLs in players). */
export async function requireUser(req: Request, res: Response, next: NextFunction) {
  const header = req.headers.authorization
  const token = header?.startsWith('Bearer ') ? header.slice(7) : typeof req.query.token === 'string' ? req.query.token : undefined
  const user = await userFromToken(token)
  if (!user) {
    res.status(401).send('Unauthorized')
    return
  }
  req.user = user
  next()
}

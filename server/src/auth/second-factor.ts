import type { User } from '../model/index.js'
import { decrypt } from '../acquisition/secrets.js'
import { useRecoveryCode, verifyTotp } from './totp.js'

const checking = new Map<string, Promise<unknown>>()

/**
 * Checks an authenticator code or a recovery code, and uses it up. Returns which kind worked.
 * One check at a time per person: two sign-ins sent together with the same code would otherwise
 * both read it as unused and both get in.
 */
export function checkSecondFactor(user: User, code: string): Promise<'totp' | 'recovery' | null> {
  const id = user.get('id') as string
  const run = (checking.get(id) ?? Promise.resolve()).catch(() => undefined).then(async () => {
    // Read again inside the turn, to see what the check before this one used up.
    await user.reload()
    return checkOnce(user, code)
  })
  checking.set(id, run)
  void run.catch(() => undefined).finally(() => {
    if (checking.get(id) === run) checking.delete(id)
  })
  return run
}

async function checkOnce(user: User, code: string): Promise<'totp' | 'recovery' | null> {
  const stored = user.get('totpSecret') as string | null
  if (!stored || !user.get('totpEnabledAt')) return null
  const given = code.trim()
  if (/^\d[\d\s]*$/.test(given)) {
    const step = verifyTotp(await decrypt(stored), given, (user.get('totpLastStep') as number | null) ?? null)
    if (step == null) return null
    await user.update({ totpLastStep: step })
    return 'totp'
  }
  const rest = useRecoveryCode((user.get('recoveryCodes') as string[] | null) ?? [], given)
  if (!rest) return null
  await user.update({ recoveryCodes: rest })
  return 'recovery'
}

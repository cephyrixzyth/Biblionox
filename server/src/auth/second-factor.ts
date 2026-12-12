import type { User } from '../model/index.js'
import { decrypt } from '../acquisition/secrets.js'
import { useRecoveryCode, verifyTotp } from './totp.js'

/** Checks an authenticator code or a recovery code, and uses it up. Returns which kind worked. */
export async function checkSecondFactor(user: User, code: string): Promise<'totp' | 'recovery' | null> {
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

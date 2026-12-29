import { createHmac } from 'node:crypto'
import { signingKey } from './index.js'

/**
 * A phone can use a second address for this server, such as the one at home. On another network
 * that address may be somebody else's machine, so before sending the sign-in there the app asks it
 * to answer a question only this server can answer. The key for it is made from the server's own
 * signing key and handed out once, to the signed-in person, over the address they signed in at.
 */
export async function addressKey(userId: string): Promise<string> {
  return createHmac('sha256', await signingKey()).update(`address-key|${userId}`).digest('hex')
}

/** The answer. It is given for any account id, so it says nothing about who has an account here. */
export async function answerAddress(userId: string, question: string): Promise<string> {
  return createHmac('sha256', await addressKey(userId)).update(`address|${question}`).digest('hex')
}

import { say } from '../i18n/index.js'
import { SocialFollow, User, Work, WorkUserState } from '../model/index.js'
import { publish } from '../notify/index.js'
import { sharers, socialEnabled } from './people.js'

/** A finish older than this (an offline device catching up, say) is on the activity list but isn't news. */
const NEWS_MS = 2 * 86_400_000

/**
 * Tells the people who follow someone that they finished a book. The same rules as the activity
 * list apply: the reader shares their reading and hasn't marked the book private, and publish
 * leaves out anyone who may not see the book.
 */
export async function tellFollowers(userId: string, workId: string, at: Date): Promise<void> {
  if (Date.now() - at.getTime() > NEWS_MS) return
  const follows = await SocialFollow.findAll({ where: { followeeId: userId }, attributes: ['followerId'] })
  if (!follows.length || !(await socialEnabled())) return
  const name = (await sharers()).get(userId)
  if (!name || (await WorkUserState.count({ where: { userId, workId, private: true } }))) return
  // Community is shut in kids mode, news from it included.
  const followers = await User.findAll({ where: { id: follows.map((f) => f.get('followerId') as string) }, attributes: ['id', 'kidsMode'] })
  const userIds = followers.filter((u) => !u.get('kidsMode')).map((u) => u.get('id') as string)
  const title = (await Work.findByPk(workId, { attributes: ['title'] }))?.get('title') as string | undefined
  if (!title || !userIds.length) return
  await publish({ event: 'social.finished', title: say('{name} finished {title}', { name, title }), userIds, workId, link: `#/work/${workId}` })
}

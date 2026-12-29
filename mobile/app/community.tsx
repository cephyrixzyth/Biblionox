import type { SocialComment, SocialFeedItem, SocialRecommendation, TogetherDetail, TogetherGroup, TogetherMember } from '@biblionox/api-client'
import Ionicons from '@expo/vector-icons/Ionicons'
import { useEffect, useState, type ReactNode } from 'react'
import { Pressable, RefreshControl, ScrollView, Text, View } from 'react-native'
import { t } from '../src/i18n'
import { shortDate } from '../src/MarksList'
import { useSession } from '../src/session'
import { achievementName, BookLine, percent, Toggle } from '../src/social'
import { radius, space, typeScale, usePalette } from '../src/theme'
import { Body, Button, Field, Heading, Loading, Notice, ProgressBar, Segments } from '../src/ui'
import { useAsync } from '../src/useAsync'

type Tab = 'feed' | 'recommended' | 'together'

/** Runs one change at a time and keeps what went wrong for the screen to show. */
function useAction() {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const run = (fn: () => Promise<unknown>) => {
    setBusy(true)
    setError(null)
    void fn()
      .catch((e: Error) => setError(t('common.error', { message: e.message })))
      .finally(() => setBusy(false))
  }
  return { busy, error, run }
}

function Card({ children, label }: { children: ReactNode; label?: string }) {
  const p = usePalette()
  return (
    <View accessibilityLabel={label} style={{ gap: space[2], padding: space[3], borderRadius: radius.md, backgroundColor: p.surface }}>
      {children}
    </View>
  )
}

const VERB = { started: 'social.feed.started', finished: 'social.feed.finished', rated: 'social.feed.rated', reviewed: 'social.feed.reviewed' } as const

/** The like button and comments under one line of activity. */
function Reactions({ item }: { item: SocialFeedItem }) {
  const { client } = useSession()
  const [r, setR] = useState({ likes: item.likes, liked: item.liked, likedBy: item.likedBy, comments: item.comments })
  const [open, setOpen] = useState(false)
  const action = useAction()
  const toggle = () =>
    action.run(async () => {
      if (r.liked) {
        await client.unlikeActivity(item.id)
        setR((old) => ({ ...old, liked: false, likes: Math.max(0, old.likes - 1) }))
      } else setR(await client.likeActivity(item.id))
    })
  return (
    <View style={{ gap: space[2] }}>
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: space[2] }}>
        <Button kind={r.liked ? 'primary' : 'secondary'} testID={`like-${item.id}`} disabled={action.busy} label={r.liked ? t('social.like.undo') : t('social.like')} onPress={toggle} />
        <Button kind="secondary" testID={`comments-${item.id}`} label={r.comments ? t('social.comments.count', { count: r.comments }) : t('social.comments.add')} onPress={() => setOpen(!open)} />
        {r.likes > 0 ? <Body muted>{t('social.likes.count', { count: r.likes })}</Body> : null}
      </View>
      {r.likedBy.length ? <Body muted>{t('social.likedBy', { names: r.likedBy.join(', ') })}</Body> : null}
      <Notice kind="error" message={action.error} />
      {open ? <Comments itemId={item.id} onCount={(comments) => setR((old) => ({ ...old, comments }))} /> : null}
    </View>
  )
}

function Comments({ itemId, onCount }: { itemId: string; onCount: (count: number) => void }) {
  const { client } = useSession()
  const [list, setList] = useState<SocialComment[] | null>(null)
  const [text, setText] = useState('')
  const [answering, setAnswering] = useState<SocialComment | null>(null)
  const [editing, setEditing] = useState<{ id: string; text: string } | null>(null)
  const action = useAction()
  const show = (next: SocialComment[]) => {
    setList(next)
    onCount(next.length)
  }
  useEffect(() => {
    action.run(async () => show((await client.activityComments(itemId)).comments))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [client, itemId])

  const add = () =>
    action.run(async () => {
      await client.addActivityComment(itemId, text, answering?.id)
      setText('')
      setAnswering(null)
      show((await client.activityComments(itemId)).comments)
    })
  const save = (id: string, changed: string) =>
    action.run(async () => {
      const next = await client.editActivityComment(id, changed)
      setEditing(null)
      show((list ?? []).map((c) => (c.id === id ? next : c)))
    })
  const remove = (id: string) =>
    action.run(async () => {
      await client.removeActivityComment(id)
      if (answering?.id === id) setAnswering(null)
      show((await client.activityComments(itemId)).comments)
    })
  return (
    <View style={{ gap: space[2] }}>
      {list?.length === 0 ? <Body muted>{t('social.comments.none')}</Body> : null}
      {(list ?? []).map((c) => (
        <View key={c.id} style={{ gap: space[1], marginLeft: c.replyTo ? space[4] : 0 }}>
          <Body muted>
            {c.replyTo && !(c.mine && c.replyTo.mine) ? t(c.replyTo.mine ? 'social.comments.answeredYou' : 'social.comments.answered', { name: c.mine ? t('social.feed.you') : c.username, to: c.replyTo.username }) : t('social.comments.by', { name: c.mine ? t('social.feed.you') : c.username })} · {shortDate(c.at)}
            {c.editedAt ? ` · ${t('social.comments.edited')}` : ''}
          </Body>
          {editing?.id === c.id ? (
            <>
              <Field testID="comment-edit" label={t('social.comments.editLabel')} value={editing.text} onChangeText={(v) => setEditing({ id: c.id, text: v })} multiline maxLength={2000} />
              <View style={{ flexDirection: 'row', gap: space[2] }}>
                <Button testID="comment-save" disabled={action.busy || !editing.text.trim()} label={t('social.comments.save')} onPress={() => save(c.id, editing.text)} />
                <Button kind="secondary" label={t('social.comments.cancel')} onPress={() => setEditing(null)} />
              </View>
            </>
          ) : (
            <>
              <Body>{c.text}</Body>
              <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: space[2] }}>
                <Button kind="secondary" testID={`comment-reply-${c.id}`} label={t('social.comments.reply')} hint={t('social.comments.replyTo', { name: c.mine ? t('social.feed.you') : c.username })} onPress={() => setAnswering(c)} />
                {c.mine ? <Button kind="secondary" testID={`comment-edit-${c.id}`} disabled={action.busy} label={t('social.comments.edit')} onPress={() => setEditing({ id: c.id, text: c.text })} /> : null}
                {c.canRemove ? <Button kind="secondary" testID={`comment-remove-${c.id}`} disabled={action.busy} label={t('social.comments.remove')} onPress={() => remove(c.id)} /> : null}
              </View>
            </>
          )}
        </View>
      ))}
      <Field testID="comment-text" label={answering ? t(answering.mine ? 'social.comments.answeringYou' : 'social.comments.answering', { name: answering.username }) : t('social.comments.label')} value={text} onChangeText={setText} multiline maxLength={2000} />
      <Button testID="comment-send" disabled={action.busy || !text.trim()} label={t('social.comments.send')} onPress={add} />
      {answering ? <Button kind="secondary" testID="comment-reply-cancel" label={t('social.comments.cancel')} onPress={() => setAnswering(null)} /> : null}
      <Notice kind="error" message={action.error} />
    </View>
  )
}

function FeedLine({ item }: { item: SocialFeedItem }) {
  const p = usePalette()
  const [shown, setShown] = useState(!item.reviewSpoilers)
  const name = item.mine ? t('social.feed.you') : item.username
  const head = (text: string) => (
    <Text style={{ color: p.text, fontSize: typeScale.md }}>
      <Text style={{ fontWeight: '600' }}>{text}</Text>
      <Text style={{ color: p.muted, fontSize: typeScale.sm }}> · {shortDate(item.at)}</Text>
    </Text>
  )
  if (item.kind === 'achievements') {
    const keys = item.achievements ?? []
    return (
      <Card>
        {head(t('social.feed.achievements', { name, count: keys.length }))}
        {keys.map((k) => (
          <Body key={k} muted>
            {achievementName(k, Number(k.split('-').pop()) || 1)}
          </Body>
        ))}
        <Reactions item={item} />
      </Card>
    )
  }
  return (
    <Card>
      {head(t(VERB[item.kind], { name }))}
      {item.work ? <BookLine work={item.work} /> : null}
      {item.rating != null ? (
        <Text accessibilityLabel={t('social.rating', { stars: item.rating })} style={{ color: p.accent, fontSize: typeScale.md }}>
          {'★'.repeat(Math.floor(item.rating))}
          {item.rating % 1 ? '½' : ''}
        </Text>
      ) : null}
      {item.review ? shown ? <Body>{item.review}</Body> : <Button kind="secondary" label={t('social.feed.spoilers')} onPress={() => setShown(true)} /> : null}
      <Reactions item={item} />
    </Card>
  )
}

function Feed() {
  const { client } = useSession()
  const [items, setItems] = useState<SocialFeedItem[] | null>(null)
  const [next, setNext] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)

  const load = (before?: string) =>
    client.socialFeed({ before, limit: 30 }).then(
      (r) => {
        setItems((old) => (before ? [...(old ?? []), ...r.items] : r.items))
        setNext(r.next)
      },
      (e: Error) => setError(e.message)
    )
  useEffect(() => {
    void load()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [client])

  if (error) return <Notice kind="error" message={t('common.error', { message: error })} />
  if (!items) return <Loading />
  return (
    <View testID="community-feed" style={{ gap: space[2] }}>
      {items.length === 0 && !next ? <Body muted>{t('social.feed.empty')}</Body> : null}
      {items.map((item, i) => (
        <FeedLine key={`${item.userId}/${item.kind}/${item.at}/${item.work?.id ?? i}`} item={item} />
      ))}
      {next ? <Button kind="secondary" testID="feed-more" label={t('social.feed.more')} onPress={() => void load(next)} /> : null}
    </View>
  )
}

function Recommended() {
  const { client } = useSession()
  const { data, reload, error } = useAsync(() => client.recommendations(), [client])
  const action = useAction()
  const remove = (id: string) => action.run(async () => void (await client.removeRecommendation(id), reload()))

  if (error && !data) return <Notice kind="error" message={t('common.error', { message: error })} />
  if (!data) return <Loading />
  const list = (rows: SocialRecommendation[], who: 'social.rec.from' | 'social.rec.to', button: 'social.rec.dismiss' | 'social.rec.takeBack') =>
    rows.map((r) => (
      <Card key={r.id}>
        <BookLine work={r.work} />
        <Body muted>
          {t(who, { name: r.username })} · {shortDate(r.at)}
        </Body>
        {r.note ? <Body>{r.note}</Body> : null}
        <Button kind="secondary" testID={`rec-remove-${r.id}`} disabled={action.busy} label={t(button)} hint={`${t(button)}: ${r.work.title}`} onPress={() => remove(r.id)} />
      </Card>
    ))
  return (
    <View testID="community-recommended" style={{ gap: space[2] }}>
      <Notice kind="error" message={action.error} />
      <Heading>{t('social.rec.received')}</Heading>
      {data.received.length ? list(data.received, 'social.rec.from', 'social.rec.dismiss') : <Body muted>{t('social.rec.none')}</Body>}
      {data.sent.length ? <Heading>{t('social.rec.sent')}</Heading> : null}
      {list(data.sent, 'social.rec.to', 'social.rec.takeBack')}
    </View>
  )
}

function Members({ members }: { members: TogetherMember[] }) {
  const p = usePalette()
  return (
    <View accessibilityLabel={t('social.together.members')} style={{ gap: space[1] }}>
      {members.map((m) => (
        <View key={m.userId} style={{ flexDirection: 'row', alignItems: 'center', gap: space[2] }}>
          <Text numberOfLines={1} style={{ color: p.text, fontSize: typeScale.sm, width: 96 }}>
            {m.me ? t('social.feed.you') : m.username}
          </Text>
          {m.joined ? (
            <>
              <View style={{ flex: 1 }}>
                <ProgressBar value={m.finished ? 1 : (m.fraction ?? 0)} />
              </View>
              <Text style={{ color: p.muted, fontSize: typeScale.sm, minWidth: 64, textAlign: 'right' }}>{m.finished ? t('social.together.finished') : `${percent(m.fraction)}%`}</Text>
            </>
          ) : (
            <Text style={{ color: p.muted, fontSize: typeScale.sm }}>{t('social.together.notJoined')}</Text>
          )}
        </View>
      ))}
    </View>
  )
}

function GroupDetail({ id, onChanged }: { id: string; onChanged: () => void }) {
  const { client } = useSession()
  const p = usePalette()
  const { data, reload, error } = useAsync<TogetherDetail>(() => client.readingGroup(id), [client, id])
  const action = useAction()
  const [text, setText] = useState('')

  if (error && !data) return <Notice kind="error" message={t('common.error', { message: error })} />
  if (!data) return <Loading />
  const who = (n: TogetherDetail['notes'][number]) => (n.mine ? t('social.feed.you') : (n.username ?? t('social.someone')))
  const add = () =>
    action.run(async () => {
      await client.addGroupNote(id, text.trim())
      setText('')
      reload()
      onChanged()
    })
  return (
    <View testID={`group-detail-${id}`} style={{ gap: space[2] }}>
      <Heading>{t('social.together.notes')}</Heading>
      <Body muted>{t('social.together.notes.help')}</Body>
      {data.notes.length === 0 ? <Body muted>{t('social.together.notes.none')}</Body> : null}
      {data.notes.map((n) =>
        n.locked ? (
          <View key={n.id} style={{ flexDirection: 'row', gap: space[2], alignItems: 'center' }}>
            <Ionicons accessible={false} name="lock-closed" size={14} color={p.muted} />
            <Text style={{ color: p.muted, fontSize: typeScale.sm, flex: 1 }}>{t('social.together.note.locked', { name: n.username ?? t('social.someone'), percent: percent(n.fraction) })}</Text>
          </View>
        ) : (
          <View key={n.id} style={{ gap: 2 }}>
            <Text style={{ color: p.muted, fontSize: typeScale.sm }}>
              {t('social.together.note.at', { name: who(n), percent: percent(n.fraction) })} · {shortDate(n.at)}
            </Text>
            <Body>{n.text}</Body>
            {n.mine ? (
              <Pressable accessibilityRole="button" disabled={action.busy} hitSlop={8} onPress={() => action.run(async () => void (await client.removeGroupNote(n.id), reload(), onChanged()))}>
                <Text style={{ color: p.accent, fontSize: typeScale.sm }}>{t('social.together.note.remove')}</Text>
              </Pressable>
            ) : null}
          </View>
        )
      )}
      <Field label={t('social.together.note.label')} value={text} onChangeText={setText} multiline maxLength={5000} autoCorrect testID={`group-note-${id}`} />
      <Button testID={`group-note-add-${id}`} busy={action.busy} disabled={!text.trim()} label={t('social.together.note.add', { percent: percent(data.place.fraction) })} onPress={add} />
      <Notice kind="error" message={action.error} />
    </View>
  )
}

function Together() {
  const { client } = useSession()
  const { data, reload, error } = useAsync(() => client.readingTogether(), [client])
  const action = useAction()
  const [open, setOpen] = useState<string | null>(null)

  if (error && !data) return <Notice kind="error" message={t('common.error', { message: error })} />
  if (!data) return <Loading />
  const act = (fn: () => Promise<unknown>) => action.run(async () => void (await fn(), reload()))
  const title = (g: TogetherGroup) => g.name || g.work.title

  return (
    <View testID="community-together" style={{ gap: space[2] }}>
      <Notice kind="error" message={action.error} />
      {data.groups.length === 0 ? <Body muted>{t('social.together.none')}</Body> : null}
      {data.groups.map((g) => (
        <Card key={g.id}>
          {g.name ? <Heading>{g.name}</Heading> : null}
          <BookLine work={g.work} />
          <Members members={g.members} />
          {g.joined ? (
            <>
              <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: space[2] }}>
                <Button
                  kind="secondary"
                  testID={`group-open-${g.id}`}
                  label={open === g.id ? t('social.together.close') : `${t('social.together.open')} · ${t('social.together.notes.count', { count: g.notes })}`}
                  hint={`${open === g.id ? t('social.together.close') : t('social.together.open')}: ${title(g)}`}
                  onPress={() => setOpen(open === g.id ? null : g.id)}
                />
                <Button kind="secondary" disabled={action.busy} label={t('social.together.leave')} hint={`${t('social.together.leave')}: ${title(g)}`} onPress={() => act(() => client.leaveReadingGroup(g.id))} />
                {g.mine ? <Button kind="secondary" disabled={action.busy} label={t('social.together.end')} hint={`${t('social.together.end')}: ${title(g)}`} onPress={() => act(() => client.endReadingGroup(g.id))} /> : null}
              </View>
              {open === g.id ? <GroupDetail id={g.id} onChanged={reload} /> : null}
            </>
          ) : (
            <>
              <Body>{t('social.together.invited')}</Body>
              <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: space[2] }}>
                <Button testID={`group-join-${g.id}`} disabled={action.busy} label={t('social.together.join')} hint={`${t('social.together.join')}: ${title(g)}`} onPress={() => act(() => client.joinReadingGroup(g.id))} />
                <Button kind="secondary" disabled={action.busy} label={t('social.together.decline')} hint={`${t('social.together.decline')}: ${title(g)}`} onPress={() => act(() => client.leaveReadingGroup(g.id))} />
              </View>
            </>
          )}
        </Card>
      ))}
    </View>
  )
}

/** Sharing between the people on this server: activity, recommendations and shared reads. */
export default function Community() {
  const { client, user } = useSession()
  const [tab, setTab] = useState<Tab>('feed')
  const { data, reload, error, loading } = useAsync(() => client.social(), [client])
  const action = useAction()
  // Pulling down loads the open tab afresh too.
  const [round, setRound] = useState(0)
  const kids = !!user?.kidsMode
  const admin = user?.role === 'admin' && !kids

  if (!data) return loading ? <Loading /> : <Notice kind="error" message={error} testID="community-error" />
  return (
    <ScrollView
      contentContainerStyle={{ padding: space[4], gap: space[3] }}
      keyboardShouldPersistTaps="handled"
      refreshControl={
        <RefreshControl
          refreshing={loading}
          onRefresh={() => {
            reload()
            setRound(round + 1)
          }}
        />
      }
    >
      <Body muted>{t('social.intro')}</Body>
      {admin ? <Toggle testID="social-server" label={t('social.server.on')} value={data.enabled} disabled={action.busy} onChange={(on) => action.run(async () => void (await client.setSocialEnabled(on), reload()))} /> : null}
      <Notice kind="error" message={action.error} />
      {!data.enabled ? (
        <Body testID="social-off">{t('social.server.off')}</Body>
      ) : kids ? (
        // Kids mode keeps to a person's own reading: only what was recommended to them shows.
        <Recommended key={round} />
      ) : (
        <>
          <Toggle testID="social-share" label={t('social.share')} value={data.share} disabled={action.busy} onChange={(on) => action.run(async () => void (await client.setSharing(on), reload()))} />
          <Body muted>{t('social.share.help')}</Body>
          {data.share && data.shareHighlights !== undefined ? <Toggle testID="social-share-marks" label={t('social.shareMarks')} value={data.shareHighlights} disabled={action.busy} onChange={(on) => action.run(async () => void (await client.shareHighlights(on), reload()))} /> : null}
          <Segments
            label={t('social.tabs')}
            value={tab}
            onChange={setTab}
            options={[
              { id: 'feed', label: t('social.tab.feed') },
              { id: 'recommended', label: t('social.tab.recommended') },
              { id: 'together', label: t('social.tab.together') }
            ]}
          />
          {tab === 'feed' ? <Feed key={`${data.share}/${round}`} /> : tab === 'recommended' ? <Recommended key={round} /> : <Together key={round} />}
        </>
      )}
    </ScrollView>
  )
}

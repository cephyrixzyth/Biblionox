import type { Annotation } from '@biblionox/api-client'
import { router, useLocalSearchParams } from 'expo-router'
import { useState } from 'react'
import { RefreshControl, ScrollView } from 'react-native'
import { savedWork } from '../../src/downloads'
import { t } from '../../src/i18n'
import { listMarks, patchMark, removeMark } from '../../src/marks'
import { fileForMark, MarksList, NoteEditor } from '../../src/MarksList'
import { useSession } from '../../src/session'
import { space } from '../../src/theme'
import { Loading, Notice, Title } from '../../src/ui'
import { useAsync } from '../../src/useAsync'

/** Everything the reader marked in one book, on any device. Works offline from the last list the server gave. */
export default function BookMarks() {
  const { workId } = useLocalSearchParams<{ workId: string }>()
  const { client } = useSession()
  const { data, error, loading, reload } = useAsync(async () => ({ work: await client.work(workId).catch(() => savedWork(workId)), marks: await listMarks(client, workId) }), [client, workId])
  // Changes made here show at once; the server's list replaces them on the next load.
  const [local, setLocal] = useState<Annotation[] | null>(null)
  const [editing, setEditing] = useState<Annotation | null>(null)
  const [failed, setFailed] = useState<string | null>(null)

  if (!data) return loading ? <Loading /> : <Notice kind="error" message={error} testID="marks-error" />
  const marks = local ?? data.marks
  const work = data.work
  const change = (next: Annotation[], send: Promise<void>) => {
    setLocal(next)
    setFailed(null)
    send.catch((e: Error) => {
      setFailed(e.message)
      setLocal(null)
      reload()
    })
  }

  return (
    <ScrollView
      contentContainerStyle={{ padding: space[4], gap: space[3] }}
      refreshControl={
        <RefreshControl
          refreshing={loading}
          onRefresh={() => {
            setLocal(null)
            reload()
          }}
        />
      }
    >
      {work ? <Title>{work.title}</Title> : null}
      <Notice kind="error" message={failed ? t('common.error', { message: failed }) : null} />
      <MarksList
        marks={marks}
        onOpen={(a) => {
          const found = work && fileForMark(work, a)
          if (!found) return setFailed(t('marks.noCopy'))
          router.push({ pathname: '/reader/[fileId]', params: { fileId: found.fileId, holdingId: found.holding.id, workId, at: a.locator } })
        }}
        onEdit={setEditing}
        onRemove={(a) =>
          change(
            marks.filter((x) => x.id !== a.id),
            removeMark(client, a)
          )
        }
      />
      <NoteEditor
        mark={editing}
        onClose={() => setEditing(null)}
        onSave={(note) => {
          if (editing)
            change(
              marks.map((x) => (x.id === editing.id ? { ...x, note } : x)),
              patchMark(client, editing, { note })
            )
          setEditing(null)
        }}
      />
    </ScrollView>
  )
}

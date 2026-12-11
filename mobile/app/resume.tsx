import { router } from 'expo-router'
import { useEffect, useState } from 'react'
import { t } from '../src/i18n'
import { resumeListening } from '../src/resume'
import { useSession } from '../src/session'
import { Loading, Notice } from '../src/ui'

/** biblionox://resume: from a home screen shortcut, Google Assistant or a widget. */
export default function Resume() {
  const { client } = useSession()
  const [error, setError] = useState<string | null>(null)
  useEffect(() => {
    resumeListening(client).then(
      (workId) => (workId ? router.replace('/player') : setError(t('shortcut.nothingToResume'))),
      () => setError(t('common.offline'))
    )
  }, [client])
  return error ? <Notice kind="error" message={error} /> : <Loading />
}

import { scanStep, type AddCopyInput, type ShelfRoom } from '@biblionox/api-client'
import { useEffect, useRef, useState } from 'react'
import { Vibration, View } from 'react-native'
import { t } from './i18n'
import { useSession } from './session'
import { space } from './theme'
import { Body, Button, Heading } from './ui'

interface Row {
  key: number
  text: string
  holdingId?: string
  again?: { title: string; input: AddCopyInput }
}

/**
 * Scanning a pile of books: each code read goes to the chosen shelf, and the list says what
 * happened, newest first. `code` is the barcode just read; `onUndone` lets it be read again.
 */
export function ScanMany({ code, onUndone }: { code: { value: string; at: number } | null; onUndone: () => void }) {
  const { client } = useSession()
  const [rooms, setRooms] = useState<ShelfRoom[]>([])
  const [shelfId, setShelfId] = useState<string | null>(null)
  const [rows, setRows] = useState<Row[]>([])
  const next = useRef(0)
  const shelf = useRef(shelfId)
  shelf.current = shelfId
  // One at a time, in the order scanned.
  const queue = useRef<Promise<unknown>>(Promise.resolve())
  const then = (work: () => Promise<void>) => (queue.current = queue.current.then(work, work))
  const put = (row: Omit<Row, 'key'>) => setRows((list) => [{ key: ++next.current, ...row }, ...list])
  const failed = (e: unknown) => put({ text: (e as Error).message })

  useEffect(() => {
    client.rooms().then(
      (r) => setRooms(r.rooms),
      () => undefined
    )
  }, [client])

  async function add(title: string, input: AddCopyInput) {
    const added = await client.addPhysicalCopy({ ...input, shelfId: shelf.current })
    put({ text: t('scan.added', { title }), holdingId: added.holdingId })
  }

  useEffect(() => {
    if (!code) return
    void then(async () => {
      try {
        const step = scanStep(await client.lookupCode(code.value))
        if (step.kind === 'add') await add(step.title, step.input)
        else if (step.kind === 'owned') put({ text: t('scan.alreadyHave', { title: step.title }), again: step })
        else if (step.kind === 'label') put({ text: t('scan.alreadyHave', { title: step.title }) })
        else put({ text: t(step.kind === 'unknown' ? 'scan.noMatch' : 'scan.notIsbn') })
        Vibration.vibrate(80)
      } catch (e) {
        failed(e)
      }
    })
  }, [code])

  const lastAdded = rows.find((r) => r.holdingId)
  const undo = () =>
    void then(async () => {
      if (!lastAdded) return
      try {
        await client.undoPhysicalCopy(lastAdded.holdingId!)
        setRows((list) => list.filter((r) => r.key !== lastAdded.key))
        onUndone()
      } catch (e) {
        failed(e)
      }
    })

  const shelves = [{ id: null as string | null, name: t('scan.noShelf') }, ...rooms.flatMap((r) => r.shelves.map((s) => ({ id: s.id as string | null, name: `${r.name} · ${s.name}` })))]

  return (
    <View style={{ gap: space[2] }}>
      {shelves.length > 1 ? (
        <>
          <Heading>{t('scan.putOn')}</Heading>
          {shelves.map((s) => (
            <Button key={s.id ?? 'none'} kind={s.id === shelfId ? undefined : 'secondary'} label={s.id === shelfId ? `✓ ${s.name}` : s.name} onPress={() => setShelfId(s.id)} />
          ))}
        </>
      ) : null}
      <Button testID="undo-scan" kind="secondary" label={t('scan.undo')} disabled={!lastAdded} onPress={undo} />
      <View accessibilityLiveRegion="polite" style={{ gap: space[2] }}>
        {rows.map((row) => (
          <View key={row.key} style={{ gap: space[1] }}>
            <Body testID="scan-row">{row.text}</Body>
            {row.again ? (
              <Button
                kind="secondary"
                label={t('scan.addCopy')}
                onPress={() => {
                  setRows((l) => l.map((r) => (r.key === row.key ? { ...r, again: undefined } : r)))
                  void then(() => add(row.again!.title, row.again!.input).catch(failed))
                }}
              />
            ) : null}
          </View>
        ))}
      </View>
    </View>
  )
}

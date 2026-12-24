import type { Annotation, HoldingInfo, WorkDetail } from '@biblionox/api-client'
import { useState } from 'react'
import { Modal, Text, TextInput, View } from 'react-native'
import { currentLocale, t, type StringKey } from './i18n'
import { isWaiting } from './marks'
import { pageFromLocator, readerFormat } from './reader/protocol'
import { radius, space, typeScale, usePalette } from './theme'
import { Body, Button, Segments } from './ui'

type Kind = Annotation['kind']
const KIND: Record<Kind, StringKey> = { highlight: 'marks.highlight', note: 'marks.note', bookmark: 'marks.bookmark', drawing: 'marks.drawing' }
const ORDER: Kind[] = ['highlight', 'note', 'bookmark', 'drawing']

export const shortDate = (iso: string) => new Date(iso).toLocaleDateString(currentLocale(), { year: 'numeric', month: 'short', day: 'numeric' })

/** In reading order where the place says it (a page number); otherwise in the order they were made. */
export function sortMarks(list: Annotation[]): Annotation[] {
  return [...list].sort((a, b) => {
    const pa = pageFromLocator(a.locator)
    const pb = pageFromLocator(b.locator)
    if (pa !== null && pb !== null && pa !== pb) return pa - pb
    if ((pa === null) !== (pb === null)) return pa === null ? 1 : -1
    return a.createdAt.localeCompare(b.createdAt)
  })
}

/** The file a mark can be opened in: its own copy's, or else the first one whose places are of the same kind (pages, or places in flowing text). */
export function fileForMark(work: WorkDetail, mark: Annotation): { holding: HoldingInfo; fileId: string } | null {
  const paged = pageFromLocator(mark.locator) !== null
  const holdings = work.editions.flatMap((e) => e.holdings)
  const fits = (h: HoldingInfo) =>
    (h.files ?? []).find((f) => {
      const format = readerFormat(f.format, f.mime)
      return format !== null && (format === 'pdf' || format === 'comic') === paged
    })
  for (const holding of [...holdings.filter((h) => h.id === mark.holdingId), ...(mark.holdingId ? [] : holdings)]) {
    const file = fits(holding)
    if (file) return { holding, fileId: file.id }
  }
  return null
}

/** A highlight or a pinned note can carry the reader's own words; a bookmark and a drawing can't. */
export const takesNote = (a: Annotation) => a.kind === 'highlight' || a.kind === 'note'

/** Writes or changes the note on a mark. */
export function NoteEditor({ mark, onSave, onClose }: { mark: Annotation | null; onSave: (note: string) => void; onClose: () => void }) {
  const p = usePalette()
  const [text, setText] = useState<string | null>(null)
  const value = text ?? mark?.note ?? ''
  const close = () => {
    setText(null)
    onClose()
  }
  return (
    <Modal visible={mark !== null} transparent animationType="fade" onRequestClose={close}>
      <View style={{ flex: 1, justifyContent: 'center', padding: space[5], backgroundColor: '#0008' }}>
        <View style={{ backgroundColor: p.surface, borderRadius: 12, padding: space[4], gap: space[3] }}>
          {mark?.text ? (
            <Text numberOfLines={4} style={{ color: p.muted, fontSize: typeScale.sm }}>
              {mark.text}
            </Text>
          ) : null}
          <TextInput
            testID="mark-note-text"
            accessibilityLabel={t('reader.note')}
            placeholder={t('reader.note')}
            placeholderTextColor={p.muted}
            value={value}
            onChangeText={setText}
            multiline
            autoFocus
            style={{ minHeight: 90, color: p.text, fontSize: typeScale.md, borderWidth: 1, borderColor: p.muted, borderRadius: 8, padding: space[2], textAlignVertical: 'top' }}
          />
          <View style={{ flexDirection: 'row', gap: space[2] }}>
            <Button
              testID="mark-note-save"
              label={t('common.save')}
              onPress={() => {
                onSave(value.trim())
                setText(null)
              }}
            />
            <Button kind="secondary" label={t('common.close')} onPress={close} />
          </View>
        </View>
      </View>
    </Modal>
  )
}

/**
 * Everything marked in a book: highlights, notes, bookmarks and the pages drawn on. The
 * drawings themselves are seen on the page; here each is a line that leads to it.
 */
export function MarksList({
  marks,
  onOpen,
  onEdit,
  onRemove,
  canRemove
}: {
  marks: Annotation[]
  /** Left out for a mark that can't be gone to. */
  onOpen?: (a: Annotation) => void
  onEdit: (a: Annotation) => void
  onRemove: (a: Annotation) => void
  /** Says no for a mark that can't be removed from here. */
  canRemove?: (a: Annotation) => boolean
}) {
  const p = usePalette()
  const [only, setOnly] = useState<'all' | Kind>('all')
  const kinds = ORDER.filter((k) => marks.some((a) => a.kind === k))
  const shown = sortMarks(only === 'all' || !kinds.includes(only) ? marks : marks.filter((a) => a.kind === only))
  if (!marks.length) return <Body muted>{t('marks.empty')}</Body>
  return (
    <View style={{ gap: space[3] }}>
      {kinds.length > 1 ? <Segments label={t('marks.title')} value={kinds.includes(only as Kind) ? only : 'all'} onChange={setOnly} options={[{ id: 'all' as const, label: t('marks.all') }, ...kinds.map((k) => ({ id: k, label: t(KIND[k]) }))]} /> : null}
      <Body muted>{t('marks.count', { count: shown.length })}</Body>
      {shown.map((a) => {
        const page = pageFromLocator(a.locator)
        return (
          <View key={a.id} testID={`mark-${a.id}`} style={{ gap: space[1], padding: space[3], borderRadius: radius.md, backgroundColor: p.surface, borderLeftWidth: 4, borderLeftColor: a.color ?? p.accent }}>
            <Text style={{ color: p.muted, fontSize: typeScale.sm }}>
              {[t(KIND[a.kind]), page !== null ? t('marks.page', { page }) : null, shortDate(a.createdAt), isWaiting(a) ? t('marks.waiting') : null].filter(Boolean).join(' · ')}
            </Text>
            {a.text ? <Text style={{ color: p.text, fontSize: typeScale.md, fontStyle: a.kind === 'highlight' ? 'italic' : 'normal' }}>{a.text}</Text> : null}
            {a.note ? <Text style={{ color: p.text, fontSize: typeScale.md }}>{a.note}</Text> : null}
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: space[2], marginTop: space[1] }}>
              {onOpen ? <Button testID={`mark-open-${a.id}`} kind="secondary" label={t('marks.goTo')} hint={`${t('marks.goTo')}: ${a.text ?? a.note ?? t(KIND[a.kind])}`} onPress={() => onOpen(a)} /> : null}
              {takesNote(a) ? <Button testID={`mark-edit-${a.id}`} kind="secondary" label={a.note ? t('marks.editNote') : t('marks.addNote')} onPress={() => onEdit(a)} /> : null}
              {canRemove && !canRemove(a) ? null : <Button testID={`mark-remove-${a.id}`} kind="secondary" label={t('marks.remove')} hint={`${t('marks.remove')}: ${a.text ?? a.note ?? t(KIND[a.kind])}`} onPress={() => onRemove(a)} />}
            </View>
          </View>
        )
      })}
    </View>
  )
}

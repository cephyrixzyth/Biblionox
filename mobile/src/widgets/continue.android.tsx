import { Column, Text } from '@expo/ui/jetpack-compose'
import { createWidget } from 'expo-widgets'
import { t } from '../i18n'
import type { ContinueItem, ContinueProps } from './types'

/** "Continue" on an Android home screen: the books in progress, newest first. */
function ContinueLayout(props: ContinueProps) {
  'widget'
  const shown = props.items.slice(0, 3)
  return (
    <Column>
      <Text style={{ typography: 'labelMedium' }}>Biblionox</Text>
      {shown.length === 0 && <Text style={{ typography: 'bodySmall' }}>{props.empty}</Text>}
      {shown.map((b) => (
        <Column key={b.workId}>
          <Text style={{ typography: 'titleSmall' }} maxLines={1}>
            {b.title}
          </Text>
          <Text style={{ typography: 'bodySmall' }} maxLines={1}>{`${b.listening ? props.listen : props.read} ${b.percent}% · ${b.author}`}</Text>
        </Column>
      ))}
    </Column>
  )
}

const widget = createWidget<ContinueProps>('Continue', ContinueLayout, { items: [], empty: '', listen: '', read: '' })

export function updateContinueWidget(items: ContinueItem[]): void {
  try {
    widget.updateSnapshot({ items: items.slice(0, 5), empty: t('widget.empty'), listen: t('widget.listen'), read: t('widget.read') })
  } catch {
    // A build without widgets: nothing to update.
  }
}

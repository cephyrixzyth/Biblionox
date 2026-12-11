import { HStack, ProgressView, Spacer, Text, VStack } from '@expo/ui/swift-ui'
import { containerBackground, font, foregroundStyle, lineLimit, padding, widgetURL } from '@expo/ui/swift-ui/modifiers'
import { createWidget, type WidgetEnvironment } from 'expo-widgets'
import { t } from '../i18n'
import type { ContinueItem, ContinueProps } from './types'

/** "Continue": the books in progress, newest first; tapping one opens it in the app. */
function ContinueLayout(props: ContinueProps, env: WidgetEnvironment) {
  'widget'
  const small = env.widgetFamily === 'systemSmall' || env.widgetFamily === 'accessoryRectangular'
  const shown = props.items.slice(0, small ? 1 : env.widgetFamily === 'systemLarge' ? 5 : 2)
  const first = shown[0]
  return (
    <VStack alignment="leading" spacing={8} modifiers={[containerBackground({ type: 'hierarchical', style: 'quinary' }, 'widget'), padding({ all: 4 }), ...(first ? [widgetURL(`biblionox://book/${first.workId}`)] : [])]}>
      <Text modifiers={[font({ textStyle: 'caption', weight: 'semibold' }), foregroundStyle({ type: 'hierarchical', style: 'secondary' })]}>Biblionox</Text>
      {shown.length === 0 && <Text modifiers={[font({ textStyle: 'footnote' })]}>{props.empty}</Text>}
      {shown.map((b) => (
        <VStack key={b.workId} alignment="leading" spacing={2}>
          <Text modifiers={[font({ textStyle: small ? 'headline' : 'subheadline', weight: 'semibold' }), lineLimit(small ? 3 : 1)]}>{b.title}</Text>
          {!small && <Text modifiers={[font({ textStyle: 'caption' }), foregroundStyle({ type: 'hierarchical', style: 'secondary' }), lineLimit(1)]}>{b.author}</Text>}
          <HStack spacing={6}>
            <ProgressView value={b.percent / 100} />
            <Text modifiers={[font({ textStyle: 'caption2' })]}>{`${b.listening ? props.listen : props.read} ${b.percent}%`}</Text>
          </HStack>
        </VStack>
      ))}
      <Spacer />
    </VStack>
  )
}

const widget = createWidget<ContinueProps>('Continue', ContinueLayout, { items: [], empty: '', listen: '', read: '' })

export function updateContinueWidget(items: ContinueItem[]): void {
  try {
    widget.updateSnapshot({ items: items.slice(0, 5), empty: t('widget.empty'), listen: t('widget.listen'), read: t('widget.read') })
  } catch {
    // A build without the widget extension: nothing to update.
  }
}

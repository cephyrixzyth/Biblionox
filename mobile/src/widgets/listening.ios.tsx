import { HStack, Image, ProgressView, Text, VStack } from '@expo/ui/swift-ui'
import { font, foregroundStyle, lineLimit, padding } from '@expo/ui/swift-ui/modifiers'
import { createLiveActivity, type LiveActivity } from 'expo-widgets'
import type { ListeningProps } from './types'

/** The Lock Screen banner and Dynamic Island while an audiobook plays. */
function ListeningLayout(p: ListeningProps) {
  'widget'
  const left = Math.max(0, p.duration - p.position)
  const hours = Math.floor(left / 3600)
  const minutes = Math.floor((left % 3600) / 60)
  const remaining = hours ? `${hours}h ${minutes}m` : `${minutes}m`
  const fraction = p.duration > 0 ? Math.min(1, p.position / p.duration) : 0
  const icon = p.playing ? 'headphones' : 'pause.fill'
  return {
    banner: (
      <VStack alignment="leading" spacing={6} modifiers={[padding({ all: 14 })]}>
        <HStack spacing={8}>
          <Image systemName={icon} />
          <VStack alignment="leading" spacing={2}>
            <Text modifiers={[font({ textStyle: 'headline' }), lineLimit(1)]}>{p.title}</Text>
            <Text modifiers={[font({ textStyle: 'caption' }), foregroundStyle({ type: 'hierarchical', style: 'secondary' }), lineLimit(1)]}>{p.chapter || p.author}</Text>
          </VStack>
        </HStack>
        <HStack spacing={8}>
          <ProgressView value={fraction} />
          <Text modifiers={[font({ textStyle: 'caption2' })]}>{remaining}</Text>
        </HStack>
      </VStack>
    ),
    compactLeading: <Image systemName={icon} />,
    compactTrailing: <Text modifiers={[font({ textStyle: 'caption2' })]}>{remaining}</Text>,
    minimal: <Image systemName={icon} />,
    expandedLeading: <Image systemName={icon} />,
    expandedCenter: (
      <Text modifiers={[font({ textStyle: 'headline' }), lineLimit(1)]}>{p.title}</Text>
    ),
    expandedTrailing: <Text modifiers={[font({ textStyle: 'caption' })]}>{remaining}</Text>,
    expandedBottom: (
      <VStack alignment="leading" spacing={4}>
        <Text modifiers={[font({ textStyle: 'caption' }), lineLimit(1)]}>{p.chapter || p.author}</Text>
        <ProgressView value={fraction} />
      </VStack>
    )
  }
}

const factory = createLiveActivity<ListeningProps>('Listening', ListeningLayout)
let current: LiveActivity<ListeningProps> | null = null
let lastKey = ''

/**
 * Starts, updates or ends the Live Activity. Updates are kept to a change of book, chapter,
 * play state or a whole minute, as the system limits how often an activity may change.
 */
export function showListening(props: ListeningProps | null): void {
  try {
    if (!props) {
      void current?.end('default')
      current = null
      lastKey = ''
      return
    }
    const key = `${props.title}|${props.chapter}|${props.playing}|${Math.floor(props.position / 60)}`
    if (key === lastKey) return
    lastKey = key
    current ??= factory.getInstances()[0] ?? null
    if (current) void current.update(props).catch(() => undefined)
    else current = factory.start(props, 'biblionox://player')
  } catch {
    // Live Activities switched off by the user, or a build without the widget extension.
    current = null
  }
}

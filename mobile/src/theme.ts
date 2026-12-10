import { color, radius, space, typeScale } from '@biblionox/ui'
import { useColorScheme } from 'react-native'

export type Palette = (typeof color)[keyof typeof color]

/** Colours for the current system appearance. */
export function usePalette(): Palette {
  return useColorScheme() === 'dark' ? color.dark : color.light
}

export { radius, space, typeScale }

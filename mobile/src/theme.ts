import { radius, space, typeScale } from '@biblionox/ui'
import { Platform, useColorScheme } from 'react-native'
import { paletteOf, useLook, type Palette } from './look'

export type { Palette }

/** Colours of the theme picked on this phone, or for the phone's own light or dark setting. */
export function usePalette(): Palette {
  return paletteOf(useLook(), useColorScheme() === 'dark')
}

/** Titles are set in the phone's own book face. */
export const serif = Platform.select({ ios: 'Georgia', default: 'serif' })

export { radius, space, typeScale }

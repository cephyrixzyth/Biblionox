import { color } from '@biblionox/ui'
import type { ReactNode } from 'react'
import { Pressable, ScrollView, Switch, Text, View } from 'react-native'
import { canBuzz, setBuzz, useBuzz } from '../src/buzz'
import { t, type StringKey } from '../src/i18n'
import { ACCENTS, paletteOf, setLook, THEMES, useLook } from '../src/look'
import { radius, space, typeScale, usePalette } from '../src/theme'
import { Body, Button, Heading } from '../src/ui'

function Choice({ on, label, onPress, testID, children }: { on: boolean; label: string; onPress: () => void; testID: string; children: ReactNode }) {
  const p = usePalette()
  return (
    <Pressable
      testID={testID}
      accessibilityRole="radio"
      accessibilityState={{ checked: on }}
      accessibilityLabel={label}
      onPress={onPress}
      style={{ flexDirection: 'row', alignItems: 'center', gap: space[3], minHeight: 52, padding: space[2], borderRadius: radius.md, borderWidth: 1, borderColor: on ? p.accent : 'transparent', backgroundColor: on ? p.surface : 'transparent' }}
    >
      {children}
      <Text style={{ flex: 1, color: p.text, fontSize: typeScale.md, fontWeight: on ? '600' : '400' }}>{label}</Text>
    </Pressable>
  )
}

/** A theme as a few book spines in its colours. */
function Spines({ colours: c }: { colours: { bg: string; surface: string; text: string; muted: string; accent: string } }) {
  const p = usePalette()
  return (
    <View style={{ width: 56, height: 36, borderRadius: radius.sm, borderWidth: 1, borderColor: p.muted + '60', backgroundColor: c.bg, flexDirection: 'row', alignItems: 'flex-end', justifyContent: 'center', gap: 2, overflow: 'hidden' }}>
      {[
        [c.accent, 24],
        [c.surface, 28],
        [c.muted, 20],
        [c.text, 26],
        [c.accent, 17]
      ].map(([fill, height], i) => (
        <View key={i} style={{ width: i === 3 ? 4 : 7, height: height as number, backgroundColor: fill as string }} />
      ))}
    </View>
  )
}

export default function LookScreen() {
  const p = usePalette()
  const look = useLook()
  const buzzing = useBuzz()
  const dot = (fill: string) => <View style={{ width: 28, height: 28, borderRadius: radius.full, backgroundColor: fill }} />
  return (
    <ScrollView contentContainerStyle={{ padding: space[4], gap: space[1] }}>
      <Body muted>{t('look.intro')}</Body>
      <Heading>{t('look.theme')}</Heading>
      <View accessibilityRole="radiogroup" accessibilityLabel={t('look.theme')}>
        <Choice testID="theme-system" on={look.theme === 'system'} label={t('look.system')} onPress={() => setLook({ theme: 'system' })}>
          <Spines colours={{ ...color.light, bg: color.dark.surface }} />
        </Choice>
        {THEMES.map((id) => (
          <Choice key={id} testID={`theme-${id}`} on={look.theme === id} label={t(`theme.${id}` as StringKey)} onPress={() => setLook({ theme: id })}>
            <Spines colours={color[id]} />
          </Choice>
        ))}
      </View>
      <Heading>{t('look.accent')}</Heading>
      <Body muted>{t('look.accentHelp')}</Body>
      <View accessibilityRole="radiogroup" accessibilityLabel={t('look.accent')}>
        <Choice testID="accent-theme" on={!look.accent} label={t('look.accentTheme')} onPress={() => setLook({ accent: null })}>
          {dot(paletteOf({ ...look, accent: null }, p.bg === color.dark.bg).accent)}
        </Choice>
        {Object.entries(ACCENTS).map(([id, hex]) => (
          <Choice key={id} testID={`accent-${id}`} on={look.accent === hex} label={t(`accent.${id}` as StringKey)} onPress={() => setLook({ accent: hex })}>
            {dot(paletteOf({ ...look, accent: hex }, p.bg === color.dark.bg).accent)}
          </Choice>
        ))}
      </View>
      <Heading>{t('look.covers')}</Heading>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: space[3], minHeight: 52 }}>
        <Text style={{ flex: 1, color: p.text, fontSize: typeScale.md }}>{t('look.titles')}</Text>
        <Switch testID="look-titles" accessibilityLabel={t('look.titles')} value={look.titles} onValueChange={(titles) => setLook({ titles })} trackColor={{ true: p.accent }} />
      </View>
      {canBuzz() ? (
        <>
          <Heading>{t('look.touch')}</Heading>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: space[3], minHeight: 52 }}>
            <Text style={{ flex: 1, color: p.text, fontSize: typeScale.md }}>{t('look.buzz')}</Text>
            <Switch testID="look-buzz" accessibilityLabel={t('look.buzz')} value={buzzing} onValueChange={setBuzz} trackColor={{ true: p.accent }} />
          </View>
        </>
      ) : null}
      <Button testID="look-reset" kind="secondary" label={t('look.reset')} onPress={() => setLook({ theme: 'system', accent: null, titles: true })} />
    </ScrollView>
  )
}

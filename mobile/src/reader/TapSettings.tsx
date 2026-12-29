import { TAP_ACTIONS, TAP_LAYOUTS, tapLayoutOf, type TapLayout, type TapMap } from '@biblionox/api-client'
import { Pressable, Text, View } from 'react-native'
import { t, type StringKey } from '../i18n'
import { radius, space, typeScale, usePalette } from '../theme'

/** What a tap on each part of the page does: a ready layout, or each part by itself. */
export function TapSettings({ taps, onChange }: { taps: TapMap; onChange: (taps: TapMap) => void }) {
  const p = usePalette()
  const layout = tapLayoutOf(taps)
  return (
    <View style={{ gap: space[2] }}>
      <Text accessibilityRole="header" style={{ color: p.text, fontSize: typeScale.md, fontWeight: '700' }}>
        {t('taps.title')}
      </Text>
      <View accessibilityRole="radiogroup">
        {(Object.keys(TAP_LAYOUTS) as TapLayout[]).map((k) => (
          <Pressable key={k} accessibilityRole="radio" accessibilityState={{ checked: layout === k }} onPress={() => onChange([...TAP_LAYOUTS[k]])} style={{ minHeight: 44, justifyContent: 'center' }}>
            <Text style={{ color: layout === k ? p.accent : p.text, fontSize: typeScale.md, fontWeight: layout === k ? '700' : '400' }}>{t(`taps.${k}` as StringKey)}</Text>
          </Pressable>
        ))}
        {layout === 'own' ? <Text style={{ color: p.accent, fontSize: typeScale.md, fontWeight: '700' }}>{t('taps.own')}</Text> : null}
      </View>
      <Text style={{ color: p.muted, fontSize: typeScale.sm }}>{t('taps.help')}</Text>
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', width: 264 }}>
        {taps.map((a, i) => {
          const action = t(`taps.action.${a}` as StringKey)
          return (
            <Pressable
              key={i}
              accessibilityRole="button"
              accessibilityLabel={t('taps.part', { part: t(`taps.part.${i}` as StringKey), action })}
              onPress={() => onChange(taps.map((old, at) => (at === i ? TAP_ACTIONS[(TAP_ACTIONS.indexOf(old) + 1) % TAP_ACTIONS.length] : old)))}
              style={{ width: 84, height: 56, margin: 2, alignItems: 'center', justifyContent: 'center', borderWidth: 1, borderColor: p.muted, borderRadius: radius.md }}
            >
              <Text style={{ color: a === 'none' ? p.muted : p.text, fontSize: typeScale.sm }}>{action}</Text>
            </Pressable>
          )
        })}
      </View>
    </View>
  )
}

import type { ComponentRef, ReactNode, Ref } from 'react'
import { ActivityIndicator, Pressable, ScrollView, StyleSheet, Switch, Text, TextInput, View, type TextInputProps, type ViewStyle } from 'react-native'
import { t } from './i18n'
import { radius, serif, space, typeScale, usePalette } from './theme'

export function Title({ children }: { children: ReactNode }) {
  const p = usePalette()
  return (
    <Text accessibilityRole="header" style={[s.title, { color: p.text }]}>
      {children}
    </Text>
  )
}

export function Heading({ children }: { children: ReactNode }) {
  const p = usePalette()
  return (
    <Text accessibilityRole="header" style={[s.heading, { color: p.text }]}>
      {children}
    </Text>
  )
}

export function Body({ children, muted, testID }: { children: ReactNode; muted?: boolean; testID?: string }) {
  const p = usePalette()
  return (
    <Text testID={testID} style={[s.body, { color: muted ? p.muted : p.text }]}>
      {children}
    </Text>
  )
}

export function Button({
  label,
  hint,
  onPress,
  kind = 'primary',
  disabled,
  busy,
  selected,
  testID,
  style
}: {
  label: string
  /** Read out instead of the label, for a button that repeats in a list. */
  hint?: string
  onPress: () => void
  /** `danger` is for what can't be undone. */
  kind?: 'primary' | 'secondary' | 'danger'
  disabled?: boolean
  busy?: boolean
  /** For one of several: read out as chosen or not. */
  selected?: boolean
  testID?: string
  style?: ViewStyle
}) {
  const p = usePalette()
  const primary = kind === 'primary'
  const line = kind === 'danger' ? p.danger : p.accent
  return (
    <Pressable
      testID={testID}
      accessibilityRole="button"
      accessibilityState={{ disabled: !!disabled || !!busy, busy: !!busy, ...(selected === undefined ? null : { selected }) }}
      accessibilityLabel={hint ?? label}
      disabled={disabled || busy}
      onPress={onPress}
      style={({ pressed }) => [
        s.button,
        { backgroundColor: primary ? p.accent : 'transparent', borderColor: line, opacity: disabled ? 0.5 : pressed ? 0.8 : 1 },
        style
      ]}
    >
      {busy ? <ActivityIndicator color={primary ? p.accentText : line} /> : <Text style={[s.buttonText, { color: primary ? p.accentText : line }]}>{label}</Text>}
    </Pressable>
  )
}

export function Field(props: TextInputProps & { label: string; ref?: Ref<ComponentRef<typeof TextInput>> }) {
  const p = usePalette()
  const { label, style, ...rest } = props
  return (
    <View style={{ gap: space[1] }}>
      <Text style={[s.label, { color: p.muted }]}>{label}</Text>
      <TextInput
        accessibilityLabel={label}
        placeholderTextColor={p.muted}
        autoCorrect={false}
        {...rest}
        style={[s.input, { color: p.text, borderColor: p.muted, backgroundColor: p.surface }, style]}
      />
    </View>
  )
}

export function Notice({ message, kind = 'info', testID }: { message: string | null; kind?: 'info' | 'error'; testID?: string }) {
  const p = usePalette()
  if (!message) return null
  return (
    <View testID={testID} accessibilityLiveRegion="polite" style={[s.notice, { borderColor: kind === 'error' ? p.danger : p.accent, backgroundColor: p.surface }]}>
      <Text style={{ color: p.text, fontSize: typeScale.sm }}>{message}</Text>
    </View>
  )
}

export function ProgressBar({ value, testID }: { value: number; testID?: string }) {
  const p = usePalette()
  return (
    <View
      testID={testID}
      accessibilityRole="progressbar"
      accessibilityValue={{ min: 0, max: 100, now: Math.round(value * 100) }}
      style={[s.track, { backgroundColor: p.muted + '40' }]}
    >
      <View style={{ width: `${Math.max(0, Math.min(1, value)) * 100}%`, height: '100%', backgroundColor: p.accent, borderRadius: radius.full }} />
    </View>
  )
}

/** A cover stand-in: the title's initials on a colour picked from the title. */
export function Cover({ title, size = 56 }: { title: string; size?: number }) {
  const hues = ['#3E3A8C', '#2F6F6A', '#8C3A5B', '#7A5C1E', '#35577D', '#5B3A8C']
  const hue = hues[[...title].reduce((n, c) => n + c.charCodeAt(0), 0) % hues.length]
  const initials = title
    .split(/\s+/)
    .filter((w) => /\p{L}/u.test(w[0] ?? ''))
    .slice(0, 2)
    .map((w) => w[0].toUpperCase())
    .join('')
  return (
    <View accessible={false} style={{ width: size, height: size * 1.4, borderRadius: radius.sm, backgroundColor: hue, alignItems: 'center', justifyContent: 'center' }}>
      <Text style={{ color: '#fff', fontWeight: '700', fontSize: size / 2.6 }}>{initials}</Text>
    </View>
  )
}

/** One of several, side by side: the parts of a screen, or which things a list shows. `scroll` keeps many on one line, after their name. */
export function Segments<T extends string>({ value, options, onChange, label, scroll, prefix = 'segment' }: { value: T; options: { id: T; label: string }[]; onChange: (id: T) => void; label: string; scroll?: boolean; prefix?: string }) {
  const p = usePalette()
  const buttons = options.map((o) => (
    <Button key={o.id} testID={`${prefix}-${o.id}`} kind={value === o.id ? 'primary' : 'secondary'} selected={value === o.id} label={o.label} onPress={() => onChange(o.id)} />
  ))
  if (scroll)
    return (
      <ScrollView horizontal accessibilityLabel={label} showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: space[2], alignItems: 'center' }}>
        <Text style={[s.label, { color: p.muted }]}>{label}</Text>
        {buttons}
      </ScrollView>
    )
  return (
    <View accessibilityLabel={label} style={{ flexDirection: 'row', flexWrap: 'wrap', gap: space[2] }}>
      {buttons}
    </View>
  )
}

/** A setting that is on or off. */
export function Toggle({ label, value, onChange, disabled, testID }: { label: string; value: boolean; onChange: (v: boolean) => void; disabled?: boolean; testID?: string }) {
  const p = usePalette()
  return (
    <View style={s.toggle}>
      <Text style={{ flex: 1, color: p.text, fontSize: typeScale.md }}>{label}</Text>
      <Switch testID={testID} accessibilityLabel={label} value={value} disabled={disabled} onValueChange={onChange} trackColor={{ true: p.accent }} />
    </View>
  )
}

/** The top of a sheet that slides up: what it is, and the way out. A panel with a heading of its own passes none. */
export function SheetTop({ title, onClose }: { title: string | null; onClose: () => void }) {
  const p = usePalette()
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'flex-end', gap: space[3] }}>
      {title ? (
        <Text accessibilityRole="header" style={[s.heading, { flex: 1, marginTop: 0, color: p.text }]}>
          {title}
        </Text>
      ) : null}
      <Button kind="secondary" label={t('common.close')} onPress={onClose} />
    </View>
  )
}

export function Loading() {
  const p = usePalette()
  return (
    <View style={s.center}>
      <ActivityIndicator color={p.accent} accessibilityLabel={t('common.loading')} />
    </View>
  )
}

export const s = StyleSheet.create({
  title: { fontFamily: serif, fontSize: typeScale['2xl'], fontWeight: '700' },
  heading: { fontSize: typeScale.lg, fontWeight: '600', marginTop: space[4] },
  body: { fontSize: typeScale.md, lineHeight: 22 },
  label: { fontSize: typeScale.sm },
  input: { borderWidth: 1, borderRadius: radius.md, paddingHorizontal: space[3], paddingVertical: space[2], fontSize: typeScale.md, minHeight: 44 },
  button: { minHeight: 44, borderRadius: radius.md, borderWidth: 1, paddingHorizontal: space[4], alignItems: 'center', justifyContent: 'center' },
  buttonText: { fontSize: typeScale.md, fontWeight: '600' },
  toggle: { flexDirection: 'row', alignItems: 'center', gap: space[3], minHeight: 48 },
  notice: { borderLeftWidth: 4, borderRadius: radius.sm, padding: space[3] },
  track: { height: 4, borderRadius: radius.full, overflow: 'hidden' },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: space[5] }
})

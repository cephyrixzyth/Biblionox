import type { ComponentRef, ReactNode, Ref } from 'react'
import { ActivityIndicator, Pressable, StyleSheet, Text, TextInput, View, type TextInputProps, type ViewStyle } from 'react-native'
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
  testID,
  style
}: {
  label: string
  /** Read out instead of the label, for a button that repeats in a list. */
  hint?: string
  onPress: () => void
  kind?: 'primary' | 'secondary'
  disabled?: boolean
  busy?: boolean
  testID?: string
  style?: ViewStyle
}) {
  const p = usePalette()
  const primary = kind === 'primary'
  return (
    <Pressable
      testID={testID}
      accessibilityRole="button"
      accessibilityState={{ disabled: !!disabled || !!busy, busy: !!busy }}
      accessibilityLabel={hint ?? label}
      disabled={disabled || busy}
      onPress={onPress}
      style={({ pressed }) => [
        s.button,
        { backgroundColor: primary ? p.accent : 'transparent', borderColor: p.accent, opacity: disabled ? 0.5 : pressed ? 0.8 : 1 },
        style
      ]}
    >
      {busy ? <ActivityIndicator color={primary ? p.accentText : p.accent} /> : <Text style={[s.buttonText, { color: primary ? p.accentText : p.accent }]}>{label}</Text>}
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

/** Two or three choices side by side, one of them chosen. */
export function Segments<T extends string>({ value, options, onChange, label }: { value: T; options: { id: T; label: string }[]; onChange: (id: T) => void; label: string }) {
  return (
    <View accessibilityRole="tablist" accessibilityLabel={label} style={{ flexDirection: 'row', flexWrap: 'wrap', gap: space[2] }}>
      {options.map((o) => (
        <Button key={o.id} testID={`segment-${o.id}`} kind={value === o.id ? 'primary' : 'secondary'} label={o.label} onPress={() => onChange(o.id)} />
      ))}
    </View>
  )
}

export function Loading() {
  const p = usePalette()
  return (
    <View style={s.center}>
      <ActivityIndicator color={p.accent} accessibilityLabel="Loading" />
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
  notice: { borderLeftWidth: 4, borderRadius: radius.sm, padding: space[3] },
  track: { height: 4, borderRadius: radius.full, overflow: 'hidden' },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: space[5] }
})

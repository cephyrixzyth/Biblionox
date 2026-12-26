/**
 * Design tokens shared by web and mobile. Until a person picks
 * one, the apps follow the system with `light` and `dark`. Text and accent keep at least 4.5:1 on both `bg` and
 * `surface` (checked in web/test/theme.test.ts).
 */
export const color = {
  light: { bg: '#F7F4EE', surface: '#FFFFFF', text: '#1B1A22', muted: '#5D5A6B', accent: '#3E3A8C', accentText: '#FFFFFF', danger: '#B42318' },
  dark: { bg: '#12111A', surface: '#1C1B26', text: '#ECEAF4', muted: '#A19EB3', accent: '#9C95F0', accentText: '#12111A', danger: '#FF9B8F' },
  black: { bg: '#000000', surface: '#0B0B10', text: '#E6E4EE', muted: '#8E8BA0', accent: '#9C95F0', accentText: '#000000', danger: '#FF9B8F' },
  'green-lamp': { bg: '#0D1511', surface: '#17221C', text: '#F2F3E9', muted: '#AEBBAA', accent: '#DDB85F', accentText: '#1C1505', danger: '#FF9B8F' },
  'tape-room': { bg: '#1D1C1A', surface: '#292824', text: '#FCF6EA', muted: '#C7C2B7', accent: '#FF9A63', accentText: '#1D130D', danger: '#FFA59A' },
  aurora: { bg: '#0B0D14', surface: '#141821', text: '#F1F5F9', muted: '#A3AEBF', accent: '#2FD980', accentText: '#04140A', danger: '#FF9B8F' },
  'listening-room': { bg: '#0D1424', surface: '#17243A', text: '#EFF4FF', muted: '#BAC9E5', accent: '#9FC7FF', accentText: '#0D1424', danger: '#FFA59A' },
  parchment: { bg: '#EFE5D2', surface: '#FBF6EA', text: '#2D2318', muted: '#62523F', accent: '#83391C', accentText: '#FFFFFF', danger: '#9C1F14' },
  sage: { bg: '#E9EEE4', surface: '#F8FAF5', text: '#1D261D', muted: '#4F5F4F', accent: '#2C6140', accentText: '#FFFFFF', danger: '#A3231A' },
  harbour: { bg: '#E7EDF3', surface: '#F9FBFD', text: '#17212C', muted: '#4C5C6E', accent: '#1D5A8A', accentText: '#FFFFFF', danger: '#A3231A' },
  rosewater: { bg: '#F6E9EA', surface: '#FFF9F9', text: '#2E1B21', muted: '#6B4F58', accent: '#9A2F58', accentText: '#FFFFFF', danger: '#A3231A' },
  claret: { bg: '#1B0F13', surface: '#29181D', text: '#FBEFF0', muted: '#C9AFB3', accent: '#F08FA3', accentText: '#2A0A12', danger: '#FFB08A' }
} as const
export type Theme = keyof typeof color

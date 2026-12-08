import en from './en.json'

export type StringKey = keyof typeof en
const catalogue: Record<StringKey, string> = en

/** Looks up a UI string; every visible string goes through here so translations can follow. */
export function t(key: StringKey, vars: Record<string, string> = {}): string {
  return catalogue[key].replace(/\{(\w+)\}/g, (_, name: string) => vars[name] ?? `{${name}}`)
}

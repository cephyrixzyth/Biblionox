import { useState } from 'react'
import { api } from '../tools/api'
import { useLoad } from '../tools/ui'
import { c, splitList } from './strings'
import type { GroupPrefs, LibraryRef, Monitor } from './types'

export interface FollowSettings {
  monitor: Monitor
  libraryId: string | null
  smartChecks: boolean
  groups: GroupPrefs
}

/** Scanlator preference fields; used per series and for every series. */
export function GroupFields({ value, onChange }: { value: GroupPrefs; onChange: (g: GroupPrefs) => void }) {
  const [prefer, setPrefer] = useState((value.prefer ?? []).join(', '))
  const [block, setBlock] = useState((value.block ?? []).join(', '))
  return (
    <>
      <label>
        {c('follow.prefer')}
        <input
          value={prefer}
          onChange={(e) => {
            setPrefer(e.target.value)
            onChange({ ...value, prefer: splitList(e.target.value) })
          }}
        />
      </label>
      <label>
        {c('follow.block')}
        <input
          value={block}
          onChange={(e) => {
            setBlock(e.target.value)
            onChange({ ...value, block: splitList(e.target.value) })
          }}
        />
      </label>
      <label>
        {c('follow.patience')}
        <input type="number" min={0} max={60} value={value.patienceDays ?? 0} onChange={(e) => onChange({ ...value, patienceDays: Number(e.target.value) })} />
      </label>
    </>
  )
}

/** What to download for a followed series, where to put it, and whose releases to take. */
export function FollowFields({ value, onChange }: { value: FollowSettings; onChange: (v: FollowSettings) => void }) {
  const libs = useLoad(() => api<{ libraries: LibraryRef[] }>('/libraries'))
  const comicLibs = (libs.data?.libraries ?? []).filter((l) => l.type === 'comics' || l.type === 'manga')
  return (
    <div className="tools-grid">
      <label>
        {c('follow.monitor')}
        <select value={value.monitor} onChange={(e) => onChange({ ...value, monitor: e.target.value as Monitor })}>
          <option value="all">{c('follow.monitor.all')}</option>
          <option value="new">{c('follow.monitor.new')}</option>
          <option value="none">{c('follow.monitor.none')}</option>
        </select>
      </label>
      <label>
        {c('follow.library')}
        <select value={value.libraryId ?? ''} onChange={(e) => onChange({ ...value, libraryId: e.target.value || null })}>
          <option value="">{c('follow.libraryAuto')}</option>
          {comicLibs.map((l) => (
            <option key={l.id} value={l.id}>
              {l.name}
            </option>
          ))}
        </select>
      </label>
      <label className="tools-check">
        <input type="checkbox" checked={value.smartChecks} onChange={(e) => onChange({ ...value, smartChecks: e.target.checked })} />
        {c('follow.smart')}
      </label>
      <GroupFields value={value.groups} onChange={(groups) => onChange({ ...value, groups })} />
    </div>
  )
}

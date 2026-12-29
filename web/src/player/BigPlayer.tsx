import { useEffect, useRef } from 'react'
import { t } from '../i18n'
import { ls } from '../lib/listeningText'
import { useKeepAwake } from '../readers/keepAwake'
import { usePlayer } from './Player'
import { chapterAt, formatTime } from './timeline'
import './big-player.css'

/** Playing for a few seconds into a chapter, "previous" goes to its start first. */
const INTO = 3

/** A few large buttons over the whole screen, to use at a glance or without looking. */
export function BigPlayer({ onClose }: { onClose: () => void }) {
  const p = usePlayer()
  const box = useRef<HTMLDialogElement>(null)
  useKeepAwake(true)
  useEffect(() => {
    const el = box.current
    if (typeof el?.showModal === 'function') el.showModal()
    else el?.setAttribute('open', '')
  }, [])
  const s = p.session
  if (!s) return null
  const { chapters } = s.timeline
  const now = chapterAt(s.timeline, p.position)
  const previous = () => p.seek(p.position - chapters[now].start > INTO || now === 0 ? chapters[now].start : chapters[now - 1].start)
  return (
    <dialog
      ref={box}
      className="big-player"
      aria-label={ls('big')}
      onPointerDownCapture={p.wake}
      onCancel={(e) => {
        e.preventDefault()
        onClose()
      }}
    >
      <header>
        <div>
          <p className="big-title">{s.title}</p>
          <p>{chapters[now]?.title}</p>
          <p className="muted">
            {formatTime(p.position)} / {formatTime(p.duration)}
          </p>
        </div>
        <button type="button" onClick={onClose}>
          {ls('big.close')}
        </button>
      </header>
      <button type="button" className="big-play primary" onClick={p.toggle} aria-label={p.playing ? t('player.pause') : t('player.play')}>
        {p.playing ? '❚❚' : '▶'}
      </button>
      <div className="big-row">
        <button type="button" onClick={() => p.skip(-p.settings.skipBack)} aria-label={t('player.back', { seconds: String(p.settings.skipBack) })}>
          ↺{p.settings.skipBack}
        </button>
        <button type="button" onClick={() => p.skip(p.settings.skipForward)} aria-label={t('player.forward', { seconds: String(p.settings.skipForward) })}>
          {p.settings.skipForward}↻
        </button>
      </div>
      {chapters.length > 1 && (
        <div className="big-row">
          <button type="button" onClick={previous} aria-label={ls('chapter.previous')}>
            ⏮
          </button>
          <button type="button" disabled={now >= chapters.length - 1} onClick={() => p.seek(chapters[now + 1].start)} aria-label={ls('chapter.next')}>
            ⏭
          </button>
        </div>
      )}
    </dialog>
  )
}

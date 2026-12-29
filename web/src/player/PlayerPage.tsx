import { LayoutGrid } from 'lucide-react'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Cover } from '../components/WorkCard'
import { useApp } from '../context'
import { t } from '../i18n'
import { useCoverColour } from '../lib/coverColour'
import { ls } from '../lib/listeningText'
import { Board, type PanelDef } from '../panels/Board'
import { p as text } from '../panels/text'
import { GuidePanel } from '../readers/GuidePanel'
import { readingFeatures } from '../readers/LookupPanel'
import { href } from '../router'
import { BookmarksPanel, NextOffer, QueuePanel, SettingsPanel, SleepPanel, TranscriptPanel, Transport, usePlayer } from './Player'
import { BigPlayer } from './BigPlayer'
import { OtherPlayers } from './OtherPlayers'
import { TogetherPanel } from './Together'
import { chapterAt, formatTime } from './timeline'

function Chapters() {
  const p = usePlayer()
  const { chapters } = p.session!.timeline
  const now = chapterAt(p.session!.timeline, p.position)
  return (
    <ol className="plain player-chapters">
      {chapters.map((c, i) => (
        <li key={i}>
          <button type="button" className="link" aria-current={i === now ? 'true' : undefined} onClick={() => p.seek(c.start)}>
            <span>{c.title}</span>
            <span className="muted">{formatTime(c.start)}</span>
          </button>
        </li>
      ))}
    </ol>
  )
}

/** The player with room to spread out: what is playing, and every list and setting as a panel. */
export function PlayerPage() {
  const p = usePlayer()
  const { client } = useApp()
  const colours = useCoverColour(p.session?.work)
  const [arranging, setArranging] = useState(false)
  const [big, setBig] = useState(false)
  const [hasGuide, setHasGuide] = useState(false)
  useEffect(() => void readingFeatures(client).then((f) => setHasGuide(!!f?.guide)), [client])
  const position = useRef(p.position)
  position.current = p.position
  const guidePlace = useCallback(() => ({ position: position.current }), [])
  const presets = useMemo(
    () => [
      { name: text('preset.listening'), layout: { hidden: ['queue', 'bookmarks', 'guide', 'settings'], width: { chapters: 6 as const, transcript: 6 as const, sleep: 6 as const } } },
      { name: text('preset.study'), layout: { order: ['bookmarks', 'transcript', 'chapters', 'guide', 'queue', 'sleep', 'settings'], hidden: ['queue', 'sleep', 'settings'] } }
    ],
    []
  )
  const s = p.session
  if (!s)
    return (
      <>
        <h1>{text('player.page')}</h1>
        <p>{text('player.nothing')}</p>
        <p>
          <a className="button primary" href={href.library()}>
            {text('player.choose')}
          </a>
        </p>
        <OtherPlayers />
      </>
    )
  const heading = (title: string, body: React.ReactNode, own: boolean) => (
    <section className="player-panel" aria-label={title}>
      {!own && <h2>{title}</h2>}
      <div className="panel-scroll">{body}</div>
    </section>
  )
  // A panel with a heading of its own isn't given another.
  const def = (id: string, title: string, body: React.ReactNode | null, own = false): PanelDef => ({ id, title, width: 3, content: body == null ? null : heading(title, body, own) })
  const panels = [
    def('chapters', text('player.chapters'), s.timeline.chapters.length ? <Chapters /> : null),
    def('queue', t('player.upNext'), <QueuePanel />),
    def('bookmarks', t('player.bookmarks'), s.work ? <BookmarksPanel key={s.work.id} /> : null),
    def('transcript', t('player.transcript'), s.episode?.transcriptUrl ? <TranscriptPanel key={s.episode.id} episodeId={s.episode.id} /> : null),
    def('guide', t('guide.title'), hasGuide && s.work && s.holdingId ? <GuidePanel key={s.holdingId} source={{ holdingId: s.holdingId, place: guidePlace }} placeKey={String(Math.floor(p.position / 60))} /> : null, true),
    def('together', ls('together'), s.holdingId ? <TogetherPanel /> : null),
    def('sleep', t('player.sleep'), <SleepPanel onDone={() => undefined} />),
    def('settings', t('player.settings'), <SettingsPanel />)
  ]
  return (
    // Touching anything here, in a panel's own window too, ends a sleep timer's fade as it does in the bar.
    <div style={colours} onPointerDownCapture={p.wake} onKeyDownCapture={p.wake}>
      <section className="now-playing" aria-label={t('player.title')}>
        {s.work && <Cover work={s.work} size="md" />}
        <div>
          <p className="muted">{text('player.page')}</p>
          <h1>{s.title}</h1>
          {s.subtitle && <p>{s.subtitle}</p>}
          {p.playError && (
            <p className="error" role="alert">
              {t('player.cantPlay')}
            </p>
          )}
          <div className="now-transport">
            <Transport />
          </div>
          <NextOffer />
          <div className="actions">
            <a className="button" href={s.link}>
              {text(s.work ? 'player.book' : 'player.show')}
            </a>
            <button type="button" className="with-icon" aria-expanded={arranging} onClick={() => setArranging((a) => !a)}>
              <LayoutGrid size={16} aria-hidden="true" /> {text('arrange')}
            </button>
            <button type="button" onClick={() => setBig(true)}>
              {ls('big')}
            </button>
          </div>
        </div>
      </section>
      {big && <BigPlayer onClose={() => setBig(false)} />}
      <OtherPlayers />
      <Board screen="player" panels={panels} presets={presets} arranging={arranging} onArrange={setArranging} />
    </div>
  )
}

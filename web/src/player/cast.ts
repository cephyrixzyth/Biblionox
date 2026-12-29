import { useCallback, useEffect, useState, type RefObject } from 'react'

export interface Cast {
  /** A speaker or TV this browser can send the sound to was found, or it can't say until asked. */
  available: boolean
  connected: boolean
  /** Opens the browser's own list of devices. */
  choose: () => Promise<void>
}

/** Sending what plays to a speaker or a TV, by the browser's own means (Chromecast, AirPlay). */
export function useCast(ref: RefObject<HTMLAudioElement | null>, playing: boolean): Cast {
  const [available, setAvailable] = useState(false)
  const [connected, setConnected] = useState(false)
  useEffect(() => {
    const remote = ref.current?.remote
    // Asked only once something plays: before that there is nothing to look for a device for.
    if (!remote || !playing) return
    let live = true
    let watch: number | null = null
    const say = () => live && setConnected(remote.state === 'connected')
    say()
    for (const e of ['connect', 'disconnect', 'connecting']) remote.addEventListener(e, say)
    remote.watchAvailability((yes) => live && setAvailable(yes)).then(
      (id) => (live ? (watch = id) : void remote.cancelWatchAvailability(id).catch(() => undefined)),
      // Some browsers won't look in the background, but still list devices when asked.
      (err: Error) => live && setAvailable(err.name === 'NotSupportedError')
    )
    return () => {
      live = false
      for (const e of ['connect', 'disconnect', 'connecting']) remote.removeEventListener(e, say)
      if (watch !== null) void remote.cancelWatchAvailability(watch).catch(() => undefined)
    }
  }, [ref, playing])
  const choose = useCallback(async () => {
    try {
      await ref.current?.remote.prompt()
    } catch (err) {
      // Closing the list without picking one is no error.
      if (!['NotAllowedError', 'AbortError'].includes((err as Error).name)) throw err
    }
  }, [ref])
  return { available, connected, choose }
}

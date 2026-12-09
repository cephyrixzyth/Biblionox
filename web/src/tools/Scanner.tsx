import { useEffect, useRef, useState } from 'react'
import { s } from './strings'

interface DetectedBarcode {
  rawValue: string
}
interface BarcodeDetectorLike {
  detect(source: HTMLVideoElement): Promise<DetectedBarcode[]>
}
declare global {
  interface Window {
    BarcodeDetector?: new (options: { formats: string[] }) => BarcodeDetectorLike
  }
}

const FORMATS = ['ean_13', 'ean_8', 'upc_a', 'upc_e', 'code_128', 'qr_code']

/**
 * Reads a barcode three ways: the camera (the browser's own detector, or a bundled decoder where
 * there is none), a USB or Bluetooth scanner (they type the code and press Enter), or typing.
 */
export function Scanner({ onCode, busy }: { onCode: (code: string) => void; busy?: boolean }) {
  const [text, setText] = useState('')
  const [camera, setCamera] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const video = useRef<HTMLVideoElement>(null)
  const last = useRef<{ code: string; at: number } | null>(null)

  const found = (code: string) => {
    // Cameras see the same code many times a second; take it once.
    const now = Date.now()
    if (last.current && last.current.code === code && now - last.current.at < 3000) return
    last.current = { code, at: now }
    setCamera(false)
    onCode(code)
  }

  useEffect(() => {
    if (!camera || !video.current) return
    let stop = () => {}
    let cancelled = false
    const el = video.current
    ;(async () => {
      try {
        if (window.BarcodeDetector) {
          const stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' } })
          if (cancelled) return stream.getTracks().forEach((t) => t.stop())
          el.srcObject = stream
          await el.play()
          const detector = new window.BarcodeDetector({ formats: FORMATS })
          let timer = 0
          const tick = async () => {
            if (cancelled) return
            try {
              const codes = await detector.detect(el)
              if (codes[0]?.rawValue) return found(codes[0].rawValue)
            } catch {
              // A frame that can't be read is normal; try the next one.
            }
            timer = window.setTimeout(tick, 200)
          }
          void tick()
          stop = () => {
            clearTimeout(timer)
            stream.getTracks().forEach((t) => t.stop())
          }
        } else {
          const { BrowserMultiFormatReader } = await import('@zxing/browser')
          const reader = new BrowserMultiFormatReader()
          const controls = await reader.decodeFromVideoDevice(undefined, el, (result) => {
            if (result) found(result.getText())
          })
          if (cancelled) return controls.stop()
          stop = () => controls.stop()
        }
      } catch (e) {
        setError((e as Error).message)
        setCamera(false)
      }
    })()
    return () => {
      cancelled = true
      stop()
    }
    // found and onCode are stable enough for one camera session.
  }, [camera])

  return (
    <div className="tools-scanner">
      <form
        onSubmit={(e) => {
          e.preventDefault()
          if (text.trim()) onCode(text.trim())
          setText('')
        }}
      >
        <label>
          {s('physical.scan')}
          <input value={text} onChange={(e) => setText(e.target.value)} inputMode="numeric" autoComplete="off" autoFocus aria-describedby="scan-help" />
        </label>
        <button type="submit" disabled={busy}>
          {s('physical.lookup')}
        </button>
        <button type="button" onClick={() => (setError(null), setCamera((c) => !c))}>
          {camera ? s('physical.stopCamera') : s('physical.camera')}
        </button>
      </form>
      <p id="scan-help" className="tools-help">
        {s('physical.scanHelp')}
      </p>
      {error && <p role="alert">{s('physical.cameraFailed', { error })}</p>}
      {camera && <video ref={video} className="tools-video" muted playsInline aria-label={s('physical.camera')} />}
    </div>
  )
}

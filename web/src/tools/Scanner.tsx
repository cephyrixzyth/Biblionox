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
export function Scanner({ onCode, busy, continuous, forget }: { onCode: (code: string) => void; busy?: boolean; continuous?: boolean; forget?: number }) {
  const [text, setText] = useState('')
  const [camera, setCamera] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const video = useRef<HTMLVideoElement>(null)
  const last = useRef<{ code: string; at: number } | null>(null)

  // Changed after an undo, so the undone book can be scanned again.
  useEffect(() => {
    last.current = null
  }, [forget])
  // The camera loop is set up once a session, so it reaches the newest handler through a ref.
  const handler = useRef(onCode)
  handler.current = onCode

  const found = (code: string) => {
    // Cameras see the same code many times a second; take it once. Scanning many in a row, the
    // same barcode twice running counts once however long it is held up.
    const now = Date.now()
    if (last.current && last.current.code === code && (continuous || now - last.current.at < 3000)) return
    last.current = { code, at: now }
    if (continuous) navigator.vibrate?.(80)
    else setCamera(false)
    handler.current(code)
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
              if (codes[0]?.rawValue) {
                found(codes[0].rawValue)
                if (!continuous) return
              }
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
    // found reaches the newest handler itself.
  }, [camera])

  return (
    <div className="tools-scanner">
      <form
        onSubmit={(e) => {
          e.preventDefault()
          // A USB scanner types into the same box, so a repeat counts once here too.
          const code = text.trim()
          if (code && !(continuous && last.current?.code === code)) {
            last.current = { code, at: Date.now() }
            onCode(code)
          }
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

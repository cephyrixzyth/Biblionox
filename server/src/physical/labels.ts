import QRCode from 'qrcode'

export interface LabelCopy {
  id: string
  title: string
  room?: string | null
  shelf?: string | null
  /** The number the book is shelved by, where it has one. */
  callNumber?: string | null
}

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!)

/** The text a copy's QR code holds: a link that opens the copy in the app. */
export const labelUrl = (baseUrl: string, holdingId: string) => `${baseUrl.replace(/\/$/, '')}/copy/${holdingId}`

/** An SVG QR code for one copy. */
export async function labelSvg(baseUrl: string, holdingId: string): Promise<string> {
  return QRCode.toString(labelUrl(baseUrl, holdingId), { type: 'svg', errorCorrectionLevel: 'M', margin: 1 })
}

/**
 * A printable page of labels: a grid sized for common 3 x 8 label sheets, each with the QR code,
 * the title and the shelf. Opens the print dialog when loaded.
 */
export async function labelSheet(baseUrl: string, copies: LabelCopy[], title = 'Labels'): Promise<string> {
  const cells = await Promise.all(
    copies.map(async (c) => {
      const svg = await labelSvg(baseUrl, c.id)
      const place = [c.room, c.shelf].filter(Boolean).join(' · ')
      return `<figure class="label">${svg}<figcaption><strong>${esc(c.title)}</strong>${c.callNumber ? `<b>${esc(c.callNumber)}</b>` : ''}${place ? `<span>${esc(place)}</span>` : ''}</figcaption></figure>`
    })
  )
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>${esc(title)}</title>
<style>
  @page { size: A4; margin: 10mm; }
  body { margin: 0; font: 9pt system-ui, sans-serif; color: #000; }
  .sheet { display: grid; grid-template-columns: repeat(3, 1fr); gap: 2mm; }
  .label { margin: 0; display: flex; gap: 2mm; align-items: center; height: 33mm; padding: 2mm; border: 0.2mm dashed #bbb; break-inside: avoid; }
  .label svg { width: 27mm; height: 27mm; flex: none; }
  figcaption { display: flex; flex-direction: column; gap: 1mm; overflow: hidden; }
  figcaption strong { display: -webkit-box; -webkit-line-clamp: 3; -webkit-box-orient: vertical; overflow: hidden; }
  @media print { .label { border-color: transparent; } }
</style>
</head>
<body>
<main class="sheet">
${cells.join('\n')}
</main>
</body>
</html>
`
}

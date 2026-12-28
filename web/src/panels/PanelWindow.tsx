import { useEffect, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'

/** Must be called straight from a click, or the browser blocks it. Null when it was blocked. */
export function openPanelWindow(id: string): Window | null {
  return window.open('', `biblionox-${id}`, 'popup,width=560,height=680')
}

/** Shows a panel in a window of its own. It is the same live panel, drawn elsewhere, in the same theme. */
export function PanelWindow({ win, title, onClosed, children }: { win: Window; title: string; onClosed: () => void; children: ReactNode }) {
  const [host, setHost] = useState<HTMLElement | null>(null)
  useEffect(() => {
    const doc = win.document
    doc.title = title
    doc.head.querySelectorAll('style, link').forEach((n) => n.remove())
    document.querySelectorAll('style, link[rel="stylesheet"]').forEach((n) => {
      const copy = doc.importNode(n, true) as HTMLLinkElement
      if (n instanceof HTMLLinkElement) copy.href = n.href
      doc.head.append(copy)
    })
    const root = document.documentElement
    const dress = () => {
      for (const { name } of [...doc.documentElement.attributes]) if (!root.hasAttribute(name)) doc.documentElement.removeAttribute(name)
      for (const { name, value } of [...root.attributes]) doc.documentElement.setAttribute(name, value)
    }
    dress()
    const theme = new MutationObserver(dress)
    theme.observe(root, { attributes: true })
    const main = doc.createElement('main')
    main.className = 'panel-window'
    doc.body.replaceChildren(main)
    setHost(main)
    // A link to another page of the app opens it in the main window.
    const follow = (e: MouseEvent) => {
      const link = (e.target as Element | null)?.closest?.('a[href]')
      const to = link?.getAttribute('href')
      if (!to?.startsWith('#')) return
      e.preventDefault()
      window.location.hash = to
      window.focus()
    }
    doc.addEventListener('click', follow)
    const watch = setInterval(() => win.closed && onClosed(), 400)
    const leave = () => win.close()
    window.addEventListener('pagehide', leave)
    return () => {
      clearInterval(watch)
      theme.disconnect()
      doc.removeEventListener('click', follow)
      window.removeEventListener('pagehide', leave)
    }
  }, [win])
  return host && createPortal(children, host)
}

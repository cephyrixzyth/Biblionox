const ALLOWED = new Set(['B', 'I', 'EM', 'STRONG', 'P', 'BR', 'OL', 'UL', 'LI', 'SPAN', 'DIV', 'SUP', 'SUB', 'SMALL', 'DL', 'DT', 'DD', 'BLOCKQUOTE', 'U', 'HR'])
const DROP = new Set(['SCRIPT', 'STYLE', 'IFRAME', 'OBJECT', 'EMBED', 'TEMPLATE', 'LINK', 'META', 'SVG', 'MATH', 'FORM', 'INPUT', 'BUTTON', 'TEXTAREA', 'SELECT'])

/**
 * Keeps only simple text markup from dictionary definitions: no attributes, links, scripts or
 * styles. Unknown tags are replaced by their text.
 */
export function cleanHtml(html: string): string {
  const doc = new DOMParser().parseFromString(`<body>${html}</body>`, 'text/html')
  const walk = (node: Element) => {
    for (const child of [...node.children]) {
      if (DROP.has(child.tagName)) {
        child.remove()
        continue
      }
      walk(child)
      if (!ALLOWED.has(child.tagName)) {
        child.replaceWith(...child.childNodes)
        continue
      }
      for (const a of [...child.attributes]) child.removeAttribute(a.name)
    }
  }
  walk(doc.body)
  return doc.body.innerHTML
}

/** Plain text of a definition, for saving with a word. */
export function htmlText(html: string): string {
  const doc = new DOMParser().parseFromString(`<body>${html.replace(/<(br|\/p|\/li|\/div|\/dd)\b[^>]*>/gi, '\n$&')}</body>`, 'text/html')
  return (doc.body.textContent ?? '')
    .split('\n')
    .map((l) => l.replace(/\s+/g, ' ').trim())
    .filter(Boolean)
    .join('\n')
}

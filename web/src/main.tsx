import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { App } from './App'
import { loadLocale, preferredLocale } from './i18n'
import '@fontsource/ibm-plex-sans/400.css'
import '@fontsource/ibm-plex-sans/500.css'
import '@fontsource/ibm-plex-sans/600.css'
import '@fontsource/ibm-plex-sans/700.css'
import '@fontsource-variable/literata'
import './styles.css'

// A scanned shelf label opens /copy/<id>; show that copy on the Physical page.
const label = /^\/copy\/([0-9a-f-]{36})\/?$/i.exec(window.location.pathname)
if (label) window.history.replaceState(null, '', `/#/physical/copy/${label[1]}`)

// Text is drawn in the chosen language from the first frame; English needs no download.
await loadLocale(preferredLocale()).catch(() => loadLocale('en'))

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>
)

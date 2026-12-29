import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { App } from './App'
import { takeShared } from './web/shared'
import { loadLocale, preferredLocale } from './i18n'
import { listenForOpened } from './lib/incoming'
import './fonts/fonts.css'
import './styles.css'
import './looks/index.css'

// A scanned shelf label opens /copy/<id>; show that copy on the Physical page.
const label = /^\/copy\/([0-9a-f-]{36})\/?$/i.exec(window.location.pathname)
if (label) window.history.replaceState(null, '', `/#/physical/copy/${label[1]}`)

// An address shared to the app opens the page that saves it.
takeShared()

// Text is drawn in the chosen language from the first frame; English needs no download.
await loadLocale(preferredLocale()).catch(() => loadLocale('en'))

listenForOpened()

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>
)

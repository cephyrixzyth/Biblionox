import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { App } from './App'
import './styles.css'

// A scanned shelf label opens /copy/<id>; show that copy on the Physical page.
const label = /^\/copy\/([0-9a-f-]{36})\/?$/i.exec(window.location.pathname)
if (label) window.history.replaceState(null, '', `/#/physical/copy/${label[1]}`)

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>
)

import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import App from './App'
// Fonts selbst gehostet (kein Google-Request, kein Render-Blocking, DSGVO).
import '@fontsource-variable/inter/wght.css'
import '@fontsource-variable/montserrat/wght.css'
import './index.css'

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
)

// Der Fragenkatalog (~1,3 MB) wird NICHT mehr global vorgeladen: Ein Gast,
// der per QR beitritt, soll nicht auf ihn warten. Vorgeladen wird erst nach
// dem Beitreten (RoomLobbyPage) bzw. von Seiten, die ihn wirklich brauchen
// (Solo, Review über `CatalogGate`).

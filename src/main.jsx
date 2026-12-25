import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
// First, so embed mode is set before anything renders.
import './data/embed.js'
import App from './App.jsx'

// The tab's own name, so the ERP's "Tracking" link can come back to this very tab instead of opening
// another one (client, 2026-12-24). A tab the ERP opened by name keeps its name.
try { if (!window.name) window.name = 'fleetmaxx' } catch { /* no window name in an odd embed */ }

createRoot(document.getElementById('root')).render(
  <StrictMode>
    <App />
  </StrictMode>,
)

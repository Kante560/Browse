import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { AccessGate } from './Access'
import { App } from './App'
import { TermsGate } from './Terms'
import './index.css'

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <TermsGate>
      <AccessGate>
        <App />
      </AccessGate>
    </TermsGate>
  </StrictMode>
)

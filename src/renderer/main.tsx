import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import '@piframe/ui/styles.css'
import './styles/styles.css'
import './styles/voice.css'
import { App } from './App'

const root = document.getElementById('root')
if (root) {
  createRoot(root).render(
    <StrictMode>
      <App />
    </StrictMode>
  )
}

import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import App from './App.jsx'
import { AuthProvider } from './context/AuthContext.jsx'
import { TradingProvider } from './context/TradingContext.jsx'

// Prevent mouse-wheel scrolling and ArrowUp/ArrowDown from rapidly changing numbers in any <input type="number">
if (typeof document !== 'undefined') {
  document.addEventListener(
    'wheel',
    (e) => {
      if (e.target instanceof HTMLInputElement && e.target.type === 'number') {
        e.target.blur();
      }
    },
    { capture: true, passive: true }
  );

  document.addEventListener(
    'keydown',
    (e) => {
      if (
        (e.key === 'ArrowUp' || e.key === 'ArrowDown') &&
        e.target instanceof HTMLInputElement &&
        e.target.type === 'number'
      ) {
        e.preventDefault();
      }
    },
    { capture: true }
  );
}

createRoot(document.getElementById('root')).render(
  <StrictMode>
    <AuthProvider>
      <TradingProvider>
        <App />
      </TradingProvider>
    </AuthProvider>
  </StrictMode>,
)

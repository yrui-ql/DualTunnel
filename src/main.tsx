import React from 'react';
import ReactDOM from 'react-dom/client';
import { App } from './App';
import './styles/tokens.css';

// Disable accidental browser zoom shortcuts to preserve crisp 368px control-center layout
window.addEventListener(
  'wheel',
  (e) => {
    if (e.ctrlKey || e.metaKey) e.preventDefault();
  },
  { passive: false },
);

const isMac = typeof navigator !== 'undefined' && /mac/i.test(navigator.platform);
document.documentElement.dataset.os = isMac ? 'macos' : 'windows';

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);

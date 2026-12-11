import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import App from './App';
import './styles/app.css';

// No context menu from the webview itself (keeps the app feeling native);
// text fields keep their own menu.
document.addEventListener('contextmenu', (e) => {
  const t = e.target as HTMLElement;
  if (!(t.isContentEditable || t.tagName === 'INPUT' || t.tagName === 'TEXTAREA'))
    e.preventDefault();
});

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);

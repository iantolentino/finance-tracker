import {StrictMode} from 'react';
import {createRoot} from 'react-dom/client';
import App from './App.tsx';
import { DialogHost } from './dialogs';
import './index.css';

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
    <DialogHost />
  </StrictMode>,
);

// Register the app-shell service worker for fast repeat loads and
// "Add to Home Screen" installability. Only in production - a service
// worker fighting Vite's dev-server HMR is a well-known headache.
// Remove the cache-busting ?v= left by Settings › Update to latest version.
if (new URLSearchParams(window.location.search).has('v')) {
  const clean = new URL(window.location.href);
  clean.searchParams.delete('v');
  window.history.replaceState(null, '', clean.toString());
}

if ('serviceWorker' in navigator && import.meta.env.PROD) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('/sw.js').catch((err) => {
      console.error('Service worker registration failed:', err);
    });
  });
}

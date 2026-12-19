import { createRoot } from 'react-dom/client';
import App from './App.tsx';
import {
  BeforeInstallPromptEvent,
  setDeferredInstallPrompt,
} from './hooks/usePwaInstall.ts';
import './index.css';

// Capture install prompt synchronously before React mounts so it is never missed during the 2.5s Splash Intro.
if (typeof window !== 'undefined') {
  window.addEventListener('beforeinstallprompt', (event) => {
    event.preventDefault();
    setDeferredInstallPrompt(event as BeforeInstallPromptEvent);
  });

  window.addEventListener('appinstalled', () => {
    setDeferredInstallPrompt(null);
  });

  // Register lightweight shell service worker strictly in secure production builds.
  if (
    'serviceWorker' in navigator &&
    window.isSecureContext &&
    import.meta.env.PROD
  ) {
    window.addEventListener('load', () => {
      navigator.serviceWorker.register('/sw.js', { scope: '/' }).catch(() => {
        // Silently ignore registration restrictions inside embedded preview iframes
      });
    });
  }
}

createRoot(document.getElementById('root')!).render(<App />);

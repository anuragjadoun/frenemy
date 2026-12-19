import { useCallback, useEffect, useState } from 'react';

export interface BeforeInstallPromptEvent extends Event {
  readonly platforms: string[];
  readonly userChoice: Promise<{
    outcome: 'accepted' | 'dismissed';
    platform: string;
  }>;
  prompt: () => Promise<void>;
}

type PromptListener = (event: BeforeInstallPromptEvent | null) => void;

// Shared module-level store populated synchronously in src/main.tsx
// so fast Android Chrome install events aren't missed during the 2.5s Splash Intro.
let savedDeferredPrompt: BeforeInstallPromptEvent | null = null;
const promptListeners = new Set<PromptListener>();

export function setDeferredInstallPrompt(
  event: BeforeInstallPromptEvent | null
): void {
  savedDeferredPrompt = event;
  promptListeners.forEach((listener) => listener(event));
}

export function getDeferredInstallPrompt(): BeforeInstallPromptEvent | null {
  return savedDeferredPrompt;
}

function detectStandalone(): boolean {
  if (typeof window === 'undefined') return false;
  const standaloneMedia =
    typeof window.matchMedia === 'function' &&
    (window.matchMedia('(display-mode: standalone)').matches ||
      window.matchMedia('(display-mode: fullscreen)').matches);
  const iosStandalone =
    (navigator as Navigator & { standalone?: boolean }).standalone === true;
  const androidAppReferrer =
    typeof document !== 'undefined' &&
    document.referrer.startsWith('android-app://');

  return Boolean(standaloneMedia || iosStandalone || androidAppReferrer);
}

function detectIOS(): boolean {
  if (typeof navigator === 'undefined') return false;
  const ua = navigator.userAgent.toLowerCase();
  const isClassicIOS = /iphone|ipad|ipod/.test(ua);
  // iPadOS 13+ reports Macintosh with touch points
  const isIPadOS =
    ua.includes('macintosh') &&
    typeof navigator.maxTouchPoints === 'number' &&
    navigator.maxTouchPoints > 1;
  return isClassicIOS || isIPadOS;
}

function detectInAppOrEmbedded(): boolean {
  if (typeof window === 'undefined') return false;
  let embedded = false;
  try {
    embedded = window.self !== window.top;
  } catch {
    embedded = true;
  }
  const ua = navigator.userAgent.toLowerCase();
  const inAppBrowser =
    /instagram|fban|fbav|whatsapp|snapchat|telegram|webview|\bwv\b/.test(ua);
  return embedded || inAppBrowser;
}

export interface PwaInstallState {
  canShowInstall: boolean;
  isInstalled: boolean;
  isIOS: boolean;
  isInAppOrEmbedded: boolean;
  hasNativePrompt: boolean;
  installedNote: string | null;
  triggerInstall: () => Promise<void>;
  showGuide: boolean;
  setShowGuide: (open: boolean) => void;
}

export function usePwaInstall(): PwaInstallState {
  const [deferredPrompt, setDeferredPrompt] =
    useState<BeforeInstallPromptEvent | null>(() => savedDeferredPrompt);
  const [isInstalled, setIsInstalled] = useState<boolean>(() => detectStandalone());
  const [showGuide, setShowGuide] = useState(false);
  const [installedNote, setInstalledNote] = useState<string | null>(null);

  const isIOS = detectIOS();
  const isInAppOrEmbedded = detectInAppOrEmbedded();

  useEffect(() => {
    const onPromptChange: PromptListener = (ev) => {
      setDeferredPrompt(ev);
    };
    promptListeners.add(onPromptChange);
    // Sync immediately in case prompt fired before mount
    setDeferredPrompt(savedDeferredPrompt);

    const handleInstalled = () => {
      setDeferredInstallPrompt(null);
      setIsInstalled(true);
      setShowGuide(false);
      setInstalledNote('Added to home screen');
    };

    const standaloneMq = window.matchMedia?.('(display-mode: standalone)');
    const fullscreenMq = window.matchMedia?.('(display-mode: fullscreen)');
    const handleDisplayChange = () => {
      if (detectStandalone()) {
        setIsInstalled(true);
        setShowGuide(false);
      }
    };

    window.addEventListener('appinstalled', handleInstalled);
    standaloneMq?.addEventListener?.('change', handleDisplayChange);
    fullscreenMq?.addEventListener?.('change', handleDisplayChange);

    return () => {
      promptListeners.delete(onPromptChange);
      window.removeEventListener('appinstalled', handleInstalled);
      standaloneMq?.removeEventListener?.('change', handleDisplayChange);
      fullscreenMq?.removeEventListener?.('change', handleDisplayChange);
    };
  }, []);

  const triggerInstall = useCallback(async () => {
    if (savedDeferredPrompt) {
      try {
        await savedDeferredPrompt.prompt();
        const choice = await savedDeferredPrompt.userChoice;
        setDeferredInstallPrompt(null);
        if (choice.outcome === 'accepted') {
          setInstalledNote('Added to home screen');
          setShowGuide(false);
        }
        return;
      } catch {
        setDeferredInstallPrompt(null);
      }
    }

    // Fallback: open crisp inline guide for iOS Safari, Android Chrome, or in-app/iframe browsers
    setShowGuide((prev) => !prev);
  }, []);

  return {
    canShowInstall: !isInstalled,
    isInstalled,
    isIOS,
    isInAppOrEmbedded,
    hasNativePrompt: Boolean(deferredPrompt),
    installedNote,
    triggerInstall,
    showGuide,
    setShowGuide,
  };
}

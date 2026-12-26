'use client';

/**
 * The bridge to the Rent Hatch Coach phone app, which shows this portal in a web view and adds
 * what a website cannot do: watching the warehouse zones while the app is closed.
 *
 * The app sets `window.RentHatchApp` before the page loads and listens for messages sent with
 * `window.ReactNativeWebView.postMessage`. It answers with `rh-app` events on window.
 */
export type AppInfo = {
  platform: 'ios' | 'android';
  version: string;
  /** The workspace this phone is paired with (null = not yet). */
  pairedSlug: string | null;
  /** Location access the coach gave the app. */
  permission: 'always' | 'foreground' | 'denied' | 'undetermined';
  label?: string | null;
};

export type ToApp =
  | { type: 'paired'; slug: string; token: string; deviceId: string; origin: string }
  | { type: 'refresh' }
  | { type: 'request-permission' }
  | { type: 'unpaired' };

type W = Window & { RentHatchApp?: AppInfo; ReactNativeWebView?: { postMessage: (s: string) => void } };

export function appInfo(): AppInfo | null {
  if (typeof window === 'undefined') return null;
  const a = (window as W).RentHatchApp;
  return a && (a.platform === 'ios' || a.platform === 'android') ? a : null;
}

export function toApp(msg: ToApp) {
  (window as W).ReactNativeWebView?.postMessage(JSON.stringify(msg));
}

/** Messages from the app (a clock event it sent, a permission change). Returns the unsubscribe. */
export function onAppMessage(fn: (detail: { type: string; [k: string]: unknown }) => void) {
  const h = (e: Event) => fn((e as CustomEvent).detail ?? {});
  window.addEventListener('rh-app', h);
  return () => window.removeEventListener('rh-app', h);
}

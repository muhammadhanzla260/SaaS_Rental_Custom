/**
 * Rent Hatch Coach: the coach portal (the same pages as the website) inside the app, plus what a
 * website cannot do: clocking in and out at the warehouse while the app is closed.
 *
 * Sign-in happens in the portal. Once signed in, the portal pairs this phone (a token kept in the
 * phone's secure storage) and the app starts watching the workspace's warehouse zones.
 */
import * as Device from 'expo-device';
import { StatusBar } from 'expo-status-bar';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Alert, AppState, BackHandler, Linking, Platform, Pressable, StyleSheet, Text, View } from 'react-native';
import { SafeAreaProvider, SafeAreaView } from 'react-native-safe-area-context';
import { WebView as RNWebView, type WebViewMessageEvent } from 'react-native-webview';
import type { AndroidWebViewProps, IOSWebViewProps } from 'react-native-webview/lib/WebViewTypes';
import { askForAlways, fetchConfig, flushQueue, locationPermission, stopGeofences, syncGeofences, type Permission } from './src/clock';
import { APP_ORIGIN, APP_URL, APP_VERSION } from './src/config';
import { clearPairing, getPairing, setPairing, type Pairing } from './src/store';

type FromPortal =
  | { type: 'paired'; slug: string; token: string; deviceId: string; origin: string }
  | { type: 'refresh' }
  | { type: 'request-permission' }
  | { type: 'unpaired' };

/** The methods this app calls on the web view. */
type WebViewHandle = { injectJavaScript: (js: string) => void; reload: () => void; goBack: () => void };
// The package types the props as iOS & Android & Windows, which TypeScript 6 collapses to never.
const WebView = RNWebView as unknown as React.ComponentType<IOSWebViewProps & AndroidWebViewProps & { ref?: React.Ref<WebViewHandle> }>;

const sameOrigin = (url: string) => { try { return new URL(url).origin === APP_ORIGIN; } catch { return false; } };

function appInfoScript(pairing: Pairing | null, permission: Permission) {
  const info = { platform: Platform.OS === 'ios' ? 'ios' : 'android', version: APP_VERSION, pairedSlug: pairing?.slug ?? null, permission, label: Device.modelName ?? null };
  return `window.RentHatchApp = ${JSON.stringify(info)}; true;`;
}

export default function App() {
  const web = useRef<WebViewHandle>(null);
  const [boot, setBoot] = useState<{ pairing: Pairing | null; permission: Permission } | null>(null);
  const [canGoBack, setCanGoBack] = useState(false);
  const pairingRef = useRef<Pairing | null>(null);

  /** Tell the portal about a change (it refreshes the Hours card). */
  const notify = useCallback(async (type: 'clock' | 'permission') => {
    const permission = await locationPermission();
    web.current?.injectJavaScript(`${appInfoScript(pairingRef.current, permission)} window.dispatchEvent(new CustomEvent('rh-app', { detail: { type: '${type}' } })); true;`);
  }, []);

  /** Send queued crossings, refresh the zones, update the portal. */
  const sync = useCallback(async () => {
    if (!pairingRef.current) return;
    const { sent } = await flushQueue();
    const cfg = await fetchConfig();
    pairingRef.current = await getPairing();
    if (!pairingRef.current) { await notify('permission'); return; }
    await syncGeofences(cfg);
    if (sent) await notify('clock');
  }, [notify]);

  useEffect(() => {
    (async () => {
      const pairing = await getPairing();
      pairingRef.current = pairing && pairing.origin === APP_ORIGIN ? pairing : null;
      setBoot({ pairing: pairingRef.current, permission: await locationPermission() });
      await sync();
    })();
  }, [sync]);

  // Back in the app: send anything queued, pick up zone or permission changes.
  useEffect(() => {
    const sub = AppState.addEventListener('change', (s) => { if (s === 'active') void sync().then(() => notify('permission')); });
    return () => sub.remove();
  }, [sync, notify]);

  useEffect(() => {
    if (Platform.OS !== 'android') return;
    const sub = BackHandler.addEventListener('hardwareBackPress', () => { if (canGoBack) { web.current?.goBack(); return true; } return false; });
    return () => sub.remove();
  }, [canGoBack]);

  const askPermission = useCallback(async () => {
    const now = await locationPermission();
    if (now === 'denied') { await Linking.openSettings(); return; }
    const p = await askForAlways();
    // Android 11+ grants "Allow all the time" only in Settings.
    if (p !== 'always' && Platform.OS === 'android') await Linking.openSettings();
    await sync();
    await notify('permission');
  }, [sync, notify]);

  const onMessage = useCallback(async (e: WebViewMessageEvent) => {
    // Only Rent Hatch's own pages may talk to the app.
    if (!sameOrigin(e.nativeEvent.url)) return;
    let msg: FromPortal;
    try { msg = JSON.parse(e.nativeEvent.data) as FromPortal; } catch { return; }
    if (msg.type === 'paired') {
      if (msg.origin !== APP_ORIGIN || !/^[A-Za-z0-9_-]{40,64}$/.test(msg.token)) return;
      const p: Pairing = { token: msg.token, slug: msg.slug, deviceId: msg.deviceId, origin: APP_ORIGIN };
      await setPairing(p);
      pairingRef.current = p;
      if ((await locationPermission()) !== 'always') {
        Alert.alert(
          'Clock in automatically',
          Platform.OS === 'ios'
            ? 'So your hours start when you reach the warehouse, allow location, then choose “Change to Always Allow” when your phone asks.'
            : 'So your hours start when you reach the warehouse, allow location, then choose “Allow all the time”.',
          [{ text: 'Not now', style: 'cancel', onPress: () => { void sync(); void notify('permission'); } }, { text: 'Continue', onPress: () => { void askPermission(); } }],
        );
      } else {
        await sync();
        await notify('permission');
      }
    } else if (msg.type === 'refresh') {
      await sync();
    } else if (msg.type === 'request-permission') {
      await askPermission();
    } else if (msg.type === 'unpaired') {
      await clearPairing();
      pairingRef.current = null;
      await stopGeofences();
      await notify('permission');
    }
  }, [askPermission, sync, notify]);

  if (!boot) return <View style={styles.center}><ActivityIndicator /></View>;
  const start = boot.pairing ? `${APP_ORIGIN}/coach/${encodeURIComponent(boot.pairing.slug)}` : `${APP_URL}/`;

  return (
    <SafeAreaProvider>
      <SafeAreaView style={styles.root} edges={['top', 'bottom']}>
        <StatusBar style="auto" />
        <WebView
          ref={web}
          source={{ uri: start }}
          originWhitelist={[APP_ORIGIN, 'https://*', 'tel:*', 'sms:*', 'mailto:*', 'maps:*', 'geo:*']}
          injectedJavaScriptBeforeContentLoaded={appInfoScript(boot.pairing, boot.permission)}
          onMessage={onMessage}
          onNavigationStateChange={(n) => setCanGoBack(n.canGoBack)}
          onShouldStartLoadWithRequest={(req) => {
            if (sameOrigin(req.url) || req.url.startsWith('about:') || req.url.startsWith('blob:') || req.url.startsWith('data:')) return true;
            // Frames inside a page (ads, embeds) never open another app.
            if (req.isTopFrame === false) return false;
            // Maps, phone numbers, texts and other sites open outside the app; anything else (intent:, javascript:) is dropped.
            if (/^(https?|tel|sms|mailto|maps|geo|comgooglemaps):/i.test(req.url)) void Linking.openURL(req.url).catch(() => {});
            return false;
          }}
          geolocationEnabled
          sharedCookiesEnabled
          pullToRefreshEnabled
          allowsBackForwardNavigationGestures
          applicationNameForUserAgent={`RentHatchCoach/${APP_VERSION}`}
          onContentProcessDidTerminate={() => web.current?.reload()}
          onRenderProcessGone={() => web.current?.reload()}
          startInLoadingState
          renderLoading={() => <View style={styles.center}><ActivityIndicator /></View>}
          renderError={() => (
            <View style={styles.center}>
              <Text style={styles.title}>No connection</Text>
              <Text style={styles.sub}>Your hours are still logged at the warehouse and sent when you are back online.</Text>
              <Pressable style={styles.button} onPress={() => web.current?.reload()}><Text style={styles.buttonText}>Try again</Text></Pressable>
            </View>
          )}
        />
      </SafeAreaView>
    </SafeAreaProvider>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: '#0B0D12' },
  center: { ...StyleSheet.absoluteFill, alignItems: 'center', justifyContent: 'center', padding: 24, backgroundColor: '#F6F7F9' },
  title: { fontSize: 20, fontWeight: '700', color: '#0B0D12' },
  sub: { marginTop: 8, fontSize: 15, color: '#4A5160', textAlign: 'center' },
  button: { marginTop: 20, backgroundColor: '#2C4FE0', borderRadius: 12, paddingVertical: 12, paddingHorizontal: 24 },
  buttonText: { color: '#fff', fontWeight: '700', fontSize: 15 },
});

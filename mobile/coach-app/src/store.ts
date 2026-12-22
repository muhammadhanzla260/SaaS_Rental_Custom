import * as SecureStore from 'expo-secure-store';

/**
 * What the app keeps on the phone. AFTER_FIRST_UNLOCK so the geofence task can read the token while
 * the phone is locked in a pocket (iOS wakes the app for zone crossings).
 */
const OPTS: SecureStore.SecureStoreOptions = { keychainAccessible: SecureStore.AFTER_FIRST_UNLOCK };

export type Pairing = { token: string; slug: string; deviceId: string; origin: string };
export type QueuedEvent = { kind: 'enter' | 'exit'; at: string; regionId: string | null; fix: { lat: number; lng: number; accuracy: number | null } | null; tries: number };

const K = { pairing: 'rh.pairing', queue: 'rh.queue' };
const MAX_QUEUE = 40;

export async function getPairing(): Promise<Pairing | null> {
  const raw = await SecureStore.getItemAsync(K.pairing, OPTS);
  try { return raw ? (JSON.parse(raw) as Pairing) : null; } catch { return null; }
}
export const setPairing = (p: Pairing) => SecureStore.setItemAsync(K.pairing, JSON.stringify(p), OPTS);
export const clearPairing = async () => { await SecureStore.deleteItemAsync(K.pairing, OPTS); await SecureStore.deleteItemAsync(K.queue, OPTS); };

export async function getQueue(): Promise<QueuedEvent[]> {
  const raw = await SecureStore.getItemAsync(K.queue, OPTS);
  try { return raw ? (JSON.parse(raw) as QueuedEvent[]) : []; } catch { return []; }
}
export async function setQueue(q: QueuedEvent[]) {
  // Oldest first; a phone offline for days keeps the latest crossings.
  await SecureStore.setItemAsync(K.queue, JSON.stringify(q.slice(-MAX_QUEUE)), OPTS);
}

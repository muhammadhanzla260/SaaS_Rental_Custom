/**
 * Automatic clock-in: the phone watches each warehouse zone (a circle around its map pin) with the
 * operating system's geofencing, which keeps working while the app is closed (iOS relaunches the
 * app for a crossing; Android delivers it while the app is in the background).
 *
 * Each crossing goes to Rent Hatch, which decides what it means (clock in, keep running, clock
 * out): the rules live on the server, so the phone only reports. Crossings that cannot be sent
 * (no signal) wait in a queue and go with the next one, with the time they happened.
 *
 * This file must be imported before anything else (index.ts): TaskManager.defineTask has to run
 * at the top level so a background launch finds the task.
 */
import * as Location from 'expo-location';
import * as TaskManager from 'expo-task-manager';
import { Platform } from 'react-native';
import { APP_VERSION, GEOFENCE_TASK } from './config';
import { clearPairing, getPairing, getQueue, setQueue, type Pairing, type QueuedEvent } from './store';

export type AppConfig = {
  enabled: boolean;
  autoClockIn: 'event_days' | 'always' | 'off';
  regions: { id: string; name: string; latitude: number; longitude: number; radius: number }[];
  clockedIn: { shiftId: string; since: string } | null;
};

export type Permission = 'always' | 'foreground' | 'denied' | 'undetermined';

export async function locationPermission(): Promise<Permission> {
  const fg = await Location.getForegroundPermissionsAsync();
  if (!fg.granted) return fg.canAskAgain ? 'undetermined' : 'denied';
  const bg = await Location.getBackgroundPermissionsAsync();
  return bg.granted ? 'always' : 'foreground';
}

/** "When in use" first, then "Always" (the order both iOS and Android require). */
export async function askForAlways(): Promise<Permission> {
  const fg = await Location.requestForegroundPermissionsAsync();
  if (!fg.granted) return 'denied';
  const bg = await Location.requestBackgroundPermissionsAsync();
  return bg.granted ? 'always' : 'foreground';
}

async function headers(p: Pairing) {
  return {
    Authorization: `Bearer ${p.token}`,
    'Content-Type': 'application/json',
    'X-App-Version': `${Platform.OS}-${APP_VERSION}`,
    'X-Location-Permission': await locationPermission().catch(() => 'unknown'),
  };
}

/** A recent fix if the phone has one (crossings fire without asking for GPS; a fix makes the record better). */
async function quickFix(): Promise<QueuedEvent['fix']> {
  try {
    const last = await Location.getLastKnownPositionAsync({ maxAge: 2 * 60_000, requiredAccuracy: 300 });
    const pos = last ?? (await Promise.race([
      Location.getCurrentPositionAsync({ accuracy: Location.Accuracy.Balanced }),
      new Promise<null>((r) => setTimeout(() => r(null), 8_000)),
    ]));
    return pos ? { lat: pos.coords.latitude, lng: pos.coords.longitude, accuracy: pos.coords.accuracy ?? null } : null;
  } catch {
    return null;
  }
}

/** Sends what is queued, oldest first. Stops at the first network failure (tries again next time). */
export async function flushQueue(extra?: QueuedEvent): Promise<{ sent: number; last: unknown }> {
  const p = await getPairing();
  if (!p) return { sent: 0, last: null };
  const queue = [...(await getQueue()), ...(extra ? [extra] : [])];
  let sent = 0;
  let last: unknown = null;
  while (queue.length) {
    const e = queue[0]!;
    try {
      const res = await fetch(`${p.origin}/api/coach-app/clock`, { method: 'POST', headers: await headers(p), body: JSON.stringify({ kind: e.kind, at: e.at, regionId: e.regionId, fix: e.fix }) });
      // 401: this phone was removed: forget the pairing and stop watching (nothing more will be accepted).
      if (res.status === 401) { await clearPairing(); await stopGeofences(); return { sent, last: null }; }
      // Other 4xx: the server refused this one; never retry it. 5xx: try again later.
      if (res.status >= 500) throw new Error(`server ${res.status}`);
      last = await res.json().catch(() => null);
      queue.shift();
      sent++;
    } catch {
      e.tries++;
      if (e.tries > 50) queue.shift();
      break;
    }
  }
  await setQueue(queue);
  return { sent, last };
}

export async function fetchConfig(): Promise<AppConfig | null> {
  const p = await getPairing();
  if (!p) return null;
  try {
    const res = await fetch(`${p.origin}/api/coach-app/config`, { headers: await headers(p) });
    // The phone was removed (by the coach or a manager), or the person left: forget the pairing.
    if (res.status === 401) { await clearPairing(); await stopGeofences(); return null; }
    if (!res.ok) return null;
    return (await res.json()) as AppConfig;
  } catch {
    return null;
  }
}

/** Watch the warehouse zones the workspace has (or nothing when payroll / auto clock-in is off). */
export async function syncGeofences(cfg: AppConfig | null) {
  const started = await Location.hasStartedGeofencingAsync(GEOFENCE_TASK).catch(() => false);
  const regions = cfg?.enabled ? cfg.regions : [];
  if (!regions.length || (await locationPermission()) !== 'always') {
    if (started) await Location.stopGeofencingAsync(GEOFENCE_TASK);
    return false;
  }
  // iOS watches at most 20 regions; a workspace has a handful of warehouses.
  await Location.startGeofencingAsync(GEOFENCE_TASK, regions.slice(0, 20).map((r) => ({
    identifier: r.id, latitude: r.latitude, longitude: r.longitude, radius: Math.max(100, r.radius), notifyOnEnter: true, notifyOnExit: true,
  })));
  return true;
}

export async function stopGeofences() {
  if (await Location.hasStartedGeofencingAsync(GEOFENCE_TASK).catch(() => false)) await Location.stopGeofencingAsync(GEOFENCE_TASK);
}

type GeofenceData = { eventType: Location.GeofencingEventType; region: Location.LocationRegion };

TaskManager.defineTask<GeofenceData>(GEOFENCE_TASK, async ({ data, error }) => {
  if (error || !data?.region) return;
  const kind = data.eventType === Location.GeofencingEventType.Enter ? 'enter' : data.eventType === Location.GeofencingEventType.Exit ? 'exit' : null;
  if (!kind) return;
  const event: QueuedEvent = { kind, at: new Date().toISOString(), regionId: data.region.identifier ?? null, fix: await quickFix(), tries: 0 };
  await flushQueue(event);
});

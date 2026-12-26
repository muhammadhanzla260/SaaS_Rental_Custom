import Constants from 'expo-constants';

/** The Rent Hatch site this app talks to. EXPO_PUBLIC_APP_URL overrides it for a local test server. */
export const APP_URL = (process.env.EXPO_PUBLIC_APP_URL || (Constants.expoConfig?.extra?.appUrl as string | undefined) || 'https://app.renthatch.org').replace(/\/$/, '');
export const APP_ORIGIN = new URL(APP_URL).origin;
export const APP_VERSION = Constants.expoConfig?.version ?? '1.0.0';
export const GEOFENCE_TASK = 'renthatch-warehouse-geofence';

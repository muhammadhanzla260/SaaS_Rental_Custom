import { config } from 'dotenv';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');

/**
 * Each app has its own local env file (task S6-03): the events app keeps `.env`, the others use
 * `.env.<app>`. A process says which app it is with RH_APP (unset means events, as before the split); the
 * matching file is loaded, and assertApp() refuses to go on when the loaded settings name another app, so a
 * property script can never pick up the events database or secrets, nor the other way round.
 */
export type AppName = 'events' | 'cars' | 'property';
export const APP_ENV_FILES: Record<AppName, string> = { events: '.env', cars: '.env.cars', property: '.env.property' };

const requested = process.env.RH_APP ?? 'events';
if (!(requested in APP_ENV_FILES)) throw new Error(`RH_APP="${requested}" is not an app (${Object.keys(APP_ENV_FILES).join(', ')}).`);
const loaded = config({ path: resolve(repoRoot, APP_ENV_FILES[requested as AppName]), quiet: true }).parsed;
// The file names its app too: a copy of another app's file is refused even though RH_APP was set first.
if (loaded?.RH_APP && loaded.RH_APP !== requested) {
  throw new Error(`${APP_ENV_FILES[requested as AppName]} is for the ${loaded.RH_APP} app (RH_APP), not ${requested}: refusing to use it.`);
}

/** Refuses when this process was configured for another app (RH_APP, also set inside each app's env file). */
export function assertApp(app: AppName) {
  const got = process.env.RH_APP ?? 'events';
  if (got !== app) {
    throw new Error(`This process is configured for the ${got} app (RH_APP) but runs ${app}: refusing, so it cannot use the wrong database or secrets. Run it with RH_APP=${app} (settings in ${APP_ENV_FILES[app]}).`);
  }
}

export function requireEnv(name: string): string {
  const v = process.env[name];
  if (!v) throw new Error(`${name} is not set. Copy .env.example to ${APP_ENV_FILES[(process.env.RH_APP ?? 'events') as AppName] ?? '.env'} and fill it in.`);
  return v;
}

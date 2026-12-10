/**
 * Imported first by every property script: this process is the property app, so @rental/platform-db/env
 * loads .env.property. An RH_APP already set to another app is kept, and assertApp('property') then refuses.
 */
process.env.RH_APP ??= 'property';

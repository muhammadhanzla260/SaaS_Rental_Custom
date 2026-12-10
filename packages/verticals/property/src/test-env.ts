/** Loaded before every property test: the property env file only, refused if it names another app. */
process.env.RH_APP ??= 'property';
const { assertApp } = await import('@rental/platform-db/env');
assertApp('property');

export {};

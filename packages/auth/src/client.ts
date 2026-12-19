/**
 * The browser side of sign-in, the same plugins as the server (packages/auth/src/server.ts). Each app
 * calls it once; requests go to the app's own /api/auth, so a session never crosses apps.
 */
import { emailOTPClient, magicLinkClient, twoFactorClient } from 'better-auth/client/plugins';
import { createAuthClient } from 'better-auth/react';

export function createAppAuthClient() {
  return createAuthClient({ plugins: [magicLinkClient(), twoFactorClient(), emailOTPClient()] });
}

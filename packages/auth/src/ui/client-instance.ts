'use client';
import { createAppAuthClient } from '../client';

/** One browser auth client for the shared auth screens; it talks to the app's own /api/auth. */
export const authClient = createAppAuthClient();

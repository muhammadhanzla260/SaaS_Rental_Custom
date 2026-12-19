'use client';

import { useEffect } from 'react';
import { agreementOpenedAction } from './actions';

/** Tells the office the owner opened the proposal. Runs in the browser, so mail scanners do not count. */
export function Opened({ token }: { token: string }) {
  useEffect(() => { void agreementOpenedAction(token); }, [token]);
  return null;
}

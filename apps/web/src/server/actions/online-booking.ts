'use server';

import { onlineBook, onlineSearch, type OnlineBooking, type OnlineOffer } from '@rental/cars/server';
import { getTenantBySlug } from '@rental/db';
import { OrgError, THROTTLE, throttleHit } from '@rental/platform';
import { z } from 'zod';
import type { ActionResult } from '@/lib/result';
import { carsEnabled } from '@/lib/features';
import { clientIp, clientKey } from '../context';
import { db } from '../db';

/** The workspace behind a public booking page, only while it is live (trial or active). */
async function liveTenant(slug: string) {
  if (!carsEnabled()) return null;
  if (!/^[a-z0-9-]{3,40}$/.test(slug)) return null;
  const t = await getTenantBySlug(db, slug);
  return t && ['trial', 'active', 'past_due'].includes(t.status) && t.verticals.includes('cars') ? t : null;
}

function message(e: unknown): string {
  if (e instanceof OrgError) return e.message;
  if (e instanceof z.ZodError) return e.issues[0]?.message ?? 'Check the form.';
  return 'Something went wrong. Please try again, or call the branch.';
}

/** Prices and free cars for the chosen branch, dates and driver. */
export async function onlineSearchAction(slug: string, input: unknown): Promise<ActionResult<OnlineOffer[]>> {
  const t = await liveTenant(slug);
  if (!t) return { ok: false, error: 'Online booking is not available.' };
  try {
    return { ok: true, data: await onlineSearch(db, t.id, input) };
  } catch (e) {
    return { ok: false, error: message(e) };
  }
}

/** Book the chosen car. Ten bookings per address per hour; the hidden "website" field catches bots. */
export async function onlineBookAction(slug: string, input: unknown): Promise<ActionResult<OnlineBooking>> {
  const t = await liveTenant(slug);
  if (!t) return { ok: false, error: 'Online booking is not available.' };
  const raw = (input ?? {}) as Record<string, unknown>;
  if (raw.website) return { ok: false, error: 'Something went wrong. Please try again, or call the branch.' };
  const wait = await throttleHit(db, `book:${t.id}:${await clientKey()}`, THROTTLE.onlineBooking);
  if (wait) return { ok: false, error: `Too many bookings from this network. Try again in ${Math.ceil(wait / 60)} minutes, or call the branch.` };
  try {
    const { website: _w, ...clean } = raw;
    return { ok: true, data: await onlineBook(db, t.id, clean, { ip: await clientIp() }) };
  } catch (e) {
    return { ok: false, error: message(e) };
  }
}

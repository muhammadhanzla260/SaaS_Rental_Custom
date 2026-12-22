'use server';

import { cookies, headers } from 'next/headers';
import { revalidatePath } from 'next/cache';
import { z } from 'zod';
import { declinePacket, sendSigningCode, signPacket, verifySigningCode } from '@rental/property/server';
import type { ActionResult } from '@rental/kernel';
import { db } from '@/server/db';
import { run } from '@/server/actions/run';
import { clientIp } from '@/server/context';
import { SIGN_BROWSER_COOKIE, signCookiePath } from './browser';

// The signing link itself is the permission: nobody signs in.
const who = async () => ({ ip: await clientIp(), agent: (await headers()).get('user-agent') });
const zod = (e: unknown): ActionResult | null => (e instanceof z.ZodError ? { ok: false, error: e.issues[0]?.message ?? 'Check the form and try again.' } : null);

export async function sendCodeAction(token: string): Promise<ActionResult> {
  return run(async () => {
    const { ip, agent } = await who();
    const r = await sendSigningCode(db, token, ip, agent);
    return { ok: true, message: `Code sent to ${r.email}. It works for 15 minutes.` };
  });
}

export async function verifyCodeAction(token: string, _: unknown, f: FormData): Promise<ActionResult> {
  return run(async () => {
    const { ip, agent } = await who();
    let browser: string;
    try { ({ browser } = await verifySigningCode(db, token, String(f.get('code') ?? ''), ip, agent)); } catch (e) { const r = zod(e); if (r) return r; throw e; }
    // The confirmation holds in this browser only: another browser with the same link asks for a code again.
    (await cookies()).set(SIGN_BROWSER_COOKIE, browser, {
      path: signCookiePath(token), httpOnly: true, sameSite: 'lax', secure: (process.env.APP_URL ?? process.env.BETTER_AUTH_URL ?? '').startsWith('https:'), maxAge: 60 * 60 * 24 * 30,
    });
    revalidatePath(`/sign/p/${token}`);
    return { ok: true, message: 'Email confirmed. You can sign now.' };
  });
}

export async function signPacketAction(token: string, _: unknown, f: FormData): Promise<ActionResult> {
  return run(async () => {
    const { ip, agent } = await who();
    let done: { completed: boolean };
    try {
      done = await signPacket(db, token, {
        name: String(f.get('name') ?? ''), title: String(f.get('title') ?? '').trim() || null,
        // An unticked box reaches the check as false and gets its own message.
        consent: (f.get('consent') === 'on') as true, agree: (f.get('agree') === 'on') as true,
        acknowledged: f.getAll('ack').map(String), ip, agent, browser: (await cookies()).get(SIGN_BROWSER_COOKIE)?.value ?? null,
      });
    } catch (e) { const r = zod(e); if (r) return r; throw e; }
    revalidatePath(`/sign/p/${token}`);
    return { ok: true, message: done.completed ? 'Signed. Everyone has signed: the signed copies are on their way to your email.' : 'Signed. You will get the signed copies by email once everyone has signed.' };
  });
}

export async function declinePacketAction(token: string, _: unknown, f: FormData): Promise<ActionResult> {
  return run(async () => {
    const { ip, agent } = await who();
    try { await declinePacket(db, token, String(f.get('reason') ?? ''), ip, agent); } catch (e) { const r = zod(e); if (r) return r; throw e; }
    revalidatePath(`/sign/p/${token}`);
    return { ok: true, message: 'Thank you. We told them you did not sign.' };
  });
}

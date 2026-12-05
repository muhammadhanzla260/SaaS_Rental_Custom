/**
 * Who must use two-step verification (plan section 13). C0: owners and admins; later every role that
 * moves money, sees ID documents, changes settings or manages people.
 */
import type { Role } from './permissions';

export const MFA_REQUIRED_ROLES: readonly Role[] = ['owner', 'admin'];

/** Sensitive actions need a fresh step-up (code or password) within this many seconds. */
export const STEP_UP_MAX_AGE_SECONDS = 10 * 60;

/**
 * Is two-step verification required for someone with these roles?
 * `mode` comes from the MFA_ENFORCE setting: "on" (production default), "off", or "warn" (development
 * default: a banner asks, nothing blocks).
 */
export function mfaRequirement(roles: readonly Role[], mode: 'on' | 'off' | 'warn', allStaff = false): 'required' | 'suggested' | 'none' {
  if (mode === 'off') return 'none';
  // A workspace can require it of everyone (property management: trust money and tenant records).
  const needs = allStaff || roles.some((r) => MFA_REQUIRED_ROLES.includes(r));
  if (!needs) return 'none';
  return mode === 'on' ? 'required' : 'suggested';
}

export function mfaMode(env: { MFA_ENFORCE?: string; NODE_ENV?: string }): 'on' | 'off' | 'warn' {
  const v = env.MFA_ENFORCE?.trim().toLowerCase();
  if (v === 'on' || v === 'off' || v === 'warn') return v;
  return env.NODE_ENV === 'production' ? 'on' : 'warn';
}

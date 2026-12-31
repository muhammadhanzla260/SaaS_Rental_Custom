import type { z } from 'zod';

/**
 * The first problem in a form, in plain words with the field's name (QA AM-01, PR 27: the public forms showed
 * "Too big: expected string to have <=120 characters"). Messages written for people in the schema are kept.
 */
export function formError(e: z.ZodError, labels: Record<string, string>, fallback = 'Check the form and try again.'): string {
  const issue = e.issues[0];
  if (!issue) return fallback;
  const key = issue.path.map(String).find((p) => p in labels);
  const label = key ? labels[key]! : null;
  const built = /^(Too big|Too small|Invalid|Expected)/.test(issue.message);
  if (!built) return issue.message;
  if (!label) return fallback;
  const n = (v: unknown) => (typeof v === 'bigint' || typeof v === 'number' ? Number(v) : null);
  if (issue.code === 'too_big') {
    const max = n((issue as { maximum?: unknown }).maximum);
    if ((issue as { origin?: string }).origin === 'string' && max !== null) return `${label}: please use ${max} characters or fewer.`;
    if (max !== null) return `${label}: the most is ${max}.`;
  }
  if (issue.code === 'too_small') {
    const min = n((issue as { minimum?: unknown }).minimum);
    if ((issue as { origin?: string }).origin === 'string') return min !== null && min > 1 ? `${label}: please write at least ${min} characters.` : `Please fill in ${label.toLowerCase()}.`;
    if (min !== null) return `${label}: the least is ${min}.`;
  }
  if (issue.code === 'invalid_format' && (issue as { format?: string }).format === 'email') return 'Enter a valid email address.';
  return `Check ${label.toLowerCase()}.`;
}

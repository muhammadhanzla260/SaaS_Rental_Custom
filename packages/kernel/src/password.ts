/** The password rule every app's sign-up, reset and invitation use. */
export const PASSWORD_MIN = 8;

/** Password strength for the meter under the field (design: 4 segments). */
export function passwordScore(pw: string): 0 | 1 | 2 | 3 | 4 {
  if (!pw) return 0;
  return ((pw.length >= PASSWORD_MIN ? 1 : 0) +
    (/[A-Z]/.test(pw) ? 1 : 0) +
    (/[0-9]/.test(pw) ? 1 : 0) +
    (/[^A-Za-z0-9]/.test(pw) || pw.length >= 14 ? 1 : 0)) as 0 | 1 | 2 | 3 | 4;
}
export const PASSWORD_LABELS = ['Too short', 'Weak', 'Okay', 'Good', 'Strong'] as const;

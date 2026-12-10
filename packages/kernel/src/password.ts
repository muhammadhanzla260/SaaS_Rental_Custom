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

/** Passwords that appear at the top of every breach list: refused for new portal logins (QA AM-10). */
const COMMON = new Set(['password', 'password1', 'password12', 'password123', 'password1234', '12345678', '123456789', '1234567890', 'qwerty123', 'qwertyuiop', '11111111', 'iloveyou', 'letmein123', 'welcome1', 'welcome123', 'abc12345', 'admin123', 'changeme', 'sunshine1', 'football1']);
export const isCommonPassword = (pw: string) => COMMON.has(pw.trim().toLowerCase()) || /^(.)\1+$/.test(pw);

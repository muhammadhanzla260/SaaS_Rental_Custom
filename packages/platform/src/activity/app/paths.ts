/**
 * Addresses as the activity log stores them. Query values that may carry secrets or personal data are
 * blanked (their keys stay: they say what was open), and the token segment of an emailed link is blanked.
 * Pure, so every app shares and tests it.
 */
const SECRET_KEYS = /token|code|key|secret|password|email|phone|otp|sig|auth/i;

/**
 * tokenRoutes: path prefixes whose NEXT segment is a secret link token, e.g. '/sign/p' for /sign/p/<token>/....
 * The longest matching prefix wins, so '/sign/p' is checked before '/sign'.
 */
export function cleanActivityPath(raw: string | null | undefined, tokenRoutes: readonly string[], depth = 0): string | null {
  if (!raw) return null;
  try {
    const u = new URL(raw, 'http://x');
    // A value that is itself an address (?next=/invite/<token>) is cleaned the same way (QA AM-P-03).
    const inner = (v: string) => (!v.startsWith('/') ? v : depth < 1 && !v.startsWith('//') ? cleanActivityPath(v, tokenRoutes, depth + 1) ?? '…' : '…');
    const params = [...u.searchParams.entries()].map(([k, v]) => `${k}=${SECRET_KEYS.test(k) ? '…' : inner(v).slice(0, 60)}`);
    const parts = u.pathname.split('/');
    const routes = [...tokenRoutes].map((r) => r.split('/').filter(Boolean)).sort((a, b) => b.length - a.length);
    const segs = parts.slice(1);
    for (const r of routes) {
      if (segs.length > r.length && r.every((p, i) => segs[i] === p)) {
        segs[r.length] = '…';
        break;
      }
    }
    const path = `/${segs.join('/')}`;
    return params.length ? `${path}?${params.join('&')}` : path;
  } catch {
    return null;
  }
}

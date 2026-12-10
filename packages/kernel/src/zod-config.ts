import { z } from 'zod';

/**
 * Zod probes `new Function("")` to decide whether it may compile fast validators. Under our strict
 * Content-Security-Policy (no 'unsafe-eval') that probe is blocked and reported as a violation on
 * every page. jitless skips the probe and the compiled path; validation results are identical.
 */
z.config({ jitless: true });

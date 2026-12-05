import { z } from 'zod';

/**
 * Zod probes `new Function("")` to decide whether it may compile fast validators. Under our strict
 * Content-Security-Policy (no 'unsafe-eval') that probe is blocked and reported as a violation on
 * every page. jitless skips the probe and the compiled path; validation results are identical.
 *
 * customError replaces Zod's developer wording ("Too small: expected number to be >0") with plain
 * sentences people can act on (QA AM-06). Messages written in a schema are kept as they are.
 */
z.config({ jitless: true, customError: plainZodMessage });

type Issue = { code?: string; origin?: string; minimum?: unknown; maximum?: unknown; inclusive?: boolean; expected?: string; input?: unknown; format?: string };

export function plainZodMessage(issue: Issue): string | undefined {
  const n = (v: unknown) => (typeof v === 'bigint' ? v.toString() : String(v));
  switch (issue.code) {
    case 'too_small':
      if (issue.origin === 'string') return Number(issue.minimum) <= 1 ? 'This cannot be empty.' : `Use at least ${n(issue.minimum)} characters.`;
      if (issue.origin === 'array' || issue.origin === 'set') return Number(issue.minimum) <= 1 ? 'Choose at least one.' : `Choose at least ${n(issue.minimum)}.`;
      if (issue.origin === 'number' || issue.origin === 'bigint') return Number(issue.minimum) === 0 && !issue.inclusive ? 'Enter an amount above zero.' : `Must be ${issue.inclusive === false ? 'more than' : 'at least'} ${n(issue.minimum)}.`;
      return undefined;
    case 'too_big':
      if (issue.origin === 'string') return `Use ${n(issue.maximum)} characters or fewer.`;
      if (issue.origin === 'array' || issue.origin === 'set') return `Choose ${n(issue.maximum)} at most.`;
      if (issue.origin === 'number' || issue.origin === 'bigint') return `Must be ${issue.inclusive === false ? 'less than' : 'at most'} ${n(issue.maximum)}.`;
      return undefined;
    case 'invalid_type':
      if (issue.input === undefined || issue.input === null || issue.input === '') return 'This is required.';
      if (issue.expected === 'number' || issue.expected === 'int') return 'Enter a number.';
      if (issue.expected === 'date') return 'Enter a date.';
      return 'This value is not valid.';
    case 'invalid_format':
      if (issue.format === 'email') return 'Enter a valid email address.';
      if (issue.format === 'date') return 'Enter a date like 2026-12-31.';
      if (issue.format === 'uuid') return 'Choose one from the list.';
      return 'This is not in the right format.';
    case 'invalid_value':
      return 'Choose one of the options.';
    case 'not_multiple_of':
      return 'Enter a whole number.';
    default:
      return undefined;
  }
}

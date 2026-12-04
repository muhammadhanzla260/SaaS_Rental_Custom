/**
 * Rules as data (plan section 7). A rule is a condition over booking facts, then effects. One pure
 * function evaluates every rule; there is no custom code per business.
 *
 * Conflicts resolve deterministically:
 *  - deny beats approval beats allow;
 *  - requirements combine (the earliest gate wins when two rules ask for the same thing);
 *  - fees add up, de-duplicated by code per subject (the highest-priority rule's fee for a code wins;
 *    a driver-scoped fee is charged once per driver);
 *  - "set" conflicts: highest priority wins, ties broken by rule id; the losers are reported;
 *  - restrictions intersect.
 *
 * A fact that is missing makes a comparison false (never true), and the fact is reported in
 * `unknownFacts` so a screen can ask for it. At hand-over the caller passes verified facts only.
 */
import { z } from 'zod';

export const COMPARE_OPS = ['eq', 'ne', 'lt', 'lte', 'gt', 'gte', 'in', 'nin', 'contains', 'between', 'exists', 'missing'] as const;
export type CompareOp = (typeof COMPARE_OPS)[number];

export type Condition =
  | { all: Condition[] }
  | { any: Condition[] }
  | { not: Condition }
  | { fact: string; op: CompareOp; value?: unknown; ref?: string }
  | { always: true };

const FACT_PATH = z.string().regex(/^[a-zA-Z][a-zA-Z0-9_]*(?:\.[a-zA-Z][a-zA-Z0-9_]*)*$/).max(120);

export const conditionSchema: z.ZodType<Condition> = z.lazy(() =>
  z.union([
    z.object({ all: z.array(conditionSchema).max(50) }).strict(),
    z.object({ any: z.array(conditionSchema).max(50) }).strict(),
    z.object({ not: conditionSchema }).strict(),
    z.object({ always: z.literal(true) }).strict(),
    z
      .object({ fact: FACT_PATH, op: z.enum(COMPARE_OPS), value: z.unknown().optional(), ref: FACT_PATH.optional() })
      .strict(),
  ]),
);

export const GATES = ['confirm', 'handover'] as const;
export type Gate = (typeof GATES)[number];

export const STAGES = ['search', 'step', 'confirm', 'handover'] as const;
export type Stage = (typeof STAGES)[number];

export const effectSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('deny'), reason: z.string().min(1).max(300) }),
  z.object({ type: z.literal('require_approval'), reason: z.string().min(1).max(300), role: z.string().max(40).optional() }),
  z.object({
    type: z.literal('require'),
    what: z.enum(['document', 'field']),
    key: z.string().min(1).max(80),
    by: z.enum(GATES),
    label: z.string().max(120).optional(),
  }),
  z.object({
    type: z.literal('add_fee'),
    code: z.string().min(1).max(60),
    label: z.string().min(1).max(120),
    /** Minor units of the booking currency. */
    amount: z.number().int().default(0),
    /** Read the amount from a fact instead (e.g. "settings.youngDriverFeePerDay"), so a setting change applies. */
    amountFact: FACT_PATH.optional(),
    per: z.enum(['booking', 'day', 'driver']).default('booking'),
    taxable: z.boolean().default(true),
  }),
  z.object({ type: z.literal('set'), key: z.string().min(1).max(80), value: z.unknown() }),
  z.object({ type: z.literal('restrict'), key: z.string().min(1).max(80), allowed: z.array(z.string().max(80)).max(200) }),
  z.object({ type: z.literal('warn'), message: z.string().min(1).max(300) }),
  z.object({ type: z.literal('suggest'), code: z.string().min(1).max(60), message: z.string().min(1).max(300) }),
]);
export type Effect = z.input<typeof effectSchema>;
type ParsedEffect = z.output<typeof effectSchema>;

export const ruleSchema = z.object({
  id: z.string().min(1).max(64),
  code: z.string().min(1).max(60),
  name: z.string().min(1).max(160),
  enabled: z.boolean().default(true),
  /** Higher runs "stronger" for set/fee conflicts. */
  priority: z.number().int().min(-1000).max(1000).default(0),
  /** booking: once; each_driver: once per driver, with `driver` bound to that driver. */
  scope: z.enum(['booking', 'each_driver']).default('booking'),
  /** Stages the rule runs at; empty = all. */
  stages: z.array(z.enum(STAGES)).default([]),
  when: conditionSchema,
  effects: z.array(effectSchema).min(1).max(20),
});
export type Rule = z.input<typeof ruleSchema>;
type ParsedRule = z.output<typeof ruleSchema>;

export type Facts = Record<string, unknown> & { drivers?: Record<string, unknown>[]; booking?: Record<string, unknown> };

export type Subject = { kind: 'booking' } | { kind: 'driver'; index: number; id?: string };

export type Fired<T> = T & { ruleId: string; ruleCode: string; subject: Subject };

export type Outcome = {
  decision: 'allow' | 'approval' | 'deny';
  denies: Fired<{ reason: string }>[];
  approvals: Fired<{ reason: string; role?: string }>[];
  requirements: Fired<{ what: 'document' | 'field'; key: string; by: Gate; label?: string }>[];
  fees: Fired<{ code: string; label: string; unit: number; quantity: number; total: number; taxable: boolean }>[];
  values: Record<string, Fired<{ value: unknown }>>;
  overridden: Fired<{ key: string; value: unknown }>[];
  restrictions: Record<string, string[]>;
  warnings: Fired<{ message: string }>[];
  suggestions: Fired<{ code: string; message: string }>[];
  fired: string[];
  unknownFacts: string[];
};

export function getFact(facts: unknown, path: string): unknown {
  let cur: unknown = facts;
  for (const part of path.split('.')) {
    if (cur === null || typeof cur !== 'object') return undefined;
    if (!Object.prototype.hasOwnProperty.call(cur, part)) return undefined;
    cur = (cur as Record<string, unknown>)[part];
  }
  return cur;
}

function cmp(a: unknown, b: unknown): number | null {
  if (typeof a === 'number' && typeof b === 'number') return a < b ? -1 : a > b ? 1 : 0;
  if (typeof a === 'string' && typeof b === 'string') return a < b ? -1 : a > b ? 1 : 0;
  return null;
}

function equal(a: unknown, b: unknown): boolean {
  if (typeof a === 'string' && typeof b === 'string') return a.toLowerCase() === b.toLowerCase();
  return a === b;
}

export function evaluateCondition(cond: Condition, facts: unknown, unknown: Set<string> = new Set()): boolean {
  if ('always' in cond) return true;
  if ('all' in cond) {
    let ok = true;
    for (const c of cond.all) if (!evaluateCondition(c, facts, unknown)) ok = false; // no short-circuit: collect unknowns
    return ok;
  }
  if ('any' in cond) {
    let ok = false;
    for (const c of cond.any) if (evaluateCondition(c, facts, unknown)) ok = true;
    return ok;
  }
  if ('not' in cond) {
    const inner = new Set<string>();
    const v = evaluateCondition(cond.not, facts, inner);
    inner.forEach((f) => unknown.add(f));
    // not(unknown) is still unknown: never let a missing fact flip a rule on.
    return inner.size ? false : !v;
  }
  const actual = getFact(facts, cond.fact);
  if (cond.op === 'exists') return actual !== undefined && actual !== null;
  if (cond.op === 'missing') return actual === undefined || actual === null;
  if (actual === undefined || actual === null) {
    unknown.add(cond.fact);
    return false;
  }
  let expected = cond.value;
  if (cond.ref) {
    expected = getFact(facts, cond.ref);
    if (expected === undefined || expected === null) {
      unknown.add(cond.ref);
      return false;
    }
  }
  switch (cond.op) {
    case 'eq':
      return equal(actual, expected);
    case 'ne':
      return !equal(actual, expected);
    case 'lt':
    case 'lte':
    case 'gt':
    case 'gte': {
      const c = cmp(actual, expected);
      if (c === null) return false;
      return cond.op === 'lt' ? c < 0 : cond.op === 'lte' ? c <= 0 : cond.op === 'gt' ? c > 0 : c >= 0;
    }
    case 'in':
    case 'nin': {
      const list = Array.isArray(expected) ? expected : [];
      const hit = list.some((e) => equal(actual, e));
      return cond.op === 'in' ? hit : !hit;
    }
    case 'contains':
      if (Array.isArray(actual)) return actual.some((a) => equal(a, expected));
      if (typeof actual === 'string' && typeof expected === 'string') return actual.toLowerCase().includes(expected.toLowerCase());
      return false;
    case 'between': {
      if (!Array.isArray(expected) || expected.length !== 2) return false;
      const lo = cmp(actual, expected[0]);
      const hi = cmp(actual, expected[1]);
      return lo !== null && hi !== null && lo >= 0 && hi <= 0;
    }
  }
}

const GATE_ORDER: Record<Gate, number> = { confirm: 0, handover: 1 };

function subjectKey(s: Subject): string {
  return s.kind === 'booking' ? 'b' : `d${s.index}`;
}

/** Parse and validate stored rules (throws with the first problem). */
export function parseRules(rules: readonly unknown[]): ParsedRule[] {
  return rules.map((r) => ruleSchema.parse(r));
}

/** Evaluate rules against facts at a stage. Rules are validated first. */
export function evaluateRules(rules: readonly Rule[], facts: Facts, options: { stage?: Stage } = {}): Outcome {
  const parsed = parseRules(rules)
    .filter((r) => r.enabled)
    .filter((r) => !options.stage || r.stages.length === 0 || r.stages.includes(options.stage))
    // Strongest first, then by id: the order never depends on how rules were stored.
    .sort((a, b) => b.priority - a.priority || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));

  const unknown = new Set<string>();
  const out: Outcome = {
    decision: 'allow',
    denies: [],
    approvals: [],
    requirements: [],
    fees: [],
    values: {},
    overridden: [],
    restrictions: {},
    warnings: [],
    suggestions: [],
    fired: [],
    unknownFacts: [],
  };
  const reqIndex = new Map<string, number>();
  const feeSeen = new Set<string>();
  const warnSeen = new Set<string>();
  const suggestSeen = new Set<string>();
  const days = Number(getFact(facts, 'booking.days') ?? 1) || 1;
  const drivers = Array.isArray(facts.drivers) ? facts.drivers : [];

  for (const rule of parsed) {
    const runs: { subject: Subject; facts: unknown }[] =
      rule.scope === 'booking'
        ? [{ subject: { kind: 'booking' }, facts }]
        : drivers.map((d, index) => ({
            subject: { kind: 'driver', index, id: typeof d.id === 'string' ? d.id : undefined } as Subject,
            facts: { ...facts, driver: d },
          }));
    for (const run of runs) {
      if (!evaluateCondition(rule.when, run.facts, unknown)) continue;
      if (!out.fired.includes(rule.id)) out.fired.push(rule.id);
      const tag = { ruleId: rule.id, ruleCode: rule.code, subject: run.subject };
      for (const e of rule.effects as ParsedEffect[]) applyEffect(e, tag, run.facts);
    }
  }

  function applyEffect(e: ParsedEffect, tag: { ruleId: string; ruleCode: string; subject: Subject }, runFacts: unknown) {
    switch (e.type) {
      case 'deny':
        out.denies.push({ ...tag, reason: e.reason });
        return;
      case 'require_approval':
        out.approvals.push({ ...tag, reason: e.reason, role: e.role });
        return;
      case 'require': {
        const k = `${e.what}:${e.key.toLowerCase()}:${subjectKey(tag.subject)}`;
        const at = reqIndex.get(k);
        if (at === undefined) {
          reqIndex.set(k, out.requirements.length);
          out.requirements.push({ ...tag, what: e.what, key: e.key, by: e.by, label: e.label });
        } else if (GATE_ORDER[e.by] < GATE_ORDER[out.requirements[at]!.by]) {
          out.requirements[at] = { ...out.requirements[at]!, by: e.by };
        }
        return;
      }
      case 'add_fee': {
        // Driver-scoped fees are per driver (two young drivers both pay); booking fees once per code.
        const k = `${e.code.toLowerCase()}:${tag.subject.kind === 'driver' ? subjectKey(tag.subject) : 'b'}`;
        if (feeSeen.has(k)) return;
        feeSeen.add(k);
        const quantity = e.per === 'day' ? days : 1;
        const fromFact = e.amountFact ? Number(getFact(runFacts, e.amountFact)) : NaN;
        const unit = e.amountFact ? (Number.isSafeInteger(fromFact) && fromFact >= 0 ? fromFact : 0) : e.amount;
        if (unit === 0 && e.amountFact) return; // a fee set to zero is no fee
        out.fees.push({ ...tag, code: e.code, label: e.label, unit, quantity, total: unit * quantity, taxable: e.taxable });
        return;
      }
      case 'set': {
        const k = tag.subject.kind === 'booking' ? e.key : `${e.key}@${subjectKey(tag.subject)}`;
        if (out.values[k]) out.overridden.push({ ...tag, key: k, value: e.value });
        else out.values[k] = { ...tag, value: e.value };
        return;
      }
      case 'restrict': {
        const prev = out.restrictions[e.key];
        const allowed = [...new Set(e.allowed)];
        out.restrictions[e.key] = prev ? prev.filter((a) => allowed.includes(a)) : allowed.sort();
        return;
      }
      case 'warn':
        if (warnSeen.has(e.message)) return;
        warnSeen.add(e.message);
        out.warnings.push({ ...tag, message: e.message });
        return;
      case 'suggest':
        if (suggestSeen.has(e.code)) return;
        suggestSeen.add(e.code);
        out.suggestions.push({ ...tag, code: e.code, message: e.message });
        return;
    }
  }

  out.decision = out.denies.length ? 'deny' : out.approvals.length ? 'approval' : 'allow';
  out.requirements.sort((a, b) => GATE_ORDER[a.by] - GATE_ORDER[b.by] || a.key.localeCompare(b.key) || subjectKey(a.subject).localeCompare(subjectKey(b.subject)));
  out.unknownFacts = [...unknown].sort();
  return out;
}

/** Total of all fees in minor units. */
export function feeTotal(o: Outcome): number {
  return o.fees.reduce((s, f) => s + f.total, 0);
}

/** Requirements still open for a gate: those due by that gate whose key is not in `satisfied`. */
export function openRequirements(o: Outcome, gate: Gate, satisfied: ReadonlySet<string>): Outcome['requirements'] {
  return o.requirements.filter((r) => GATE_ORDER[r.by] <= GATE_ORDER[gate] && !satisfied.has(`${r.what}:${r.key}:${subjectKey(r.subject)}`) && !satisfied.has(`${r.what}:${r.key}`));
}

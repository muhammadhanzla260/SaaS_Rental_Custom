/**
 * Layered settings (plan section 7). Each context declares a setting once: schema, default, the levels it
 * may be set at, who may edit it, and whether its value locks at confirm. The registry resolves a value
 * from the layers that exist: the most specific level wins, inside the country's legal bounds, and the
 * result says where it came from ("AED 3,000, from class Luxury, set by Sara").
 *
 * Country rules can only be tightened: a setting with a `legal` direction treats the country value as a
 * bound, and a looser value at a more specific level is clamped back to it (and reported).
 */
import { z } from 'zod';

/** From general to specific. The first six ship first; the rest are added when a customer needs them. */
export const SETTING_LEVELS = ['platform', 'country', 'workspace', 'branch', 'property', 'vehicle_class', 'vehicle_model', 'vehicle', 'channel', 'rate_plan', 'corporate', 'booking'] as const;
export type SettingLevel = (typeof SETTING_LEVELS)[number];
export const SHIPPED_LEVELS: readonly SettingLevel[] = ['platform', 'country', 'workspace', 'branch', 'vehicle_class', 'booking'];

const LEVEL_RANK: Record<SettingLevel, number> = Object.fromEntries(SETTING_LEVELS.map((l, i) => [l, i])) as Record<SettingLevel, number>;

export const LEVEL_LABELS: Record<SettingLevel, string> = {
  platform: 'platform default',
  country: 'country rules',
  workspace: 'business',
  branch: 'branch',
  property: 'property',
  vehicle_class: 'class',
  vehicle_model: 'model',
  vehicle: 'vehicle',
  channel: 'channel',
  rate_plan: 'rate plan',
  corporate: 'corporate account',
  booking: 'this booking',
};

/**
 * How "stricter" is measured for a legal bound:
 *  - higher: a bigger number is stricter (minimum driver age, deposit floor);
 *  - lower: a smaller number is stricter (maximum deposit hold days, maximum late fee);
 *  - subset: a list that is a subset is stricter (accepted licence countries);
 *  - true: `true` is stricter (e.g. "require IDP").
 */
export type Strictness = 'higher' | 'lower' | 'subset' | 'true';

export type SettingDef<T = unknown> = {
  key: string;
  context: string;
  label: string;
  description: string;
  schema: z.ZodType<T>;
  default: T;
  levels: readonly SettingLevel[];
  /** Roles that may edit it (at workspace level and below). */
  editRoles: readonly string[];
  locksAtConfirm: boolean;
  legal?: Strictness;
};

export type LayerValue = {
  level: SettingLevel;
  value: unknown;
  /** Which branch / class / booking this layer belongs to, for display ("Luxury"). */
  refLabel?: string;
  setBy?: string;
  setAt?: string;
  /** Booking-level overrides must carry a reason (enforced by the service; carried for display). */
  reason?: string;
};

export type Resolved<T = unknown> = {
  key: string;
  value: T;
  level: SettingLevel;
  refLabel?: string;
  setBy?: string;
  setAt?: string;
  /** Set when a more specific value was looser than the country bound and was clamped. */
  clamped?: { from: SettingLevel; attempted: unknown };
  /** Layers that were ignored because their value failed the schema or the level is not allowed. */
  ignored: { level: SettingLevel; why: 'invalid' | 'level_not_allowed' }[];
};

/** Is `candidate` at least as strict as `bound`? */
export function isAtLeastAsStrict(strictness: Strictness, candidate: unknown, bound: unknown): boolean {
  switch (strictness) {
    case 'higher':
      return typeof candidate === 'number' && typeof bound === 'number' && candidate >= bound;
    case 'lower':
      return typeof candidate === 'number' && typeof bound === 'number' && candidate <= bound;
    case 'true':
      return bound !== true || candidate === true;
    case 'subset': {
      if (!Array.isArray(candidate) || !Array.isArray(bound)) return false;
      const b = new Set(bound.map((x) => String(x).toUpperCase()));
      return candidate.every((x) => b.has(String(x).toUpperCase()));
    }
  }
}

export function resolveSetting<T>(def: SettingDef<T>, layers: readonly LayerValue[]): Resolved<T> {
  const ignored: Resolved['ignored'] = [];
  const valid: (LayerValue & { parsed: T })[] = [];
  for (const layer of layers) {
    if (layer.level !== 'platform' && layer.level !== 'country' && !def.levels.includes(layer.level)) {
      ignored.push({ level: layer.level, why: 'level_not_allowed' });
      continue;
    }
    const p = def.schema.safeParse(layer.value);
    if (!p.success) {
      ignored.push({ level: layer.level, why: 'invalid' });
      continue;
    }
    valid.push({ ...layer, parsed: p.data });
  }
  valid.sort((a, b) => LEVEL_RANK[a.level] - LEVEL_RANK[b.level]);

  const platform = valid.filter((l) => l.level === 'platform').at(-1);
  const country = valid.filter((l) => l.level === 'country').at(-1);
  const top = valid.at(-1);

  let result: Resolved<T> = top
    ? { key: def.key, value: top.parsed, level: top.level, refLabel: top.refLabel, setBy: top.setBy, setAt: top.setAt, ignored }
    : { key: def.key, value: platform?.parsed ?? def.default, level: 'platform', ignored };

  if (def.legal && country && result.level !== 'country' && !isAtLeastAsStrict(def.legal, result.value, country.parsed)) {
    result = {
      key: def.key,
      value: country.parsed,
      level: 'country',
      refLabel: country.refLabel,
      setBy: country.setBy,
      setAt: country.setAt,
      clamped: { from: result.level, attempted: result.value },
      ignored,
    };
  }
  return result;
}

/** "AED 3,000, from class Luxury, set by Sara" — the caller formats the value. */
export function explainSource(r: Pick<Resolved, 'level' | 'refLabel' | 'setBy' | 'clamped'>): string {
  const where = r.refLabel ? `${LEVEL_LABELS[r.level]} ${r.refLabel}` : LEVEL_LABELS[r.level];
  const who = r.setBy ? `, set by ${r.setBy}` : '';
  const clamp = r.clamped ? ` (the ${LEVEL_LABELS[r.clamped.from]} value was looser than the law allows)` : '';
  return `from ${where}${who}${clamp}`;
}

export class SettingsRegistry {
  private readonly defs = new Map<string, SettingDef<unknown>>();

  define<T>(def: SettingDef<T>): SettingDef<T> {
    if (!/^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)+$/.test(def.key)) throw new Error(`Setting keys look like "context.name": ${def.key}`);
    if (this.defs.has(def.key)) throw new Error(`Setting defined twice: ${def.key}`);
    const ok = def.schema.safeParse(def.default);
    if (!ok.success) throw new Error(`Default for ${def.key} fails its own schema`);
    for (const l of def.levels) if (!SETTING_LEVELS.includes(l)) throw new Error(`Unknown level ${l} on ${def.key}`);
    this.defs.set(def.key, def as SettingDef<unknown>);
    return def;
  }

  get(key: string): SettingDef<unknown> | undefined {
    return this.defs.get(key);
  }

  list(context?: string): SettingDef<unknown>[] {
    return [...this.defs.values()].filter((d) => !context || d.context === context).sort((a, b) => a.key.localeCompare(b.key));
  }

  resolve(key: string, layers: readonly LayerValue[]): Resolved {
    const def = this.defs.get(key);
    if (!def) throw new Error(`Unknown setting: ${key}`);
    return resolveSetting(def, layers);
  }

  /** Resolve every setting from a map of key → layers (missing keys resolve to their defaults). */
  resolveAll(layersByKey: Readonly<Record<string, readonly LayerValue[]>>, keys?: readonly string[]): Record<string, Resolved> {
    const out: Record<string, Resolved> = {};
    for (const key of keys ?? [...this.defs.keys()].sort()) out[key] = this.resolve(key, layersByKey[key] ?? []);
    return out;
  }

  /** Keys whose values lock at confirm (go into the booking's policy snapshot). */
  lockingKeys(): string[] {
    return [...this.defs.values()].filter((d) => d.locksAtConfirm).map((d) => d.key).sort();
  }

  /**
   * Validate a proposed change before saving: the level must be allowed, the role may edit it,
   * the value must pass the schema, and it may not loosen the country's legal bound.
   */
  checkChange(args: { key: string; level: SettingLevel; value: unknown; role: string; countryValue?: unknown }):
    | { ok: true; value: unknown }
    | { ok: false; error: 'unknown_setting' | 'level_not_allowed' | 'forbidden' | 'invalid' | 'looser_than_law'; message: string } {
    const def = this.defs.get(args.key);
    if (!def) return { ok: false, error: 'unknown_setting', message: `Unknown setting ${args.key}` };
    if (!def.levels.includes(args.level)) return { ok: false, error: 'level_not_allowed', message: `${def.label} can't be set per ${LEVEL_LABELS[args.level]}` };
    if (!def.editRoles.includes(args.role)) return { ok: false, error: 'forbidden', message: `Your role can't change ${def.label}` };
    const p = def.schema.safeParse(args.value);
    if (!p.success) return { ok: false, error: 'invalid', message: p.error.issues[0]?.message ?? 'Invalid value' };
    if (def.legal && args.countryValue !== undefined && !isAtLeastAsStrict(def.legal, p.data, args.countryValue)) {
      return { ok: false, error: 'looser_than_law', message: `${def.label} can't be looser than the country rule` };
    }
    return { ok: true, value: p.data };
  }
}

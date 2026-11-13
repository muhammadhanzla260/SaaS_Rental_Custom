/**
 * Versioned contracts between bounded contexts. A context publishes commands, queries and events with a
 * zod schema and a stable versioned name ("cars.ReservationConfirmed.v1"). A breaking change adds a new
 * version; the old one keeps working until no consumer uses it.
 *
 * Command metadata (permission, risk class) is what later generates the public API, webhooks and the
 * agent tools, so no hand-written tool can bypass a handler.
 */
import { z } from 'zod';

const NAME_RE = /^[a-z][a-z0-9]*(?:\.[a-z][a-z0-9]*)*\.[A-Z][A-Za-z0-9]*\.v[1-9]\d*$/;

/** Risk classes from the plan (section 11). Agents' autonomy policies are written against these. */
export const RISK_CLASSES = ['read', 'reversible_write', 'irreversible', 'money_movement', 'customer_message', 'pii_access'] as const;
export type RiskClass = (typeof RISK_CLASSES)[number];

export type ContractKind = 'command' | 'query' | 'event';

export type Contract<K extends ContractKind, S extends z.ZodType, R extends z.ZodType = z.ZodType> = {
  readonly kind: K;
  readonly name: string;
  readonly context: string;
  readonly version: number;
  readonly schema: S;
  readonly result?: R;
  readonly permission?: string;
  readonly risk: RiskClass;
  readonly description: string;
};

export type CommandContract<S extends z.ZodType = z.ZodType, R extends z.ZodType = z.ZodType> = Contract<'command', S, R>;
export type QueryContract<S extends z.ZodType = z.ZodType, R extends z.ZodType = z.ZodType> = Contract<'query', S, R>;
export type EventContract<S extends z.ZodType = z.ZodType> = Contract<'event', S>;

export function parseContractName(name: string): { context: string; type: string; version: number } {
  if (!NAME_RE.test(name)) throw new Error(`Contract name must look like "context.TypeName.v1": ${name}`);
  const parts = name.split('.');
  const version = Number(parts.pop()!.slice(1));
  const type = parts.pop()!;
  return { context: parts.join('.'), type, version };
}

function define<K extends ContractKind, S extends z.ZodType, R extends z.ZodType>(
  kind: K,
  name: string,
  def: { schema: S; result?: R; permission?: string; risk?: RiskClass; description: string },
): Contract<K, S, R> {
  const { context, version } = parseContractName(name);
  const risk = def.risk ?? (kind === 'command' ? 'reversible_write' : 'read');
  if (kind !== 'command' && risk !== 'read' && risk !== 'pii_access') throw new Error(`${name}: only commands can write`);
  if (kind === 'command' && !def.permission) throw new Error(`${name}: commands must name a permission`);
  return Object.freeze({ kind, name, context, version, schema: def.schema, result: def.result, permission: def.permission, risk, description: def.description });
}

export function defineCommand<S extends z.ZodType, R extends z.ZodType>(name: string, def: { schema: S; result?: R; permission: string; risk?: RiskClass; description: string }) {
  return define('command', name, def) as CommandContract<S, R>;
}

export function defineQuery<S extends z.ZodType, R extends z.ZodType>(name: string, def: { schema: S; result?: R; permission?: string; risk?: 'read' | 'pii_access'; description: string }) {
  return define('query', name, def) as QueryContract<S, R>;
}

export function defineEvent<S extends z.ZodType>(name: string, def: { schema: S; description: string }) {
  return define('event', name, def) as EventContract<S>;
}

/** The envelope an event travels in through the outbox. */
export type EventEnvelope<T = unknown> = {
  id: string;
  name: string;
  tenantId: string;
  occurredAt: string;
  /** Who caused it: a user, an agent principal, a partner or the system. */
  actor: { kind: 'user' | 'agent' | 'partner' | 'system' | 'customer'; id: string | null; onBehalfOf?: string | null };
  /** Aggregate the event is about ("cars.reservation:<uuid>"); events for one key are delivered in order. */
  key: string;
  payload: T;
};

/** Validate a payload against its event contract and wrap it. */
export function makeEvent<S extends z.ZodType>(
  contract: EventContract<S>,
  args: { id: string; tenantId: string; key: string; actor: EventEnvelope['actor']; payload: z.input<S>; occurredAt?: Date },
): EventEnvelope<z.output<S>> {
  const payload = contract.schema.parse(args.payload) as z.output<S>;
  return {
    id: args.id,
    name: contract.name,
    tenantId: args.tenantId,
    occurredAt: (args.occurredAt ?? new Date()).toISOString(),
    actor: args.actor,
    key: args.key,
    payload,
  };
}

/** A registry of contracts, so names are unique and consumers can look up a schema by name. */
export class ContractRegistry {
  private readonly byName = new Map<string, Contract<ContractKind, z.ZodType>>();

  register<C extends Contract<ContractKind, z.ZodType>>(c: C): C {
    if (this.byName.has(c.name)) throw new Error(`Contract registered twice: ${c.name}`);
    this.byName.set(c.name, c);
    return c;
  }

  get(name: string): Contract<ContractKind, z.ZodType> | undefined {
    return this.byName.get(name);
  }

  list(kind?: ContractKind): Contract<ContractKind, z.ZodType>[] {
    return [...this.byName.values()].filter((c) => !kind || c.kind === kind).sort((a, b) => a.name.localeCompare(b.name));
  }

  /** Parse an incoming payload by contract name; throws if the name is unknown or the payload is invalid. */
  parse(name: string, payload: unknown): unknown {
    const c = this.byName.get(name);
    if (!c) throw new Error(`Unknown contract: ${name}`);
    return c.schema.parse(payload);
  }
}

/**
 * Settings and rules as versioned data (plan section 7). Every change is a draft first; publishing
 * supersedes the previous live value (never edits it), and a value can be scheduled with an effective
 * date. The resolver in @rental/kernel turns stored layers into one value with its provenance.
 */
import { and, asc, eq, inArray, isNull, lte, sql } from 'drizzle-orm';
import { parseRules, ruleSchema, type LayerValue, type Rule, type SettingLevel, type SettingsRegistry } from '@rental/kernel';
import { withTenant, type AnyDb, type TxOf } from '@rental/platform-db';
type Db = AnyDb;
type Tx = TxOf<AnyDb>;
import { ruleVersions, settingValues } from '@rental/platform-db/schema';
import { audit, type Actor } from '../../audit/contract';
import { OrgError } from '../../errors/contract';

type StoredLevel = Exclude<SettingLevel, 'platform' | 'country'>;

export type SettingDraftInput = { key: string; level: StoredLevel; refId?: string; value: unknown; reason?: string; effectiveFrom?: Date };

/**
 * Save (or replace) the draft for one key at one place. Checked against the registry: allowed level,
 * the editor's role, the schema, and the country's legal bound (only stricter).
 */
export function saveSettingDraft(db: Db, tenantId: string, actor: Actor & { role: string }, registry: SettingsRegistry, input: SettingDraftInput, countryValue?: unknown) {
  return withTenant(db, tenantId, async (tx) => {
    const check = registry.checkChange({ key: input.key, level: input.level, value: input.value, role: actor.role, countryValue });
    if (!check.ok) throw new OrgError(check.message, check.error === 'forbidden' ? 'forbidden' : 'invalid');
    if (input.level === 'booking' && !input.reason?.trim()) throw new OrgError('A one-off change on a booking needs a reason.', 'invalid');
    const refId = input.refId ?? '';
    await tx.delete(settingValues).where(and(eq(settingValues.key, input.key), eq(settingValues.level, input.level), eq(settingValues.refId, refId), eq(settingValues.status, 'draft')));
    const [row] = await tx
      .insert(settingValues)
      .values({ tenantId, key: input.key, level: input.level, refId, value: (check.value === null ? sql`'null'::jsonb` : check.value) as never, reason: input.reason?.trim() || null, effectiveFrom: input.effectiveFrom ?? new Date(), setByUserId: actor.userId ?? null })
      .returning();
    await audit(tx, tenantId, actor, { type: 'setting', id: row!.id }, 'setting.draft_saved', { key: input.key, level: input.level, refId, value: check.value });
    return row!;
  });
}

/** Publish drafts. Each supersedes the live value with the same effective date at the same place. */
export function publishSettingDrafts(db: Db, tenantId: string, actor: Actor, ids: readonly string[]) {
  return withTenant(db, tenantId, async (tx) => {
    if (!ids.length) return [];
    const drafts = await tx.select().from(settingValues).where(and(inArray(settingValues.id, [...ids]), eq(settingValues.status, 'draft'))).for('update');
    if (drafts.length !== ids.length) throw new OrgError('Some drafts were already published or discarded.', 'conflict');
    const now = new Date();
    const out = [];
    for (const d of drafts) {
      // Only the live value with the same effective date is replaced. Earlier-dated values stay live:
      // a value scheduled for March must not wipe today's value before March (the loader picks the
      // latest effective value at any moment).
      await tx
        .update(settingValues)
        .set({ supersededAt: now })
        .where(
          and(
            eq(settingValues.key, d.key),
            eq(settingValues.level, d.level),
            eq(settingValues.refId, d.refId),
            eq(settingValues.status, 'published'),
            isNull(settingValues.supersededAt),
            eq(settingValues.effectiveFrom, d.effectiveFrom),
          ),
        );
      const [p] = await tx.update(settingValues).set({ status: 'published', publishedAt: now, publishedByUserId: actor.userId ?? null }).where(eq(settingValues.id, d.id)).returning();
      await audit(tx, tenantId, actor, { type: 'setting', id: d.id }, 'setting.published', { key: d.key, level: d.level, refId: d.refId, value: d.value, effectiveFrom: d.effectiveFrom });
      out.push(p!);
    }
    return out;
  });
}

/**
 * The stored layers for some keys, as of a moment, at the places that apply to this context
 * (workspace always; a branch, class, vehicle or booking when given). Platform and country layers
 * come from code (country packs), not from here.
 */
export async function loadSettingLayers(
  tx: Tx,
  keys: readonly string[],
  places: Partial<Record<StoredLevel, string>>,
  at: Date = new Date(),
): Promise<Record<string, LayerValue[]>> {
  if (!keys.length) return {};
  const placeFilter = [sql`(level = 'workspace' and ref_id = '')`];
  for (const [level, ref] of Object.entries(places)) if (ref) placeFilter.push(sql`(level = ${level} and ref_id = ${ref})`);
  const rows = await tx
    .select()
    .from(settingValues)
    .where(
      and(
        inArray(settingValues.key, [...keys]),
        eq(settingValues.status, 'published'),
        isNull(settingValues.supersededAt),
        lte(settingValues.effectiveFrom, at),
        sql`(${sql.join(placeFilter, sql` or `)})`,
      ),
    )
    .orderBy(asc(settingValues.effectiveFrom));
  const out: Record<string, LayerValue[]> = {};
  // Latest effective value per key + place wins (rows are sorted by effective date).
  const latest = new Map<string, (typeof rows)[number]>();
  for (const r of rows) latest.set(`${r.key}|${r.level}|${r.refId}`, r);
  for (const r of latest.values()) {
    (out[r.key] ??= []).push({ level: r.level as SettingLevel, value: r.value, setBy: r.setByUserId ?? undefined, setAt: r.publishedAt?.toISOString(), reason: r.reason ?? undefined });
  }
  return out;
}

// --- rules ----------------------------------------------------------------------------------------

/** Save a rule as a new draft version (validated). */
export function saveRuleDraft(db: Db, tenantId: string, actor: Actor, rule: Rule, effectiveFrom?: Date) {
  return withTenant(db, tenantId, async (tx) => {
    const parsed = ruleSchema.safeParse(rule);
    if (!parsed.success) throw new OrgError(parsed.error.issues[0]?.message ?? 'Invalid rule', 'invalid');
    const r = parsed.data;
    await tx.delete(ruleVersions).where(and(eq(ruleVersions.ruleId, r.id), eq(ruleVersions.status, 'draft')));
    const [{ v }] = (await tx.select({ v: sql<number>`coalesce(max(version), 0)::int` }).from(ruleVersions).where(eq(ruleVersions.ruleId, r.id))) as [{ v: number }];
    const [row] = await tx
      .insert(ruleVersions)
      .values({ tenantId, ruleId: r.id, version: v + 1, code: r.code, name: r.name, definition: r as never, effectiveFrom: effectiveFrom ?? new Date(), createdByUserId: actor.userId ?? null })
      .returning();
    await audit(tx, tenantId, actor, { type: 'rule', id: row!.id }, 'rule.draft_saved', { ruleId: r.id, version: v + 1, code: r.code });
    return row!;
  });
}

export function publishRule(db: Db, tenantId: string, actor: Actor, ruleId: string) {
  return withTenant(db, tenantId, async (tx) => {
    const [draft] = await tx.select().from(ruleVersions).where(and(eq(ruleVersions.ruleId, ruleId), eq(ruleVersions.status, 'draft'))).for('update').limit(1);
    if (!draft) throw new OrgError('There is no draft of this rule to publish.', 'not_found');
    const now = new Date();
    await tx.update(ruleVersions).set({ supersededAt: now }).where(and(eq(ruleVersions.ruleId, ruleId), eq(ruleVersions.status, 'published'), isNull(ruleVersions.supersededAt)));
    const [p] = await tx.update(ruleVersions).set({ status: 'published', publishedAt: now, publishedByUserId: actor.userId ?? null }).where(eq(ruleVersions.id, draft.id)).returning();
    await audit(tx, tenantId, actor, { type: 'rule', id: draft.id }, 'rule.published', { ruleId, version: draft.version, code: draft.code });
    return p!;
  });
}

/** The live rules, validated, ready for evaluateRules. */
export async function loadPublishedRules(tx: Tx, at: Date = new Date()): Promise<Rule[]> {
  const rows = await tx
    .select({ definition: ruleVersions.definition })
    .from(ruleVersions)
    .where(and(eq(ruleVersions.status, 'published'), isNull(ruleVersions.supersededAt), lte(ruleVersions.effectiveFrom, at)));
  return parseRules(rows.map((r) => r.definition)) as Rule[];
}

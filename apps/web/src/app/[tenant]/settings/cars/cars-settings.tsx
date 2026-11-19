'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState, useTransition } from 'react';
import { Button, Card, CardHeader, Input, Notice, PageTitle, Pill, Select, useToast } from '@/components/kit';
import { applyPresetAction, previewImpactAction, saveCarsSettingAction } from '@/server/actions/cars';

export type SettingRow = {
  key: string;
  label: string;
  description: string;
  display: string;
  raw: string;
  source: string;
  law: string | null;
  editable: boolean;
  kind: 'money' | 'number' | 'nullable_number' | 'boolean' | 'choice' | 'percent_bp';
  choices: { value: string; label: string }[];
};

type PresetCard = { code: string; name: string; description: string; classes: string; rules: number; applied: boolean };

export function CarsSettings({
  slug, enabled, country, currency, presets, rows, rules, canEdit,
}: {
  slug: string;
  enabled: boolean;
  country: string | null;
  currency: string;
  presets: PresetCard[];
  rows: SettingRow[];
  rules: { ruleId: string; code: string; name: string; version: number }[];
  canEdit: boolean;
}) {
  const router = useRouter();
  const toast = useToast();
  const [pending, start] = useTransition();
  const [editing, setEditing] = useState<string | null>(null);
  const [draft, setDraft] = useState('');
  const [impact, setImpact] = useState<string | null>(null);

  const apply = (code: string) =>
    start(async () => {
      const r = await applyPresetAction(slug, code);
      if (!r.ok) return toast(r.error, 'error');
      toast(`Preset applied: ${r.data?.summary}`);
      router.refresh();
    });

  const preview = (key: string) =>
    start(async () => {
      const r = await previewImpactAction(slug, { key, value: draft });
      if (!r.ok) return toast(r.error, 'error');
      setImpact(r.data!.checked === 0 ? 'No bookings in the last 30 days to compare.' : `Would change the price, deposit or decision of ${r.data!.affected} of ${r.data!.checked} bookings from the last 30 days.`);
    });

  const save = (key: string) =>
    start(async () => {
      const r = await saveCarsSettingAction(slug, { key, value: draft });
      if (!r.ok) return toast(r.error, 'error');
      toast(r.message ?? 'Saved');
      setEditing(null);
      router.refresh();
    });

  return (
    <main id="main" className="mx-auto flex w-full max-w-[1040px] flex-col gap-6 px-[var(--gutter)] py-6">
      <PageTitle
        title="Car rental"
        sub="Rules and settings for renting cars. Each value shows where it comes from; country rules can only be made stricter."
        actions={enabled ? <Link href={`/${slug}/settings/cars/test-bench`} className="text-sm font-semibold text-accent-text hover:underline">Open the rule test bench →</Link> : undefined}
      />

      {!country && <Notice kind="warning">Car rental is available for workspaces in the UAE, Qatar, Oman and the US. Set the business country in Workspace &amp; brand first.</Notice>}

      {country && (
        <Card className="p-5">
          <CardHeader
            title={enabled ? 'Presets' : 'Turn on car rental'}
            sub={enabled ? 'Add another preset: it only fills what is missing and never overwrites your changes.' : `Start from a preset for ${country}. It switches car rental on and fills classes, rates, extras, protection, settings and rules, all editable.`}
          />
          {presets.length === 0 ? (
            <p className="mt-3 text-sm text-fg-2">No preset prices in {currency} yet.</p>
          ) : (
            <ul className="mt-4 grid gap-3 sm:grid-cols-2">
              {presets.map((p) => (
                <li key={p.code} className="flex flex-col gap-2 rounded-[var(--radius-control)] border border-subtle p-4">
                  <p className="font-semibold text-fg">{p.name}</p>
                  <p className="text-sm text-fg-2">{p.description}</p>
                  <p className="text-[13px] text-fg-3">Classes: {p.classes} · {p.rules} rules</p>
                  {p.applied ? (
                    <Pill tone="success" className="self-start">In use</Pill>
                  ) : canEdit && (
                    <Button size="sm" variant={enabled ? 'secondary' : 'primary'} className="mt-1 self-start" pending={pending} onClick={() => apply(p.code)}>
                      {enabled ? 'Add this preset' : 'Use this preset'}
                    </Button>
                  )}
                </li>
              ))}
            </ul>
          )}
        </Card>
      )}

      {enabled && (
        <Card className="overflow-hidden">
          <div className="p-5 pb-3">
            <CardHeader title="Settings for the whole business" sub="A branch, a class or a single booking can override these. Changes apply to new bookings; confirmed bookings keep the terms they were sold under." />
          </div>
          <ul className="divide-y divide-subtle">
            {rows.map((r) => (
              <li key={r.key} className="flex flex-col gap-2 px-5 py-3 sm:flex-row sm:items-center sm:gap-4">
                <div className="min-w-0 flex-1">
                  <p className="text-sm font-semibold text-fg">{r.label}</p>
                  <p className="text-[13px] text-fg-2">{r.description}</p>
                  {r.law && <p className="text-[12px] font-medium text-warning-fg">{r.law}</p>}
                </div>
                {editing === r.key ? (
                  <div className="flex flex-wrap items-center gap-2">
                    {r.kind === 'boolean' ? (
                      <Select aria-label={r.label} value={draft} onChange={(e) => setDraft(e.target.value)}>
                        <option value="true">Yes</option>
                        <option value="false">No</option>
                      </Select>
                    ) : r.kind === 'choice' ? (
                      <Select aria-label={r.label} value={draft} onChange={(e) => setDraft(e.target.value)}>
                        {r.choices.map((c) => (
                          <option key={c.value} value={c.value}>{c.label}</option>
                        ))}
                      </Select>
                    ) : (
                      <Input aria-label={r.label} value={draft} onChange={(e) => setDraft(e.target.value)} inputMode="decimal" className="w-32" placeholder={r.kind === 'nullable_number' ? 'Unlimited' : ''} />
                    )}
                    {r.kind === 'money' && <span className="text-[13px] text-fg-2">{currency}</span>}
                    {r.kind === 'percent_bp' && <span className="text-[13px] text-fg-2">%</span>}
                    <Button size="sm" variant="secondary" disabled={pending} onClick={() => preview(r.key)}>Preview impact</Button>
                    <Button size="sm" pending={pending} onClick={() => save(r.key)}>Save</Button>
                    <Button size="sm" variant="ghost" onClick={() => { setEditing(null); setImpact(null); }}>Cancel</Button>
                    {impact && <p className="basis-full text-[13px] text-fg-2" data-testid="impact">{impact}</p>}
                  </div>
                ) : (
                  <div className="flex items-center gap-3 sm:justify-end">
                    <div className="text-end">
                      <p className="mono text-sm font-semibold text-fg">{r.display}</p>
                      <p className="text-[12px] text-fg-3">from {r.source}</p>
                    </div>
                    {r.editable && (
                      <Button size="sm" variant="secondary" onClick={() => { setEditing(r.key); setDraft(r.raw); setImpact(null); }} aria-label={`Change ${r.label}`}>
                        Change
                      </Button>
                    )}
                  </div>
                )}
              </li>
            ))}
          </ul>
        </Card>
      )}

      {enabled && (
        <Card className="p-5">
          <CardHeader title="Booking rules" sub="Rules are data: a condition over the booking, then effects (deny, approval, documents, fees). Try them on a sample booking in the test bench." />
          {rules.length === 0 ? (
            <p className="mt-3 text-sm text-fg-2">No rules yet.</p>
          ) : (
            <ul className="mt-3 flex flex-col gap-2">
              {rules.map((r) => (
                <li key={r.ruleId} className="flex items-center justify-between gap-3 rounded-[var(--radius-control)] bg-sunken px-3 py-2">
                  <span className="min-w-0 text-sm text-fg">{r.name}</span>
                  <span className="flex shrink-0 items-center gap-2">
                    <span className="mono text-[12px] text-fg-3">{r.code}</span>
                    <Pill tone="success">v{r.version}</Pill>
                  </span>
                </li>
              ))}
            </ul>
          )}
        </Card>
      )}
    </main>
  );
}

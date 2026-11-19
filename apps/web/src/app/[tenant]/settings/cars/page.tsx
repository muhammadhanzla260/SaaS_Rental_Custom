import { CHOICE_LABELS, PRESETS } from '@rental/cars';
import { carsSettingsView, listClasses } from '@rental/cars/server';
import { format, money, percentLabel, toMajorString } from '@rental/kernel';
import { db } from '@/server/db';
import { pageContext } from '@/server/guards';
import { CarsSettings, type SettingRow } from './cars-settings';

export const metadata = { title: 'Car rental settings' };

export default async function CarsSettingsPage({ params }: { params: Promise<{ tenant: string }> }) {
  const { tenant: slug } = await params;
  const ctx = await pageContext(slug, 'rules.manage');
  const enabled = ctx.tenant.verticals.includes('cars');
  const view = await carsSettingsView(db, ctx.tenant.id);
  const fm = (amount: number) => format(money(amount, view.currency), ctx.tenant.locale);
  const show = (s: (typeof view.settings)[number], v: unknown): string => {
    if (v === null || v === undefined) return s.kind === 'nullable_number' ? 'Unlimited' : '—';
    if (s.kind === 'money') return fm(v as number);
    if (s.kind === 'boolean') return v ? 'Yes' : 'No';
    if (s.kind === 'percent_bp') return percentLabel(Number(v));
    if (s.kind === 'choice') return CHOICE_LABELS[String(v)] ?? String(v);
    const unit = { km: ' km', days: ' days', minutes: ' min', hours: ' h', years: ' years', percent: '%' }[s.unit] ?? '';
    if (s.key === 'cars.max_driver_age' && v === 0) return 'No limit';
    return `${Number(v).toLocaleString()}${unit}`;
  };
  const rows: SettingRow[] = view.settings.map((s) => ({
    key: s.key,
    label: s.label,
    description: s.description,
    display: show(s, s.value),
    raw: s.value === null ? '' : s.kind === 'money' ? toMajorString(money(s.value as number, view.currency)) : s.kind === 'percent_bp' ? String(Number(s.value) / 100) : String(s.value),
    source: s.clamped ? 'country rules (legal cap)' : s.level === 'workspace' ? `business${s.setBy === 'preset' ? ' (preset)' : ''}` : s.level === 'country' ? `country rules${view.country ? ` (${view.country})` : ''}` : 'platform default',
    law: s.legal && s.countryValue !== null ? `${s.legal === 'higher' ? 'At least' : s.legal === 'lower' ? 'At most' : 'Country'} ${show(s, s.countryValue)} by law` : null,
    editable: s.workspaceEditable && !ctx.readOnly,
    kind: s.kind,
    choices: s.choices.map((c) => ({ value: c, label: CHOICE_LABELS[c] ?? c })),
  }));
  // A preset whose classes are all in the workspace is already applied: say so, don't offer it again (AM-18).
  const have = new Set((enabled ? await listClasses(db, ctx.tenant.id) : []).map((c) => c.code));
  const presets = Object.values(PRESETS)
    .filter((p) => p.currency === ctx.tenant.currency)
    .map((p) => ({ code: p.code, name: p.name, description: p.description, classes: p.classes.map((c) => c.name).join(', '), rules: p.rules.length, applied: p.classes.every((c) => have.has(c.code)) }));
  return (
    <CarsSettings
      slug={slug}
      enabled={enabled}
      country={view.country}
      currency={view.currency}
      presets={presets}
      rows={rows}
      rules={view.rules}
      canEdit={!ctx.readOnly}
    />
  );
}

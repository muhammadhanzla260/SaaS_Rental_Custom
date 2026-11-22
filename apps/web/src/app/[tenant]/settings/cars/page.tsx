import { CHOICE_LABELS, PRESETS } from '@rental/cars';
import { carsSettingsView, listClasses, onlineBranches } from '@rental/cars/server';
import { ShareLink } from '@/components/share-link';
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
  // The public booking page (QA DR-29): its link to share once a branch takes online bookings.
  const online = enabled ? await onlineBranches(db, ctx.tenant.id) : [];
  const bookUrl = `${(process.env.APP_URL || process.env.BETTER_AUTH_URL || 'http://localhost:3000').replace(/\/$/, '')}/book/${slug}`;
  return (
    <>
    {enabled && (
      <div className="mx-auto w-full max-w-[1100px] px-[var(--gutter)] pt-6" data-testid="booking-page-card">
        <div className="rounded-[var(--radius-card)] border border-subtle bg-surface p-5">
          <p className="font-semibold text-fg">Your online booking page</p>
          {online.length ? (
            <>
              <p className="mb-3 mt-1 text-sm text-fg-2">Open at {online.map((b) => `${b.name} (${b.mode === 'instant' ? 'instant' : 'requests'})`).join(', ')}. Share it on your website, Instagram or WhatsApp.</p>
              <ShareLink url={bookUrl} message="Book your car online:" />
            </>
          ) : (
            <p className="mt-1 text-sm text-fg-2">Customers can book online once you set <strong>Online booking</strong> below to requests or instant.</p>
          )}
        </div>
      </div>
    )}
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
    </>
  );
}

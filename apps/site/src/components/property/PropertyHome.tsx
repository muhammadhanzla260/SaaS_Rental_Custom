'use client';

/**
 * Property management page on the website (renthatch.org/property). Ported from the v7 design board (P1).
 * Only "Log in" leaves the website for the property app; every other call to action stays here
 * (early-access form in the `children` slot, demo, contact).
 * Rules: calm and exact about money; no prices, testimonials, customer counts, AI or "runs itself" wording.
 * All names and addresses are invented.
 */
import { useEffect, useState, type ReactNode } from 'react';
import './property-home.css';

const SITE = '';
const PROPERTY_APP = ((import.meta.env.PUBLIC_PROPERTY_APP_URL as string | undefined) ?? 'https://property.renthatch.org').replace(/\/$/, '');
/** The only link into the property app. */
const SIGN_IN = `${PROPERTY_APP}/sign-in`;
const ACCESS = '#access';
const HOME = '/property';
const DEMO = '/demo?rents=property';
const CONTACT = '/contact?topic=sales';

const IC = {
  check: 'M4 12.5 9.5 18 20 7', shield: 'M12 3l8 3v6c0 4.5-3.2 7.8-8 9-4.8-1.2-8-4.5-8-9V6z',
  scale: 'M12 4v16M5 8h14M7 8l-3 6h6zM17 8l-3 6h6z', home: 'M3 11.2 12 4l9 7.2V21H3zM9 21v-6h6v6',
  user: 'M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM4 21c1-4 4.2-6 8-6s7 2 8 6',
  key: 'M14 10a4 4 0 1 0-3.5 4L4 20.5V22h3v-2h2v-2h2l1.5-1.5', wrench: 'M14.7 6.3a4 4 0 0 0-5.4 5.4L3 18l3 3 6.3-6.3a4 4 0 0 0 5.4-5.4l-2.5 2.5-2.4-.6-.6-2.4z',
  bank: 'M3 10 12 4l9 6M5 10v9M19 10v9M9 10v9M15 10v9M3 21h18', doc: 'M6 3h8l4 4v14H6zM14 3v4h4M9 13h6M9 17h4',
  card: 'M3 6h18v12H3zM3 10h18M7 15h4', eye: 'M2 12s3.5-6 10-6 10 6 10 6-3.5 6-10 6-10-6-10-6zM12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6z',
  lock: 'M6 11h12v9H6zM9 11V8a3 3 0 0 1 6 0v3', clock: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM12 7v5l3 2',
  build: 'M4 21V7l7-3v17M11 21V9l9 3v9M4 21h17M7 11h1M7 15h1M15 14h1M15 18h1',
  chart: 'M4 20V10M10 20V4M16 20v-7M22 20H2', cam: 'M4 8h4l2-3h4l2 3h4v11H4zM12 17a4 4 0 1 0 0-8 4 4 0 0 0 0 8z',
  sign: 'M4 18h16M5 14l9-9 4 4-9 9H5z', users: 'M9 11a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM3 20c.7-3 3-4.5 6-4.5s5.3 1.5 6 4.5M17 11a3 3 0 1 0 0-6M18 15.5c2 .6 3.3 2 3.5 4.5',
  event: 'M4 20V10l2.5-3L9 10V8l3-3 3 3v2l2.5-3L20 10v10zM10 20v-4a2 2 0 0 1 4 0v4', car: 'M4 16v-4l2-5h12l2 5v4M4 16h16M7 16v2M17 16v2M6.5 12h11',
  hand: 'M3 13h4l3 3h4M20 10l-6 6-2 2H3M14 10V5a1.5 1.5 0 1 1 3 0v5',
};
const MINT = '#7FE3BE', VOLT = '#D4FF3A', AMB = '#F5B04C', MUT = '#90A69D', GREEN = '#0F6B4F';
type Row = { l: string; s: string; v: string; vc?: string; fw?: number; fs?: number; dc?: string };
const R = (l: string, s: string, v: string, o: Partial<Row> = {}): Row => ({ l, s, v, ...o });
const BIG = { fw: 700, fs: 19, vc: VOLT };

function Svg({ d, size = 22, stroke = 'currentColor', w = 2 }: { d: string; size?: number; stroke?: string; w?: number }) {
  return <svg width={size} height={size} viewBox="0 0 24 24" aria-hidden="true" style={{ flex: 'none' }}><path d={d} fill="none" stroke={stroke} strokeWidth={w} strokeLinecap="round" strokeLinejoin="round" /></svg>;
}
function Mark({ size = 34 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 48 48" aria-hidden="true" style={{ flex: 'none' }}>
      <rect width="48" height="48" rx="12" fill="#0B0D12" />
      {size > 32 && <><defs><linearGradient id="ph-beam" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stopColor={VOLT} stopOpacity=".5" /><stop offset="1" stopColor={VOLT} stopOpacity="0" /></linearGradient></defs><path d="M12.5 36h23l6 8h-35z" fill="url(#ph-beam)" /></>}
      <path d="M12.5 36V21.5a11.5 11.5 0 0 1 23 0V36z" fill={VOLT} />
      <path d="M12.5 36 21 32.6V13.3A11.5 11.5 0 0 0 12.5 21.5z" fill="#3A4A10" />
    </svg>
  );
}
function RowLine({ r, i = 0 }: { r: Row; i?: number }) {
  return (
    <div className="row" style={{ animationDelay: `${i * 90}ms` }}>
      <span style={{ display: 'flex', alignItems: 'center', gap: 11, minWidth: 0 }}>
        {r.dc && <svg width="9" height="11" viewBox="12 9 24 28" aria-hidden="true" style={{ flex: 'none' }}><path d="M12.5 36V21.5a11.5 11.5 0 0 1 23 0V36z" fill={r.dc} /></svg>}
        <span className="rs"><span>{r.l}</span><span>{r.s}</span></span>
      </span>
      <span style={{ fontWeight: r.fw ?? 500, fontSize: r.fs ?? 15, color: r.vc ?? '#E7EFEB', whiteSpace: 'nowrap' }}>{r.v}</span>
    </div>
  );
}

/* ---------- data (from the design) ---------- */
type Side = 'manager' | 'owner' | 'tenant' | 'vendor';
const SIDES: [Side, string, string][] = [['manager', 'Manager', IC.build], ['owner', 'Owner', IC.user], ['tenant', 'Tenant', IC.home], ['vendor', 'Vendor', IC.wrench]];
type Stage = { w: number; phone: boolean; title: string; sub: string; badge: string; rows: Row[]; acts: [string, string, string][]; floats: [string, string, string, 'left' | 'right', string, string][] };
const STAGE: Record<Side, Stage> = {
  manager: { w: 440, phone: false, title: 'October rent', sub: '214 Maple St · owner Dana Whitfield', badge: 'Statement ready',
    rows: [R('Rent collected', 'Paid 3 October', '$1,850.00'), R('Management fee 8%', 'Earned when the rent cleared', '-$148.00', { vc: MUT }), R('Plumbing repair', 'Invoice attached', '-$120.00', { vc: MUT }), R('Owner receives', 'Payout on the 10th', '$1,582.00', BIG)],
    acts: [], floats: [['Rent cleared', IC.check, '-5%', 'left', '-13%', '0s'], ['Payout approved by 2 people', IC.shield, '44%', 'right', '-19%', '1.2s'], ['Trust account matched', IC.scale, '96%', 'left', '-9%', '2.4s']] },
  owner: { w: 430, phone: false, title: 'Owner portal', sub: 'Dana Whitfield · 2 homes', badge: '1 to approve',
    rows: [R('Held for you', 'Ready to pay out', '$2,410.00', BIG), R('Still clearing', 'Clears 12 October', '$1,850.00', { vc: MUT }), R('Water heater', 'Waiting for your approval', '$640.00', { vc: AMB, fw: 700 }), R('September statement', 'PDF, sent 2 October', 'Open', { vc: MINT })],
    acts: [['Approve repair', MINT, '#06231A'], ['Download statement', 'rgba(255,255,255,.08)', '#E7EFEB']],
    floats: [['A repair needs your yes', IC.wrench, '-6%', 'right', '-16%', '0s'], ['Statement sent', IC.doc, '92%', 'left', '-11%', '1.6s']] },
  tenant: { w: 300, phone: true, title: 'Tenant portal', sub: '214 Maple St · Apt 2', badge: '',
    rows: [R('Balance due', 'Due 1 November', '$1,850.00', BIG), R('Autopay', 'Runs on the 1st', 'On', { vc: MINT, fw: 700 }), R('Deposit held', 'In the trust account', '$1,850.00', { vc: MUT })],
    acts: [['Pay $1,850.00', VOLT, '#0B0D12'], ['Report a repair', 'rgba(255,255,255,.08)', '#E7EFEB']],
    floats: [['Paid on time, 11 months', IC.check, '4%', 'left', '-58%', '0s'], ['Deposit held in trust', IC.lock, '72%', 'right', '-52%', '1.4s']] },
  vendor: { w: 300, phone: true, title: 'Can you take this job?', sub: 'Private link · no account needed', badge: '',
    rows: [R('Water heater', '214 Maple St', 'Today'), R('Your estimate', 'Parts and labour', '$640.00', { fw: 700 }), R('Visit time', 'Thursday, 9-11am', 'Set'), R('Photos', 'Before and after', '4'), R('Invoice', 'Send when the job is done', '-', { vc: MUT })],
    acts: [['Accept', MINT, '#06231A'], ['Decline', 'rgba(255,255,255,.08)', '#E7EFEB']],
    floats: [['Insurance on file', IC.shield, '4%', 'right', '-50%', '0s'], ['Photos uploaded', IC.cam, '92%', 'left', '-40%', '1.5s']] },
};
const GLOW: Record<Side, [string, string]> = { manager: ['#0F6B4F', '#1E7A5C'], owner: ['#0E7490', '#0F6B4F'], tenant: ['#0F6B4F', '#D4FF3A'], vendor: ['#1E7A5C', '#0A4A38'] };
const STRIP = ['Rent collection', 'Security deposits', 'Owner statements', 'Trust reconciliation', 'Work orders', 'Inspections', 'Rental listings', 'Applications', 'E-signed leases', 'Renewals', 'Move-outs', '1099 report'];
const PAINS: [string, string, string, string][] = [
  ['“Does the trust account actually balance?”', 'Match it to the bank every month. Owners cannot be paid until last month is closed.', 'Month end', IC.scale],
  ['Paid the owner, then the rent check bounced.', 'Only cleared money can be paid out. A check stays on hold until you mark it cleared.', 'Rent', IC.card],
  ['A “new bank details” email nearly cost you $12,000.', 'A bank account is used only after a second person confirms it by phone, on a number you already trust.', 'Owner payouts', IC.bank],
  ['“Who approved this $900 repair?”', 'Costs above the owner’s limit wait for the owner. Above the company limit, for a second team member.', 'Maintenance', IC.wrench],
  ['The deposit refund deadline slipped by.', 'Recording a move-out starts the refund deadline. Deductions are listed and a second person approves.', 'Move-out', IC.clock],
  ['“Where’s my money?” calls on the 10th.', 'Owners see what is held, what is clearing, payments and monthly statements in their own portal.', 'Owner portal', IC.user],
];
const KINDS: [string, string, string[], string, string, string][] = [
  ['Single-family homes', 'One owner, one home, one tenant, and a statement that explains every line.', ['Owner statements', 'Move-in photos', 'Autopay'], IC.home, '#E3F5EC', '#0B6145'],
  ['Small apartment buildings', 'Several units under one roof, each with its own lease, deposit and work orders.', ['Unit ledgers', 'Shared vendors', 'Renewals'], IC.build, '#E6ECFF', '#233FB8'],
  ['Brokerages with trust accounts', 'Client money kept apart, matched to the bank, with two people on every release.', ['Trust ledger', 'Two-person release', 'Audit history'], IC.scale, '#F1EAFE', '#5B2DB0'],
  ['Owner-managers growing a portfolio', 'Your own doors today, other people’s doors next year, on the same books.', ['Portfolio view', 'Fee rules', '1099 report'], IC.chart, '#FFF1DC', '#8A4A00'],
];
const STEPS: [string, string, string, string, [string, string, string], Row[], string][] = [
  ['Lease it', 'List a home, take applications online, screen, approve, e-sign and move in.', 'Oak Street, 2 bed', 'Listed 4 days ago', ['Listed', 'rgba(127,227,190,.14)', MINT],
    [R('Listing', '12 photos · $1,850 a month', 'Live', { vc: MINT, dc: MINT }), R('Applications', '3 received, 1 screened', '3', { dc: '#6EA8FF' }), R('Approved', 'Criteria shown and accepted', 'J. Alvarez', { dc: MINT }), R('Lease', 'Sent for e-signature', 'Signed', { vc: MINT, fw: 700, dc: MINT })],
    'Every applicant sees the same written criteria, and the system keeps the proof they saw it.'],
  ['Collect rent', 'Bill rent and deposits, record checks and transfers, or take payment online.', 'November rent', '18 homes billed', ['On hold until cleared', 'rgba(245,176,76,.16)', AMB],
    [R('Billed', 'Sent 25 October', '$33,300.00'), R('Paid online', '11 tenants', '$20,350.00', { vc: MINT }), R('Check received', '214 Maple St', '$1,850.00', { vc: AMB, fw: 700 }), R('Still owed', '2 tenants, in grace', '$3,700.00', { vc: MUT })],
    'A check sits on hold until you mark it cleared, so it can never be paid out early.'],
  ['Fix things', 'Take the report, get the approval, send the vendor a private link, keep the photos.', 'Work order #418', 'Water heater · 214 Maple St', ['Owner approved', 'rgba(127,227,190,.14)', MINT],
    [R('Reported', 'Tenant, Tuesday 7:42pm', '0h', { dc: MINT }), R('Owner approval', 'Over the $500 limit', '+3h', { dc: MINT }), R('Vendor accepted', 'Private job link', '+5h', { dc: MINT }), R('Fixed, photos added', 'Tenant confirmed', '+28h', { vc: MINT, fw: 700, dc: MINT }), R('Invoice matched', 'Set aside from owner funds', '$640.00', { dc: '#3F4C46' })],
    'The time it was first reported is recorded once and never changes.'],
  ['Pay owners', 'Move your fees, prepare the batch, have a second person approve, then send it.', 'Payout batch · 10 November', '14 owners', ['Waiting for second approval', 'rgba(245,176,76,.16)', AMB],
    [R('Fees moved to operating', 'Earned this month', '$4,106.00', { dc: MINT }), R('Batch prepared', 'by Jordan', '$41,220.00', { dc: MINT }), R('Second approval', 'Jordan cannot approve this', 'Waiting', { vc: AMB, fw: 700, dc: AMB }), R('Held back', 'Not cleared yet, and reserves', '$6,050.00', { vc: MUT, dc: '#3F4C46' })],
    'Nobody can approve their own batch, so no single person moves money out.'],
  ['Close the month', 'Import the bank statement, match the lines, and check the three totals agree.', 'October close', 'Trust account', ['Matched', 'rgba(127,227,190,.18)', MINT],
    [R('Bank', 'Statement imported 1 November', '$48,260.00', { fw: 700 }), R('Books', 'Your trust ledger', '$48,260.00', { fw: 700 }), R('Owners and tenants', 'Every balance added up', '$48,260.00', { fw: 700 }), R('Difference', 'Approved by a second person', '$0.00', { vc: MINT, fw: 700, fs: 19 })],
    'The month locks once it is approved. A later correction needs a reopen request.'],
  ['Stay ready for an audit', 'Records kept, duties on a calendar, and the reports an auditor asks for.', 'Compliance calendar', 'This quarter', ['6 done, 1 due', 'rgba(127,227,190,.14)', MINT],
    [R('Weekly', 'Deposits in the bank on time', 'Done', { vc: MINT, dc: MINT }), R('Monthly', 'Three-way match, signed off', 'Done', { vc: MINT, dc: MINT }), R('Quarterly', 'Insurance and licences', 'Due 14 Nov', { vc: AMB, dc: AMB }), R('Records kept', 'With a disposal log', '4 years', { dc: '#3F4C46' })],
    'Whoever prepares a review cannot be the one who signs it off.'],
];
const PORT: [string, string, string, string, Row[], [string, string, string][]][] = [
  ['Owner portal', 'Their homes, their money, their statements.', 'Owner portal', 'Dana Whitfield',
    [R('Held for you', 'Ready to pay out', '$2,410.00', { fw: 700, vc: VOLT }), R('Still clearing', 'Clears 12 Nov', '$1,850.00', { vc: MUT }), R('Water heater', 'Needs your approval', '$640.00', { vc: AMB, fw: 700 }), R('Statements', 'Every month, as a PDF', '12')],
    [['Approve', MINT, '#06231A'], ['Statements', 'rgba(255,255,255,.08)', '#E7EFEB']]],
  ['Tenant portal', 'What they owe, how to pay, and how to ask for a repair.', 'Tenant portal', '214 Maple St · Apt 2',
    [R('Balance due', 'Due 1 December', '$1,850.00', { fw: 700, vc: VOLT }), R('Autopay', 'Runs on the 1st', 'On', { vc: MINT, fw: 700 }), R('Deposit held', 'In the trust account', '$1,850.00', { vc: MUT }), R('Repairs', '1 open, 4 closed', '1')],
    [['Pay now', VOLT, '#0B0D12'], ['Report a repair', 'rgba(255,255,255,.08)', '#E7EFEB']]],
  ['Vendor job link', 'One private link for one job. No account, no password.', 'Job #418', 'Water heater · private link',
    [R('The job', '214 Maple St', 'Today'), R('Your estimate', 'Parts and labour', '$640.00', { fw: 700 }), R('Check in', 'When you arrive', 'Tap'), R('Photos', 'Before and after', '4')],
    [['Accept', MINT, '#06231A'], ['Send invoice', 'rgba(255,255,255,.08)', '#E7EFEB']]],
];
const SETUP = [['Create your workspace', 'Your company, your logo, your fee rules and limits.'], ['Add your bank accounts', 'The trust account for client money, and your operating account.'], ['Add properties, owners and tenants', 'Type them in, or import what you already have in a spreadsheet.'], ['Bill your first month', 'Rent goes out, payments come in, and the books start matching.']];
const FACTS = [['2', 'people needed before any money is released'], ['3', 'totals that must agree: your bank, your books, every owner and tenant balance'], ['4', 'ways in: manager, owner, tenant and a private vendor link']];
const SEC: [string, string, string][] = [
  ['Your data, walled off', 'Every record belongs to your business and no other business can reach it.', IC.lock],
  ['Second-person approval', 'Payouts, vendor batches and deposit refunds all need someone else.', IC.shield],
  ['Phone-verified owner accounts', 'New bank details are confirmed on a number you already trust.', IC.bank],
  ['Two-step sign-in and passkeys', 'For everyone on your team, not just the owner of the account.', IC.key],
  ['Full audit history', 'Who did what, when, and what it looked like before.', IC.eye],
  ['Final inspections stay final', 'Once an inspection is signed, the photos and notes cannot be changed.', IC.cam],
];
const WORKS = ['Stripe', 'Plaid bank feed', 'CSV bank statements', 'Your own email'];
export const PROPERTY_FAQS: [string, string][] = [
  ['Does Rent Hatch hold our money?', 'No. It keeps the records. Your money stays in your own bank accounts, and the system matches its books to them.'],
  ['Can owners and tenants log in?', 'Yes, each has their own portal and sees only their own records. Vendors do not need an account: they get a private link for one job.'],
  ['How do tenants pay?', 'By check or bank transfer that you record, or online by bank payment. Card payments are optional.'],
  ['Can we pay an owner before the rent clears?', 'No. Only cleared money can be paid out, so a payment on hold cannot leave by mistake.'],
  ['Can we move from spreadsheets or another system?', 'Yes. You can import properties, owners, tenants, leases and balances, and check the totals before you go live.'],
  ['Does it cover move-in and move-out inspections?', 'Yes, with photos, and you can put the two side by side when you work out deductions.'],
];
const neg = (n: number) => (n > 0 ? `-${money(n)}` : money(0));
const money = (n: number) => `${n < 0 ? '-$' : '$'}${Math.abs(n).toFixed(2).replace(/\B(?=(\d{3})+(?!\d))/g, ',')}`;

/* ---------- nav + footer (vertical = property) ---------- */
const P = (h: string) => h;
const PROD: [string, string, string, string, string, string][] = [
  ['Rent & payments', 'Bill rent, record checks, take payments online.', IC.card, '#E3F5EC', '#0B6145', P('#tour')],
  ['Trust accounting', 'Bank, books and ledgers matched every month.', IC.bank, '#E6F4EE', '#0F6B4F', P('#tour')],
  ['Owner payouts', 'Cleared money only, released by two people.', IC.hand, '#E6ECFF', '#233FB8', P('#tour')],
  ['Maintenance', 'Work orders, approval limits, vendor job links.', IC.wrench, '#FFF1DC', '#8A4A00', P('#tour')],
  ['Leasing & e-signing', 'List, apply, screen, approve, sign, move in.', IC.sign, '#F1EAFE', '#5B2DB0', P('#tour')],
  ['Owner & tenant portals', 'Everyone sees their part, nobody sees more.', IC.users, '#E0F2F7', '#0A5566', P('#portals')],
];
const SOL: [string, string, string, string, string, string][] = [
  ['Single-family homes', 'Houses managed one owner at a time.', IC.home, '#E6F4EE', '#0F6B4F', P('#made')],
  ['Small apartment buildings', 'Several units, several tenants, one owner.', IC.build, '#E6ECFF', '#233FB8', P('#made')],
  ['Brokerages with trust accounts', 'Client money held and reconciled to the cent.', IC.shield, '#FFF1DC', '#8A4A00', P('#made')],
  ['Owner-managers growing a portfolio', 'Your own doors now, other people’s next.', IC.chart, '#E0F2F7', '#0A5566', P('#made')],
];
const VERTS: [string, string, string, string, string, string, boolean][] = [
  ['Event & equipment rental', 'Party, tents, AV, tools', IC.event, `${SITE}/events`, '#E6ECFF', '#233FB8', false],
  ['Car & vehicle rental', 'Cars, vans, trucks · coming soon', IC.car, `${SITE}/cars`, '#F1EAFE', '#5B2DB0', false],
  ['Property management', 'Homes you manage for other owners', IC.home, HOME, '#E6F4EE', '#0F6B4F', true],
];
const MOB: [string, string][] = [['Rent & payments', P('#tour')], ['Trust accounting', P('#tour')], ['Owner payouts', P('#tour')], ['Portals', P('#portals')], ['All features', `${SITE}/features`], ['AI agents · 2.0', `${SITE}/agents`], ['Pricing', `${SITE}/pricing`], ['FAQ', P('#faq')], ['Early access', ACCESS], ['Switch to event rental', `${SITE}/events`], ['Car rental · coming soon', `${SITE}/cars`], ['Log in', SIGN_IN]];
const chev = <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden="true"><path d="M2.5 4.5 6 8l3.5-3.5" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" /></svg>;

function Nav() {
  const [open, setOpen] = useState<string | null>(null);
  useEffect(() => {
    if (!open) return;
    const close = (e: Event) => {
      if (e instanceof KeyboardEvent) { if (e.key !== 'Escape') return; document.querySelector<HTMLElement>('[data-pn] [aria-expanded="true"]')?.focus(); setOpen(null); return; }
      if (!(e.target as Element).closest('[data-pn]')) setOpen(null);
    };
    document.addEventListener('click', close);
    document.addEventListener('keydown', close);
    return () => { document.removeEventListener('click', close); document.removeEventListener('keydown', close); };
  }, [open]);
  const t = (k: string) => setOpen((o) => (o === k ? null : k));
  const items = (list: typeof PROD) => list.map(([title, sub, icon, bg, fg, href]) => (
    <a key={title} href={href} className="pn-item" onClick={() => setOpen(null)}><span className="pn-ic" style={{ background: bg }}><Svg d={icon} stroke={fg} /></span><span className="pn-txt"><strong>{title}</strong><span>{sub}</span></span></a>
  ));
  return (
    <header className="pn dk" data-pn>
      <div className="wrap pn-bar">
        <a href={`${SITE}/?choose=1`} className="pn-home" aria-label="Rent Hatch start screen"><Mark /><span className="pn-word">Rent Hatch</span></a>
        <div style={{ position: 'relative' }}>
          <button type="button" className="pn-chip" aria-expanded={open === 'sw'} aria-controls="pn-sw" aria-label="for Property: switch business type" onClick={() => t('sw')}><Svg d={IC.home} size={16} w={2.2} />for Property{chev}</button>
          {open === 'sw' && (
            <div id="pn-sw" className="pn-pop" style={{ left: 0, width: 320, maxWidth: 'calc(100vw - 32px)' }}>
              <span className="eyebrow" style={{ display: 'block', padding: '8px 10px', fontSize: 11 }}>You’re viewing</span>
              {VERTS.map(([title, sub, icon, href, ib, ic, cur]) => (
                <a key={title} href={href} className="pn-item" aria-current={cur ? 'true' : undefined} style={cur ? { background: '#F3F4EE' } : undefined}>
                  <span className="pn-ic" style={{ background: ib }}><Svg d={icon} size={20} stroke={ic} /></span>
                  <span className="pn-txt" style={{ flex: 1 }}><strong>{title}</strong><span>{sub}</span></span>
                  {cur && <span aria-hidden="true" style={{ color: '#0B7A55', fontWeight: 800 }}>✓</span>}
                </a>
              ))}
              <a href={`${SITE}/?choose=1`} className="pn-item" style={{ color: '#2C4FE0', fontWeight: 600, fontSize: 13.5, padding: '10px 12px' }}>← Back to the start screen</a>
            </div>
          )}
        </div>
        <nav aria-label="Main" className="pn-menu">
          {([['prod', 'Product', PROD, 3], ['sol', 'Who it’s for', SOL, 2]] as const).map(([k, label, list, cols]) => (
            <div key={k}>
              <button type="button" className="pn-link" aria-expanded={open === k} aria-controls={`pn-${k}`} onClick={() => t(k)}>{label}{chev}</button>
              {open === k && <div id={`pn-${k}`} className="pn-pop" style={{ left: 0, right: 0, marginInline: 'auto', width: 'min(980px, calc(100vw - 32px))' }}><div className="pn-grid" style={{ ['--cols' as string]: cols }}>{items(list as typeof PROD)}</div></div>}
            </div>
          ))}
          <a href={`${SITE}/features`} className="pn-link">Features</a>
          <a href={`${SITE}/agents`} className="pn-link">Agents<span className="pn-ai">AI · 2.0</span></a>
          <a href={`${SITE}/pricing`} className="pn-link">Pricing</a>
          <a href={P('#faq')} className="pn-link pn-faq">FAQ</a>
        </nav>
        <div className="pn-acts">
          <a href={SIGN_IN} className="pn-link" style={{ color: '#A9BDB4' }}>Log in</a>
          <a href={DEMO} className="pn-btn pn-demo" style={{ border: '1.5px solid #2E4A40' }}>Book a demo</a>
          <a href={ACCESS} className="pn-btn" style={{ background: VOLT, color: '#0B0D12' }}>Get early access</a>
        </div>
        <button type="button" className="pn-link pn-burger" aria-expanded={open === 'm'} aria-controls="pn-sheet" aria-label="Menu" onClick={() => t('m')}>
          <Svg d={open === 'm' ? 'M6 6l12 12M18 6 6 18' : 'M4 7h16M4 12h16M4 17h16'} size={24} />
        </button>
      </div>
      {open === 'm' && (
        <div id="pn-sheet" className="pn-sheet">
          {MOB.map(([label, href]) => <a key={label} href={href} className="pn-row" onClick={() => setOpen(null)}>{label} <span aria-hidden="true" style={{ color: '#A3ABB9' }}>→</span></a>)}
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10, marginTop: 18 }}>
            <a href={DEMO} className="pn-btn" style={{ justifyContent: 'center', border: '1.5px solid #2E3442' }}>Book a demo</a>
            <a href={ACCESS} className="pn-btn" style={{ justifyContent: 'center', background: VOLT, color: '#0B0D12' }}>Get early access</a>
          </div>
        </div>
      )}
    </header>
  );
}

function Footer() {
  const col = (h: string, links: [string, string, string?][]) => (
    <div><h2>{h}</h2>{links.map(([t, href, c]) => <a key={t} href={href} style={c ? { color: c } : undefined}>{t}</a>)}</div>
  );
  return (
    <footer className="pf dk">
      <div className="wrap">
        <div className="pf-top">
          <div style={{ flex: '1 1 300px', maxWidth: 380, display: 'flex', flexDirection: 'column', gap: 18 }}>
            <a href={`${SITE}/?choose=1`} aria-label="Rent Hatch start screen" style={{ display: 'inline-flex', alignItems: 'center', gap: 10, color: '#fff', font: '800 24px var(--disp)', letterSpacing: '-.03em' }}><Mark size={38} />Rent Hatch</a>
            <p style={{ margin: 0, fontSize: 15, lineHeight: 1.6, color: '#A3ABB9' }}>Property management software for managers who look after other people’s homes and money.</p>
          </div>
          <nav aria-label="Footer" className="pf-cols">
            {col('Product', [['Rent & payments', P('#tour')], ['Trust accounting', P('#tour')], ['Owner payouts', P('#tour')], ['Maintenance', P('#tour')], ['Leasing & e-signing', P('#tour')], ['Owner & tenant portals', P('#portals')], ['Inspections', P('#safety')], ['All features', `${SITE}/features`], ['AI agents · 2.0', `${SITE}/agents`], ['Pricing', `${SITE}/pricing`]])}
            {col('Who it’s for', [['Single-family homes', P('#made')], ['Small apartment buildings', P('#made')], ['Brokerages with trust accounts', P('#made')], ['Owner-managers growing a portfolio', P('#made')], ['FAQ', P('#faq')], ['Rent event gear instead? →', `${SITE}/events`, '#D4FF3A'], ['Car rental · coming soon →', `${SITE}/cars`, '#C9B4FF']])}
            {col('Resources', [['Help center', `${SITE}/help`], ['Blog', `${SITE}/blog`], ['Security', `${SITE}/security`], ['Integrations', `${SITE}/integrations`]])}
            {col('Company', [['About', `${SITE}/about`], ['Changelog', `${SITE}/changelog`], ['Careers', `${SITE}/careers`], ['Contact sales', CONTACT]])}
          </nav>
        </div>
        <div className="pf-bot">
          <span style={{ display: 'flex', flexWrap: 'wrap', gap: 18, alignItems: 'center' }}>
            <span>© {new Date().getFullYear()} Rent Hatch</span><a href="https://app.renthatch.org/terms" target="_blank" rel="noopener">Terms</a><a href="https://app.renthatch.org/privacy" target="_blank" rel="noopener">Privacy</a><a href={`${SITE}/legal/cookies`}>Cookies</a><a href={`${SITE}/legal/dpa`}>DPA</a><button type="button" className="pf-btn" data-cookie-settings>Cookie settings</button><button type="button" className="pf-btn" data-motion-toggle aria-pressed="false">Pause animations</button>
          </span>
          <a href="#top" onClick={(e) => { e.preventDefault(); window.scrollTo({ top: 0, behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' }); }} style={{ display: 'inline-flex', alignItems: 'center', gap: 8, padding: '7px 12px', border: '1px solid rgba(255,255,255,.16)', borderRadius: 999 }}>
            Back to top<svg width="12" height="12" viewBox="0 0 12 12" aria-hidden="true"><path d="M6 10V2M2.5 5.5 6 2l3.5 3.5" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" /></svg>
          </a>
        </div>
      </div>
    </footer>
  );
}

/* ---------- page ---------- */
export function PropertyHome({ children }: { children?: ReactNode }) {
  const [side, setSide] = useState<Side>('manager');
  const [flip, setFlip] = useState<Record<number, boolean>>({});
  const [all, setAll] = useState(false);
  const [step, setStep] = useState(0);
  const [auto, setAuto] = useState(true);
  const [rent, setRent] = useState(1850);
  const [fee, setFee] = useState(8);
  const [rep, setRep] = useState(120);
  const [faq, setFaq] = useState(0);

  // The tour steps itself every 5.5 s until someone picks a step.
  useEffect(() => {
    if (!auto || matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    const iv = window.setInterval(() => setStep((s) => (s + 1) % STEPS.length), 5500);
    return () => clearInterval(iv);
  }, [auto]);

  const S = STAGE[side];
  const T = STEPS[step]!;
  const feeAmt = Math.round(rent * fee) / 100;
  const payout = Math.max(0, rent - feeAmt - rep);
  const pct = (n: number) => `${(rent > 0 ? Math.max(2, Math.min(100, (n / rent) * 100)) : 0).toFixed(1)}%`;

  return (
    <div className="ph" id="top">
      <Nav />
      <main id="main">
        {/* HERO */}
        <header className="dk" style={{ position: 'relative', background: 'linear-gradient(160deg, #0F4D3A 0%, #0A2A20 46%, #0B0D12 100%)', color: '#fff', overflow: 'hidden', padding: 'clamp(56px, 7vw, 104px) 0 clamp(64px, 7vw, 96px)' }}>
          <div className="grid-bg" />
          <div className="glow" style={{ width: 620, height: 620, background: GLOW[side][0], opacity: .5, right: -140, top: -180, animation: 'ph-drift 16s ease-in-out infinite' }} />
          <div className="glow" style={{ width: 460, height: 460, background: GLOW[side][1], opacity: .35, left: -160, bottom: -200, animation: 'ph-drift 20s ease-in-out infinite reverse' }} />
          <div className="wrap" style={{ position: 'relative', display: 'flex', flexWrap: 'wrap', gap: 'clamp(32px, 4vw, 64px)', alignItems: 'center' }}>
            <div className="stack" style={{ flex: '1 1 460px', minWidth: 0, gap: 26 }}>
              <a href="#start" className="chip rise" style={{ alignSelf: 'flex-start', background: 'rgba(127,227,190,.12)', border: '1px solid #27463C', color: '#C6F0DF', whiteSpace: 'normal' }}><span className="new">New</span>Property management is open for early access <span aria-hidden="true">→</span></a>
              <h1 className="disp rise" style={{ ['--d' as string]: '80ms', fontSize: 'clamp(46px, 5.6vw, 80px)' }}>Manage the homes.<br /><span className="v">Never lose track of a dollar.</span></h1>
              <p className="lede rise" style={{ ['--d' as string]: '160ms', color: '#C3D2CB' }}>Rent, owner payouts, trust accounting, repairs and leasing in one system, built for managers who hold other people’s money.</p>
              <div className="rise stack" style={{ ['--d' as string]: '240ms', gap: 12 }}>
                <span className="eyebrow" id="ph-side" style={{ color: MINT }}>See it from every side</span>
                <div className="seg" role="group" aria-labelledby="ph-side">
                  {SIDES.map(([id, t, icon]) => <button key={id} type="button" className="segb" aria-pressed={side === id} onClick={() => setSide(id)}><Svg d={icon} size={18} />{t}</button>)}
                </div>
              </div>
              <div className="rise" style={{ ['--d' as string]: '320ms', display: 'flex', flexWrap: 'wrap', gap: 12 }}>
                <a href={ACCESS} className="btn btn-volt">Get early access</a>
                <a href={DEMO} className="btn btn-ghost">Book a 20-min demo</a>
              </div>
            </div>
            <div style={{ flex: '1 1 440px', minWidth: 0, display: 'flex', justifyContent: 'center', padding: '10px 0 24px' }} aria-live="polite">
              <div style={{ position: 'relative', width: S.w, maxWidth: '100%' }}>
                <div key={side} className="mock" style={{ width: '100%', borderRadius: S.phone ? 34 : 26, background: '#0F1217', border: '1px solid #27463C', padding: S.phone ? '14px 16px 20px' : 'clamp(20px, 2.4vw, 28px)', boxShadow: '0 50px 90px -40px rgba(0,0,0,.85)' }}>
                  {S.phone && <span className="notch" />}
                  <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: 14, marginBottom: 4 }}>
                    <span className="stack" style={{ gap: 3 }}><strong style={{ font: '700 17px var(--disp)' }}>{S.title}</strong><span style={{ fontSize: 13, color: MUT }}>{S.sub}</span></span>
                    {S.badge && <span className="chip" style={{ padding: '5px 11px', fontSize: 12, background: 'rgba(127,227,190,.14)', color: MINT }}>{S.badge}</span>}
                  </div>
                  {S.rows.map((r, i) => <RowLine key={r.l} r={r} i={i} />)}
                  {S.acts.length > 0 && <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, marginTop: 16 }}>{S.acts.map(([t, bg, fg]) => <span key={t} className="chip" style={{ background: bg, color: fg, fontSize: 13, padding: '9px 15px' }}>{t}</span>)}</div>}
                </div>
                {S.floats.map(([t, icon, top, sd, off, d]) => (
                  <span key={side + t} className="float" data-side={sd} style={{ ['--d' as string]: d, top, [sd]: off }}><span style={{ color: MINT, display: 'inline-flex' }}><Svg d={icon} size={15} w={2.4} /></span>{t}</span>
                ))}
              </div>
            </div>
          </div>
        </header>

        {/* STRIP */}
        <div aria-hidden="true" style={{ background: '#0B0D12', color: '#8FA79D', borderTop: '1px solid #1C2A25', padding: '16px 0', overflow: 'hidden' }}>
          <div className="marquee">{STRIP.concat(STRIP).map((t, i) => <span key={i} style={{ display: 'inline-flex', alignItems: 'center', gap: 22, padding: '0 22px', font: '600 14px var(--ui)', whiteSpace: 'nowrap' }}>{t}<svg width="7" height="9" viewBox="12 9 24 28"><path d="M12.5 36V21.5a11.5 11.5 0 0 1 23 0V36z" fill="#2F4A40" /></svg></span>)}</div>
        </div>
        <p className="wrap" style={{ position: 'absolute', width: 1, height: 1, overflow: 'hidden', clip: 'rect(0 0 0 0)' }}>{STRIP.join(', ')}</p>

        {/* PROBLEMS */}
        <section className="wrap sec">
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 20, justifyContent: 'space-between', alignItems: 'flex-end', marginBottom: 40 }}>
            <div className="stack" style={{ gap: 14 }}><span className="eyebrow">Sound familiar?</span><h2 className="h2">The problems every property<br />manager knows. <span className="grn">Fixed.</span></h2></div>
            <button type="button" className="btn btn-ink" onClick={() => { setAll(!all); setFlip({}); }}>{all ? 'Show the problems' : 'Fix them all'}</button>
          </div>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 330px), 1fr))', gap: 16 }}>
            {PAINS.map(([q, a, tag, icon], i) => {
              const on = all ? !flip[i] : !!flip[i];
              return (
                <button key={i} type="button" className="flip" aria-pressed={on} onClick={() => setFlip((f) => ({ ...f, [i]: !f[i] }))}>
                  <span className="flip-in">
                    <span className="face" style={{ background: '#fff', border: '1px solid #E3E5DC' }} aria-hidden={on}>
                      <span style={{ width: 42, height: 42, borderRadius: 13, background: '#F1F2EA', display: 'inline-flex', alignItems: 'center', justifyContent: 'center' }}><Svg d={icon} stroke={GREEN} /></span>
                      <strong style={{ font: '750 21px/1.22 var(--disp)', letterSpacing: '-.01em' }}>{q}</strong>
                      <span style={{ marginTop: 'auto', fontSize: 13.5, color: '#6B7383', display: 'inline-flex', alignItems: 'center', gap: 7 }}>See the fix <Svg d="M5 12h13M13 6l6 6-6 6" size={14} w={2.4} /></span>
                    </span>
                    <span className="face" style={{ background: '#0F1A16', color: '#EAF3EF', transform: 'rotateY(180deg)', border: '1px solid #27463C' }} aria-hidden={!on}>
                      <span className="chip" style={{ alignSelf: 'flex-start', background: 'rgba(127,227,190,.14)', color: MINT, fontSize: 12, padding: '5px 11px' }}>{tag}</span>
                      <span style={{ fontSize: 16.5, lineHeight: 1.5 }}>{a}</span>
                      <span style={{ marginTop: 'auto', fontSize: 13.5, color: MINT, display: 'inline-flex', alignItems: 'center', gap: 7 }}><Svg d={IC.check} size={15} w={2.6} />Handled</span>
                    </span>
                  </span>
                </button>
              );
            })}
          </div>
        </section>

        {/* MADE FOR */}
        <section id="made" style={{ background: '#F1F2EA', padding: 'clamp(72px, 9vw, 112px) 0', scrollMarginTop: 76 }}>
          <div className="wrap">
            <div className="stack" style={{ gap: 14, marginBottom: 42 }}><span className="eyebrow">Made for property management</span><h2 className="h2">Whatever you manage,<br />the books stay straight.</h2></div>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 268px), 1fr))', gap: 16 }}>
              {KINDS.map(([t, s, tags, icon, bg, fg]) => (
                <div key={t} className="tile">
                  <span style={{ width: 46, height: 46, borderRadius: 14, background: bg, display: 'inline-flex', alignItems: 'center', justifyContent: 'center' }}><Svg d={icon} size={24} stroke={fg} /></span>
                  <strong style={{ font: '750 22px/1.18 var(--disp)', letterSpacing: '-.015em' }}>{t}</strong>
                  <span style={{ fontSize: 15, lineHeight: 1.5, color: '#535C6B' }}>{s}</span>
                  <span style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginTop: 6 }}>{tags.map((g) => <span key={g} className="chip" style={{ background: '#fff', border: '1px solid #E3E5DC', color: '#535C6B', fontSize: 12.5, padding: '5px 11px' }}>{g}</span>)}</span>
                </div>
              ))}
            </div>
          </div>
        </section>

        {/* TOUR */}
        <section id="tour" className="wrap sec" style={{ scrollMarginTop: 76 }}>
          <div className="stack" style={{ gap: 14, marginBottom: 42 }}><span className="eyebrow">How Rent Hatch runs your month</span><h2 className="h2">From empty home<br />to owner statement.</h2></div>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 28, alignItems: 'flex-start' }}>
            <div className="stack" style={{ flex: '1 1 330px', minWidth: 0, gap: 8 }}>
              {STEPS.map(([t, s], i) => (
                <button key={t} type="button" className="tabb" aria-pressed={i === step} onClick={() => { setAuto(false); setStep(i); }}>
                  <span style={{ display: 'flex', alignItems: 'center', gap: 11 }}><span style={{ fontSize: 12, fontWeight: 700, color: i === step ? MINT : GREEN }}>0{i + 1}</span><strong style={{ font: '750 19px var(--disp)', letterSpacing: '-.01em' }}>{t}</strong></span>
                  <span style={{ fontSize: 14.5, lineHeight: 1.5, color: i === step ? '#A9BDB4' : '#535C6B' }}>{s}</span>
                  {i === step && auto && <span key={step} className="prog" />}
                </button>
              ))}
            </div>
            <div className="dk" style={{ flex: '1 1 440px', minWidth: 0, borderRadius: 28, background: '#0F1217', border: '1px solid #232835', padding: 'clamp(22px, 3vw, 32px)', color: '#EAF3EF', position: 'relative', overflow: 'hidden' }} aria-live="polite">
              <div className="glow" style={{ width: 320, height: 320, background: GREEN, opacity: .36, right: -90, bottom: -120 }} />
              <div key={step} className="mock" style={{ position: 'relative' }}>
                <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: 14 }}>
                  <span className="stack" style={{ gap: 3 }}><strong style={{ font: '700 18px var(--disp)' }}>{T[2]}</strong><span style={{ fontSize: 13, color: MUT }}>{T[3]}</span></span>
                  <span className="chip" style={{ padding: '5px 11px', fontSize: 12, background: T[4][1], color: T[4][2], whiteSpace: 'normal' }}>{T[4][0]}</span>
                </div>
                {T[5].map((r, i) => <RowLine key={r.l} r={r} i={i} />)}
                <p style={{ margin: '18px 0 0', fontSize: 13.5, lineHeight: 1.5, color: MUT }}>{T[6]}</p>
              </div>
            </div>
          </div>
        </section>

        {/* PORTALS */}
        <section id="portals" className="dk" style={{ background: '#0B0D12', color: '#fff', padding: 'clamp(72px, 9vw, 116px) 0', position: 'relative', overflow: 'hidden', scrollMarginTop: 76 }}>
          <div className="glow" style={{ width: 520, height: 520, background: '#0F4D3A', opacity: .5, left: '50%', top: -200, transform: 'translateX(-50%)' }} />
          <div className="wrap" style={{ position: 'relative' }}>
            <div className="stack" style={{ gap: 14, marginBottom: 44, textAlign: 'center', alignItems: 'center' }}><span className="eyebrow" style={{ color: MINT }}>Four ways in</span><h2 className="h2">Everyone sees their part.<br />Nobody sees more.</h2></div>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 26, justifyContent: 'center', alignItems: 'flex-start' }}>
              {PORT.map(([t, s, head, sub, rows, acts]) => (
                <div key={t} className="stack" style={{ gap: 16, alignItems: 'center', maxWidth: 300 }}>
                  <div className="phone">
                    <span className="notch" />
                    <div className="stack" style={{ gap: 3, padding: '0 4px 2px' }}><strong style={{ font: '700 15.5px var(--disp)' }}>{head}</strong><span style={{ fontSize: 12, color: MUT }}>{sub}</span></div>
                    {rows.map((r) => (
                      <div key={r.l} className="row" style={{ padding: '11px 4px', fontSize: 13.5 }}>
                        <span className="rs"><span>{r.l}</span><span style={{ fontSize: 11.5 }}>{r.s}</span></span>
                        <span style={{ fontWeight: r.fw ?? 500, color: r.vc ?? '#E7EFEB', whiteSpace: 'nowrap' }}>{r.v}</span>
                      </div>
                    ))}
                    <span style={{ display: 'flex', gap: 6, flexWrap: 'wrap', margin: '14px 4px 0' }}>{acts.map(([at, bg, fg]) => <span key={at} className="chip" style={{ background: bg, color: fg, fontSize: 12, padding: '7px 12px' }}>{at}</span>)}</span>
                  </div>
                  <div className="stack" style={{ textAlign: 'center', gap: 6 }}><strong style={{ font: '750 20px var(--disp)' }}>{t}</strong><span style={{ fontSize: 14.5, lineHeight: 1.5, color: '#A9BDB4' }}>{s}</span></div>
                </div>
              ))}
            </div>
          </div>
        </section>

        {/* GETTING STARTED */}
        <section id="start" style={{ background: '#F1F2EA', padding: 'clamp(72px, 9vw, 112px) 0', scrollMarginTop: 76 }}>
          <div className="wrap">
            <div className="stack" style={{ gap: 14, marginBottom: 42 }}><span className="eyebrow">Getting started</span><h2 className="h2">Set up in an afternoon.</h2></div>
            <ol style={{ listStyle: 'none', margin: 0, padding: 0, display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 250px), 1fr))', gap: 16 }}>
              {SETUP.map(([t, s], i) => (
                <li key={t} style={{ background: '#fff', border: '1px solid #E3E5DC', borderRadius: 22, padding: 26, display: 'flex', flexDirection: 'column', gap: 12 }}>
                  <span style={{ width: 40, height: 40, borderRadius: 12, background: GREEN, color: '#fff', display: 'inline-flex', alignItems: 'center', justifyContent: 'center', fontWeight: 700, fontSize: 16 }}>{i + 1}</span>
                  <strong style={{ font: '750 20px/1.2 var(--disp)', letterSpacing: '-.012em' }}>{t}</strong>
                  <span style={{ fontSize: 14.5, lineHeight: 1.5, color: '#535C6B' }}>{s}</span>
                </li>
              ))}
            </ol>
          </div>
        </section>

        {/* CALCULATOR */}
        <section id="calc" className="dk" style={{ background: 'linear-gradient(160deg, #0F4D3A 0%, #0A2A20 55%, #0B0D12 100%)', color: '#fff', padding: 'clamp(72px, 9vw, 120px) 0', position: 'relative', overflow: 'hidden' }}>
          <div className="grid-bg" />
          <div className="glow" style={{ width: 560, height: 560, background: GREEN, opacity: .45, right: -160, top: -140 }} />
          <div className="wrap" style={{ position: 'relative', display: 'flex', flexWrap: 'wrap', gap: 'clamp(32px, 4vw, 60px)', alignItems: 'center' }}>
            <div className="stack" style={{ flex: '1 1 400px', minWidth: 0, gap: 26 }}>
              <div className="stack" style={{ gap: 14 }}><span className="eyebrow" style={{ color: MINT }}>Owner payout, to the cent</span><h2 className="h2">Show an owner exactly<br />where the rent went.</h2></div>
              {([['p-rent', 'Monthly rent', money(rent), 500, 6000, 50, rent, setRent], ['p-fee', 'Management fee', `${fee}%`, 4, 12, 0.5, fee, setFee], ['p-rep', 'Repairs this month', money(rep), 0, 2000, 20, rep, setRep]] as const).map(([id, label, val, min, max, stp, raw, set]) => (
                <div key={id} className="stack" style={{ gap: 8 }}>
                  <label htmlFor={id} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: 15, color: '#C3D2CB' }}>{label}<strong style={{ color: '#fff', fontSize: 17 }}>{val}</strong></label>
                  <input id={id} className="range" type="range" min={min} max={max} step={stp} value={raw} onChange={(e) => set(Number(e.target.value))} />
                </div>
              ))}
            </div>
            <div style={{ flex: '1 1 380px', minWidth: 0 }}>
              <div className="stack" style={{ borderRadius: 28, background: '#0F1217', border: '1px solid #27463C', padding: 'clamp(24px, 3vw, 34px)', gap: 18 }}>
                <span className="eyebrow" style={{ color: MINT }}>This month</span>
                {([['Rent collected', money(rent), '#fff', '100%', 'rgba(255,255,255,.3)'], [`Your fee, ${fee}%`, neg(feeAmt), MINT, pct(feeAmt), MINT], ['Repairs paid', neg(rep), AMB, pct(rep), AMB]] as const).map(([l, v, vc, w, bar]) => (
                  <div key={l.split(',')[0]} className="stack" style={{ gap: 7 }}>
                    <span style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', fontSize: 15, color: '#C3D2CB' }}>{l}<strong style={{ color: vc, fontSize: 16 }}>{v}</strong></span>
                    <span style={{ display: 'block', height: 8, borderRadius: 99, background: 'rgba(255,255,255,.07)', overflow: 'hidden' }}><span className="bar" style={{ width: w, background: bar }} /></span>
                  </div>
                ))}
                <div className="stack" style={{ borderTop: '1px solid #27463C', paddingTop: 18, gap: 4 }}>
                  <span style={{ fontSize: 14, color: MUT }}>Owner receives</span>
                  <strong aria-live="polite" style={{ fontSize: 'clamp(38px, 5vw, 54px)', lineHeight: 1, color: VOLT, letterSpacing: '-.02em' }}>{money(payout)}</strong>
                </div>
                <p style={{ margin: 0, fontSize: 13, lineHeight: 1.5, color: MUT }}>An example. Your fees and rules are set in your workspace.</p>
              </div>
            </div>
          </div>
        </section>

        {/* SAFETY */}
        <section id="safety" className="wrap sec" style={{ scrollMarginTop: 76 }}>
          <div className="stack" style={{ gap: 14, marginBottom: 42 }}><span className="eyebrow">Money safety</span><h2 className="h2">Built so mistakes<br />are hard to make.</h2></div>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 280px), 1fr))', gap: 16, marginBottom: 16 }}>
            {FACTS.map(([n, t]) => (
              <div key={n} style={{ background: '#F1F2EA', borderRadius: 22, padding: 28, display: 'flex', gap: 18, alignItems: 'flex-start' }}>
                <strong style={{ fontSize: 54, lineHeight: .9, color: GREEN, letterSpacing: '-.03em' }}>{n}</strong>
                <span style={{ fontSize: 15.5, lineHeight: 1.45, color: '#10131A', paddingTop: 4 }}>{t}</span>
              </div>
            ))}
          </div>
          <div className="sgrid" style={{ color: '#EAF3EF' }}>
            {SEC.map(([t, s, icon]) => <div key={t}><Svg d={icon} stroke={MINT} /><strong style={{ font: '700 16.5px var(--ui)' }}>{t}</strong><span style={{ fontSize: 14, lineHeight: 1.5, color: '#9FB3AA' }}>{s}</span></div>)}
          </div>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10, alignItems: 'center', marginTop: 24 }}>
            <span className="eyebrow">Works with</span>
            {WORKS.map((t) => <span key={t} className="chip" style={{ background: '#fff', border: '1px solid #E3E5DC', color: '#10131A' }}>{t}</span>)}
          </div>
        </section>

        {/* PRICING */}
        <section id="pricing" className="dk" style={{ background: '#0B0D12', color: '#fff', padding: 'clamp(64px, 8vw, 104px) 0', scrollMarginTop: 76 }}>
          <div className="wrap" style={{ display: 'flex', flexWrap: 'wrap', gap: 32, alignItems: 'center', justifyContent: 'space-between' }}>
            <h2 className="h2" style={{ flex: '1 1 520px' }}>Pricing that grows with<br />your doors. <span className="v">Early access is open.</span></h2>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 12 }}><a href={`${SITE}/pricing`} className="btn btn-volt">See property pricing</a><a href={ACCESS} className="btn btn-ghost">Get early access</a></div>
          </div>
        </section>

        {children}

        {/* FAQ */}
        <section id="faq" className="wrap sec" style={{ display: 'flex', flexWrap: 'wrap', gap: 'clamp(32px, 4vw, 72px)', scrollMarginTop: 76 }}>
          <div className="stack" style={{ flex: '1 1 320px', gap: 14 }}><span className="eyebrow">Questions</span><h2 className="h2">Asked by property managers,<br />answered straight.</h2></div>
          <div style={{ flex: '1 1 520px', minWidth: 0 }}>
            {PROPERTY_FAQS.map(([q, a], i) => (
              <div key={q} className="faq">
                <h3 style={{ margin: 0 }}><button type="button" className="faqb" aria-expanded={faq === i} aria-controls={`ph-faq-${i}`} onClick={() => setFaq(faq === i ? -1 : i)}>{q}<span className="plus" aria-hidden="true"><Svg d="M12 5v14M5 12h14" size={15} w={2.4} /></span></button></h3>
                <p id={`ph-faq-${i}`} hidden={faq !== i} style={{ margin: '0 0 22px', fontSize: 16, lineHeight: 1.6, color: '#535C6B', maxWidth: '62ch' }}>{a}</p>
              </div>
            ))}
          </div>
        </section>

        {/* CLOSING */}
        <section className="wrap" style={{ paddingBottom: 'clamp(72px, 9vw, 112px)' }}>
          <div style={{ borderRadius: 36, background: VOLT, color: '#0B0D12', padding: 'clamp(40px, 6vw, 76px)', display: 'flex', flexWrap: 'wrap', gap: 32, alignItems: 'center', justifyContent: 'space-between', position: 'relative', overflow: 'hidden' }}>
            <div style={{ position: 'absolute', right: -60, bottom: -80, opacity: .14 }} aria-hidden="true"><Svg d={IC.home} size={320} stroke="#0B0D12" w={1.4} /></div>
            <h2 className="h2" style={{ flex: '1 1 520px', position: 'relative' }}>Close your next month<br />with the books already matched.</h2>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 12, position: 'relative' }}><a href={ACCESS} className="btn btn-ink">Get early access</a><a href={DEMO} className="btn btn-line">Book a demo</a></div>
          </div>
        </section>
      </main>
      <Footer />
    </div>
  );
}

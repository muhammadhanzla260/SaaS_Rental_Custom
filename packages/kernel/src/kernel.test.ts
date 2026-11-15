import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import {
  add,
  addDays,
  allocate,
  canonicalJson,
  ContractRegistry,
  defineCommand,
  defineEvent,
  evaluateRules,
  explainSource,
  exponentOf,
  feeTotal,
  format,
  fromCents,
  isWeekend,
  makeEvent,
  money,
  multiply,
  openRequirements,
  parseMajor,
  percentBp,
  resolveSetting,
  type Rule,
  SettingsRegistry,
  sha256Hex,
  subtract,
  takeSnapshot,
  taxOf,
  toMajorString,
  verifySnapshot,
  weekendDays,
  type SettingDef,
} from './index';

describe('money', () => {
  it('uses ISO 4217 exponents', () => {
    expect(exponentOf('USD')).toBe(2);
    expect(exponentOf('AED')).toBe(2);
    expect(exponentOf('QAR')).toBe(2);
    expect(exponentOf('OMR')).toBe(3);
    expect(exponentOf('KWD')).toBe(3);
    expect(exponentOf('BHD')).toBe(3);
    expect(exponentOf('JPY')).toBe(0);
    expect(() => exponentOf('usd')).toThrow();
  });

  it('parses and prints exactly with the right decimals', () => {
    expect(parseMajor('1.5', 'OMR').amount).toBe(1500);
    expect(toMajorString(money(1500, 'OMR'))).toBe('1.500');
    expect(toMajorString(money(-5, 'OMR'))).toBe('-0.005');
    expect(toMajorString(money(300000, 'AED'))).toBe('3000.00');
    expect(toMajorString(money(250, 'JPY'))).toBe('250');
    expect(() => parseMajor('1.0005', 'OMR')).toThrow();
    expect(parseMajor('1.0005', 'OMR', 'half-up').amount).toBe(1001);
    expect(parseMajor('1.0005', 'OMR', 'half-even').amount).toBe(1000);
    expect(parseMajor('3,000', 'AED').amount).toBe(300000);
  });

  it('refuses fractional minor units and mixed currencies', () => {
    expect(() => money(1.5, 'USD')).toThrow();
    expect(() => add(money(1, 'USD'), money(1, 'AED'))).toThrow(/mismatch/);
  });

  it('rounds percentages once, half-up by default', () => {
    expect(percentBp(money(1000, 'OMR'), 500).amount).toBe(50); // 5% of 1.000 = 0.050
    expect(percentBp(money(10, 'USD'), 500).amount).toBe(1); // 0.5 → 1
    expect(percentBp(money(10, 'USD'), 500, 'half-even').amount).toBe(0);
    expect(percentBp(money(-10, 'USD'), 500).amount).toBe(-1); // symmetric
  });

  it('works out VAT inside a tax-inclusive UAE price', () => {
    // AED 105.00 inclusive of 5% VAT carries AED 5.00 VAT.
    expect(taxOf(money(10500, 'AED'), 500, { inclusive: true }).amount).toBe(500);
    expect(taxOf(money(10000, 'AED'), 500).amount).toBe(500);
    // OMR 0.070/km × 37 km, then 5% VAT
    const km = multiply(money(70, 'OMR'), 37);
    expect(km.amount).toBe(2590);
    expect(taxOf(km, 500).amount).toBe(130); // 129.5 → 130
  });

  it('multiplies by fractional quantities exactly', () => {
    expect(multiply(money(10000, 'AED'), 2.5).amount).toBe(25000);
    expect(multiply(money(333, 'USD'), 0.1).amount).toBe(33);
  });

  it('allocates without losing a minor unit', () => {
    const parts = allocate(money(10000, 'AED'), [1, 1, 1]);
    expect(parts.map((p) => p.amount)).toEqual([3334, 3333, 3333]);
    const omr = allocate(money(1000, 'OMR'), [3, 7]);
    expect(omr.map((p) => p.amount)).toEqual([300, 700]);
    for (let n = -50; n <= 50; n++) {
      const split = allocate(money(n, 'USD'), [2, 3, 5]);
      expect(split.reduce((s, p) => s + p.amount, 0)).toBe(n);
    }
  });

  it('converts legacy cents', () => {
    expect(fromCents(12345, 'USD').amount).toBe(12345);
    expect(fromCents(150, 'OMR').amount).toBe(1500);
    expect(fromCents(150, 'JPY').amount).toBe(2);
  });

  it('formats with full decimals', () => {
    expect(format(money(300000, 'AED'), 'en-US', { display: 'code' }).replace(/\s/g, ' ')).toBe('AED 3,000.00');
    expect(format(money(1500, 'OMR'), 'en-US', { display: 'code' }).replace(/\s/g, ' ')).toBe('OMR 1.500');
    expect(subtract(money(5, 'USD'), money(5, 'USD')).amount).toBe(0);
  });
});

describe('calendar', () => {
  it('knows Gulf weekends', () => {
    expect(weekendDays('AE')).toEqual([6, 0]);
    expect(weekendDays('QA')).toEqual([5, 6]);
    // 2026-11-13 is a Friday
    expect(isWeekend('2026-11-13', 'QA')).toBe(true);
    expect(isWeekend('2026-11-13', 'AE')).toBe(false);
    expect(isWeekend('2026-11-15', 'AE')).toBe(true);
    expect(addDays('2026-12-31', 1)).toBe('2027-01-01');
  });
});

describe('contracts', () => {
  const ReservationConfirmed = defineEvent('cars.ReservationConfirmed.v1', {
    schema: z.object({ reservationId: z.string().uuid(), total: z.number().int() }),
    description: 'A car reservation passed the Confirm gate.',
  });

  it('parses versioned names and validates payloads', () => {
    expect(ReservationConfirmed.context).toBe('cars');
    expect(ReservationConfirmed.version).toBe(1);
    expect(() => defineEvent('cars.reservationConfirmed', { schema: z.object({}), description: 'x' })).toThrow();
    const e = makeEvent(ReservationConfirmed, {
      id: 'e1',
      tenantId: 't1',
      key: 'cars.reservation:1',
      actor: { kind: 'user', id: 'u1' },
      payload: { reservationId: '00000000-0000-4000-8000-000000000001', total: 100 },
    });
    expect(e.name).toBe('cars.ReservationConfirmed.v1');
    expect(() =>
      makeEvent(ReservationConfirmed, { id: 'e2', tenantId: 't1', key: 'k', actor: { kind: 'system', id: null }, payload: { reservationId: 'nope', total: 1 } }),
    ).toThrow();
  });

  it('requires permissions on commands and refuses duplicates', () => {
    expect(() => defineCommand('cars.HoldReservation.v1', { schema: z.object({}), permission: '', description: 'x' })).toThrow();
    const reg = new ContractRegistry();
    const cmd = defineCommand('cars.HoldReservation.v1', { schema: z.object({ classId: z.string() }), permission: 'cars.reservations.create', description: 'Hold a car' });
    reg.register(cmd);
    reg.register(ReservationConfirmed);
    expect(() => reg.register(cmd)).toThrow(/twice/);
    expect(reg.list('command').map((c) => c.name)).toEqual(['cars.HoldReservation.v1']);
    expect(cmd.risk).toBe('reversible_write');
  });
});

const under25Luxury: Rule = {
  id: 'r-under25-lux',
  code: 'UNDER25_LUX',
  name: 'Under 25 in a luxury car needs manager approval',
  scope: 'each_driver',
  when: { all: [{ fact: 'driver.age', op: 'lt', value: 25 }, { fact: 'vehicle.class', op: 'eq', value: 'luxury' }] },
  effects: [
    { type: 'require_approval', reason: 'Driver under 25 in a luxury car', role: 'manager' },
    { type: 'add_fee', code: 'YOUNG', label: 'Young driver', amount: 5000, per: 'day' },
  ],
};

const visitorIdp: Rule = {
  id: 'r-visitor-idp',
  code: 'VISITOR_IDP',
  name: 'Visitor whose licence country is not accepted needs IDP, passport and visa',
  scope: 'each_driver',
  when: { all: [{ fact: 'driver.resident', op: 'eq', value: false }, { fact: 'driver.licenceCountry', op: 'nin', value: ['US', 'GB', 'DE', 'FR'] }] },
  effects: [
    { type: 'require', what: 'document', key: 'idp', by: 'handover' },
    { type: 'require', what: 'document', key: 'passport', by: 'handover' },
    { type: 'require', what: 'document', key: 'visa', by: 'handover' },
  ],
};

describe('rules', () => {
  const facts = {
    booking: { days: 3, channel: 'web' },
    vehicle: { class: 'luxury' },
    drivers: [
      { id: 'd1', age: 23, resident: false, licenceCountry: 'IN' },
      { id: 'd2', age: 40, resident: true, licenceCountry: 'AE' },
    ],
  };

  it('evaluates per driver with approvals, fees and requirements', () => {
    const o = evaluateRules([under25Luxury, visitorIdp], facts);
    expect(o.decision).toBe('approval');
    expect(o.approvals).toHaveLength(1);
    expect(o.approvals[0]!.subject).toEqual({ kind: 'driver', index: 0, id: 'd1' });
    expect(o.fees[0]!.total).toBe(15000);
    expect(o.requirements.map((r) => r.key)).toEqual(['idp', 'passport', 'visa']);
    expect(openRequirements(o, 'confirm', new Set())).toHaveLength(0);
    expect(openRequirements(o, 'handover', new Set(['document:idp']))).toHaveLength(2);
  });

  it('deny beats approval; requirements combine at the earliest gate; fees dedupe by code', () => {
    const rules: Rule[] = [
      under25Luxury,
      { id: 'r-deny', code: 'BLACKLIST', name: 'Blacklisted', when: { fact: 'customer.blacklisted', op: 'eq', value: true }, effects: [{ type: 'deny', reason: 'On the blacklist' }] },
      { id: 'r-pass1', code: 'P1', name: 'Passport by confirm', scope: 'each_driver', when: { always: true }, effects: [{ type: 'require', what: 'document', key: 'passport', by: 'confirm' }] },
      { id: 'r-pass2', code: 'P2', name: 'Passport by hand-over', scope: 'each_driver', when: { always: true }, effects: [{ type: 'require', what: 'document', key: 'passport', by: 'handover' }] },
      { id: 'r-young2', code: 'YOUNG2', name: 'Also young', priority: -5, scope: 'each_driver', when: { fact: 'driver.age', op: 'lt', value: 25 }, effects: [{ type: 'add_fee', code: 'YOUNG', label: 'dup', amount: 99999, per: 'day' }] },
    ];
    const o = evaluateRules(rules, { ...facts, customer: { blacklisted: true } });
    expect(o.decision).toBe('deny');
    expect(o.requirements.filter((r) => r.key === 'passport').every((r) => r.by === 'confirm')).toBe(true);
    expect(o.fees).toHaveLength(1);
    expect(o.fees[0]!.unit).toBe(5000); // higher-priority rule's fee wins
    expect(feeTotal(o)).toBe(15000);
  });

  it('is deterministic whatever the storage order (property)', () => {
    const rules: Rule[] = [
      under25Luxury,
      visitorIdp,
      { id: 'a', code: 'SETA', name: 'a', priority: 1, when: { always: true }, effects: [{ type: 'set', key: 'deposit', value: 3000 }] },
      { id: 'b', code: 'SETB', name: 'b', priority: 1, when: { always: true }, effects: [{ type: 'set', key: 'deposit', value: 5000 }] },
      { id: 'c', code: 'R1', name: 'c', when: { always: true }, effects: [{ type: 'restrict', key: 'payment', allowed: ['card', 'cash', 'link'] }] },
      { id: 'd', code: 'R2', name: 'd', when: { always: true }, effects: [{ type: 'restrict', key: 'payment', allowed: ['link', 'card'] }] },
    ];
    const base = canonicalJson(evaluateRules(rules, facts));
    let seed = 7;
    const rand = () => ((seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 31);
    for (let i = 0; i < 50; i++) {
      const shuffled = [...rules].sort(() => rand() - 0.5);
      expect(canonicalJson(evaluateRules(shuffled, facts))).toBe(base);
    }
    const o = evaluateRules(rules, facts);
    expect(o.values.deposit!.value).toBe(3000); // tie broken by id: "a" < "b"
    expect(o.overridden).toHaveLength(1);
    expect(o.restrictions.payment).toEqual(['card', 'link']);
  });

  it('never lets a missing fact switch a rule on, and reports it', () => {
    const r: Rule = { id: 'n', code: 'N', name: 'not resident', when: { not: { fact: 'driver.resident', op: 'eq', value: true } }, effects: [{ type: 'warn', message: 'x' }] };
    const o = evaluateRules([r], { driver: {} });
    expect(o.fired).toEqual([]);
    expect(o.unknownFacts).toEqual(['driver.resident']);
  });

  it('a fee can take its amount from a fact (a setting), and a zero amount is no fee', () => {
    const r: Rule = { id: 'f', code: 'YOUNG', name: 'young', scope: 'each_driver', when: { fact: 'driver.age', op: 'lt', value: 25 }, effects: [{ type: 'add_fee', code: 'YOUNG', label: 'Young', amountFact: 'settings.fee', per: 'day' }] };
    const facts = (fee: number) => ({ booking: { days: 2 }, settings: { fee }, drivers: [{ age: 22 }] });
    expect(evaluateRules([r], facts(4000)).fees[0]!.total).toBe(8000);
    expect(evaluateRules([r], facts(0)).fees).toHaveLength(0);
  });

  it('filters by stage and validates stored rules', () => {
    const r: Rule = { id: 's', code: 'S', name: 's', stages: ['handover'], when: { always: true }, effects: [{ type: 'warn', message: 'only at hand-over' }] };
    expect(evaluateRules([r], {}, { stage: 'search' }).warnings).toHaveLength(0);
    expect(evaluateRules([r], {}, { stage: 'handover' }).warnings).toHaveLength(1);
    expect(() => evaluateRules([{ ...r, effects: [{ type: 'explode' } as never] }], {})).toThrow();
    expect(() => evaluateRules([{ ...r, when: { fact: 'a; drop table', op: 'eq', value: 1 } }], {})).toThrow();
  });
});

describe('settings', () => {
  const minAge: SettingDef<number> = {
    key: 'cars.min_driver_age',
    context: 'cars',
    label: 'Minimum driver age',
    description: 'Youngest driver allowed.',
    schema: z.number().int().min(16).max(99),
    default: 21,
    levels: ['workspace', 'branch', 'vehicle_class', 'booking'],
    editRoles: ['owner', 'admin', 'manager'],
    locksAtConfirm: true,
    legal: 'higher',
  };
  const deposit: SettingDef<number> = {
    key: 'cars.deposit_amount',
    context: 'cars',
    label: 'Deposit',
    description: 'Deposit in minor units.',
    schema: z.number().int().min(0),
    default: 100000,
    levels: ['workspace', 'branch', 'vehicle_class', 'booking'],
    editRoles: ['owner', 'admin'],
    locksAtConfirm: true,
  };
  const holdDays: SettingDef<number> = {
    key: 'cars.deposit_hold_days',
    context: 'cars',
    label: 'Deposit hold days',
    description: 'Days the deposit is held after return.',
    schema: z.number().int().min(0).max(90),
    default: 21,
    levels: ['workspace', 'branch'],
    editRoles: ['owner'],
    locksAtConfirm: true,
    legal: 'lower',
  };

  it('most specific level wins and says where it came from', () => {
    const r = resolveSetting(deposit, [
      { level: 'workspace', value: 150000, setBy: 'Omar' },
      { level: 'vehicle_class', value: 300000, refLabel: 'Luxury', setBy: 'Sara' },
    ]);
    expect(r.value).toBe(300000);
    expect(explainSource(r)).toBe('from class Luxury, set by Sara');
    expect(resolveSetting(deposit, []).value).toBe(100000);
  });

  it('country legal bounds can only be tightened (property)', () => {
    for (let country = 16; country <= 30; country++) {
      for (let ws = 16; ws <= 30; ws++) {
        const r = resolveSetting(minAge, [
          { level: 'country', value: country },
          { level: 'workspace', value: ws },
        ]);
        expect(r.value).toBe(Math.max(country, ws));
        if (ws < country) expect(r.clamped).toEqual({ from: 'workspace', attempted: ws });
      }
    }
    const hold = resolveSetting(holdDays, [
      { level: 'country', value: 30 },
      { level: 'branch', value: 45 },
    ]);
    expect(hold.value).toBe(30);
    expect(explainSource(hold)).toMatch(/looser than the law/);
  });

  it('ignores disallowed levels and invalid values', () => {
    const r = resolveSetting(holdDays, [
      { level: 'workspace', value: 10 },
      { level: 'booking', value: 1 },
      { level: 'branch', value: 'soon' },
    ]);
    expect(r.value).toBe(10);
    expect(r.ignored).toEqual([
      { level: 'booking', why: 'level_not_allowed' },
      { level: 'branch', why: 'invalid' },
    ]);
  });

  it('registry checks changes', () => {
    const reg = new SettingsRegistry();
    reg.define(minAge);
    reg.define(deposit);
    expect(() => reg.define(minAge)).toThrow();
    expect(() => reg.define({ ...deposit, key: 'bad key' })).toThrow();
    expect(reg.checkChange({ key: 'cars.min_driver_age', level: 'branch', value: 18, role: 'owner', countryValue: 21 })).toMatchObject({ ok: false, error: 'looser_than_law' });
    expect(reg.checkChange({ key: 'cars.min_driver_age', level: 'branch', value: 23, role: 'sales' })).toMatchObject({ ok: false, error: 'forbidden' });
    expect(reg.checkChange({ key: 'cars.min_driver_age', level: 'branch', value: 23, role: 'owner', countryValue: 21 })).toEqual({ ok: true, value: 23 });
    expect(reg.lockingKeys()).toEqual(['cars.deposit_amount', 'cars.min_driver_age']);
    const all = reg.resolveAll({ 'cars.deposit_amount': [{ level: 'workspace', value: 5 }] });
    expect(all['cars.deposit_amount']!.value).toBe(5);
    expect(all['cars.min_driver_age']!.value).toBe(21);
  });
});

describe('snapshots', () => {
  it('matches node crypto SHA-256', () => {
    for (const s of ['', 'abc', 'رنت هاتش', 'x'.repeat(1000), JSON.stringify({ a: 1 })]) {
      expect(sha256Hex(s)).toBe(createHash('sha256').update(s, 'utf8').digest('hex'));
    }
  });

  it('hash is stable regardless of key order and detects changes (property)', () => {
    const a = takeSnapshot({ deposit: 300000, rate: { daily: 45000, currency: 'AED' }, extras: [1, 2] });
    const b = takeSnapshot({ extras: [1, 2], rate: { currency: 'AED', daily: 45000 }, deposit: 300000, ignored: undefined });
    expect(a.hash).toBe(b.hash);
    expect(verifySnapshot(a)).toBe(true);
    const tampered = { ...a, terms: { ...a.terms, deposit: 100 } };
    expect(verifySnapshot(tampered)).toBe(false);
  });
});

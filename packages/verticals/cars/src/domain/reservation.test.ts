import { describe, expect, it } from 'vitest';
import { assertMove, canMove, gateChecklist, gateOpen, headerStage, holdsCapacity, RESERVATION_STATUSES } from './reservation';

describe('reservation lifecycle', () => {
  it('allows the plan’s path and refuses shortcuts', () => {
    expect(canMove('draft', 'held')).toBe(true);
    expect(canMove('held', 'confirmed')).toBe(true);
    expect(canMove('held', 'pending_approval')).toBe(true);
    expect(canMove('confirmed', 'ready')).toBe(true);
    expect(canMove('ready', 'on_rent')).toBe(true);
    // Only a ready booking passes hand-over.
    expect(canMove('confirmed', 'on_rent')).toBe(false);
    expect(canMove('held', 'on_rent')).toBe(false);
    expect(() => assertMove('closed', 'confirmed')).toThrow(/closed booking cannot become confirmed/);
  });

  it('terminal states go nowhere; header stages map every status', () => {
    for (const s of ['closed', 'expired', 'declined', 'cancelled', 'no_show'] as const) for (const t of RESERVATION_STATUSES) expect(canMove(s, t)).toBe(false);
    expect(RESERVATION_STATUSES.map(headerStage)).toEqual(['draft', 'quote_sent', 'quote_sent', 'booked', 'booked', 'booked', 'completed', 'cancelled', 'cancelled', 'cancelled', 'cancelled']);
    expect(holdsCapacity('held')).toBe(true);
    expect(holdsCapacity('expired')).toBe(false);
  });

  it('computes the gate checklist', () => {
    const base = { held: true, approvalNeeded: true, approved: false, paymentRuleMet: true, requirements: [{ what: 'document', key: 'idp', label: 'IDP', by: 'handover' as const, satisfied: false }], driversVerified: false, signed: false, depositSecured: false, vehicleAssigned: false };
    const items = gateChecklist(base);
    expect(gateOpen(items, 'confirm')).toBe(false); // approval missing
    expect(gateOpen(gateChecklist({ ...base, approved: true }), 'confirm')).toBe(true);
    expect(gateOpen(gateChecklist({ ...base, approved: true }), 'handover')).toBe(false);
    const all = gateChecklist({ ...base, approved: true, requirements: [{ ...base.requirements[0]!, satisfied: true }], driversVerified: true, signed: true, depositSecured: true, vehicleAssigned: true });
    expect(gateOpen(all, 'handover')).toBe(true);
  });
});

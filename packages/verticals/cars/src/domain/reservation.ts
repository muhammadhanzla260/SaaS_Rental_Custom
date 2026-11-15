/**
 * Reservation lifecycle (plan section 6). Pure: the server enforces it, screens use it to show what
 * can happen next.
 *
 *   draft → held → (pending_approval) → confirmed → ready → on_rent → closed
 *   held → expired | declined          confirmed/ready → cancelled | no_show
 *
 * Three gates: Hold (capacity), Confirm (payment rule, approvals, terms locked), Hand-over (verified
 * drivers, signature, deposit, car assigned). Items finished later by link move confirmed → ready;
 * only a ready reservation can pass hand-over.
 */

export const RESERVATION_STATUSES = ['draft', 'held', 'pending_approval', 'confirmed', 'ready', 'on_rent', 'closed', 'expired', 'declined', 'cancelled', 'no_show'] as const;
export type ReservationStatus = (typeof RESERVATION_STATUSES)[number];

const NEXT: Record<ReservationStatus, readonly ReservationStatus[]> = {
  draft: ['held', 'cancelled'],
  held: ['pending_approval', 'confirmed', 'expired', 'declined', 'cancelled'],
  pending_approval: ['confirmed', 'declined', 'cancelled', 'expired'],
  confirmed: ['ready', 'cancelled', 'no_show'],
  ready: ['on_rent', 'confirmed', 'cancelled', 'no_show'],
  on_rent: ['closed'],
  closed: [],
  expired: [],
  declined: [],
  cancelled: [],
  no_show: [],
};

export function canMove(from: ReservationStatus, to: ReservationStatus): boolean {
  return NEXT[from].includes(to);
}

export function nextStatuses(from: ReservationStatus): readonly ReservationStatus[] {
  return NEXT[from];
}

export class TransitionError extends Error {}

export function assertMove(from: ReservationStatus, to: ReservationStatus): void {
  if (!canMove(from, to)) throw new TransitionError(`A ${label(from).toLowerCase()} booking cannot become ${label(to).toLowerCase()}.`);
}

/** Holds release capacity once a reservation is finished or dead. */
export function holdsCapacity(s: ReservationStatus): boolean {
  return s === 'held' || s === 'pending_approval' || s === 'confirmed' || s === 'ready' || s === 'on_rent';
}

/**
 * The coarse stage on the shared order header (its existing codes: draft, quote_sent, booked,
 * completed, cancelled), written in the same transaction as the detailed status.
 */
export function headerStage(s: ReservationStatus): 'draft' | 'quote_sent' | 'booked' | 'completed' | 'cancelled' {
  switch (s) {
    case 'draft':
      return 'draft';
    case 'held':
    case 'pending_approval':
      return 'quote_sent';
    case 'confirmed':
    case 'ready':
    case 'on_rent':
      return 'booked';
    case 'closed':
      return 'completed';
    default:
      return 'cancelled';
  }
}

export function label(s: ReservationStatus): string {
  return {
    draft: 'Draft', held: 'Held', pending_approval: 'Waiting for approval', confirmed: 'Confirmed', ready: 'Ready', on_rent: 'On rent', closed: 'Closed',
    expired: 'Expired', declined: 'Declined', cancelled: 'Cancelled', no_show: 'No-show',
  }[s];
}

export type GateItem = { key: string; label: string; done: boolean; gate: 'hold' | 'confirm' | 'handover' };

/**
 * The checklist for this booking, computed from what is known. Confirm needs the payment rule met and
 * approvals done; hand-over needs every driver verified, every required document, the signature, the
 * deposit and a car assigned.
 */
export function gateChecklist(input: {
  held: boolean;
  approvalNeeded: boolean;
  approved: boolean;
  paymentRuleMet: boolean;
  requirements: { what: string; key: string; label?: string; by: 'confirm' | 'handover'; satisfied: boolean }[];
  driversVerified: boolean;
  signed: boolean;
  depositSecured: boolean;
  vehicleAssigned: boolean;
}): GateItem[] {
  const items: GateItem[] = [
    { key: 'capacity', label: 'Car held for the dates', done: input.held, gate: 'hold' },
    { key: 'payment', label: 'Payment rule met', done: input.paymentRuleMet, gate: 'confirm' },
  ];
  if (input.approvalNeeded) items.push({ key: 'approval', label: 'Manager approval', done: input.approved, gate: 'confirm' });
  for (const r of input.requirements) items.push({ key: `${r.what}:${r.key}`, label: r.label ?? r.key, done: r.satisfied, gate: r.by });
  items.push(
    { key: 'drivers', label: 'Every driver verified', done: input.driversVerified, gate: 'handover' },
    { key: 'signature', label: 'Agreement signed', done: input.signed, gate: 'handover' },
    { key: 'deposit', label: 'Deposit secured', done: input.depositSecured, gate: 'handover' },
    { key: 'vehicle', label: 'Car assigned', done: input.vehicleAssigned, gate: 'handover' },
  );
  return items;
}

export function gateOpen(items: GateItem[], gate: 'confirm' | 'handover'): boolean {
  const order = { hold: 0, confirm: 1, handover: 2 } as const;
  return items.filter((i) => order[i.gate] <= order[gate]).every((i) => i.done);
}

/** Versioned domain events of the cars vertical (travel through the transactional outbox). */
import { defineEvent } from '@rental/kernel';
import { z } from 'zod';

const base = { reservationId: z.string().uuid(), number: z.string(), classId: z.string().uuid() };

export const ReservationHeld = defineEvent('cars.ReservationHeld.v1', {
  schema: z.object({ ...base, pickupAt: z.string(), returnAt: z.string(), total: z.number().int(), currency: z.string().length(3), holdExpiresAt: z.string() }),
  description: 'Capacity was held for a car reservation (Gate A).',
});
export const ReservationNeedsApproval = defineEvent('cars.ReservationNeedsApproval.v1', {
  schema: z.object({ ...base, approvalId: z.string().uuid(), reasons: z.array(z.string()) }),
  description: 'Confirm was requested but a rule or the risk check needs a person to approve.',
});
export const ReservationConfirmed = defineEvent('cars.ReservationConfirmed.v1', {
  schema: z.object({ ...base, total: z.number().int(), currency: z.string().length(3), snapshotHash: z.string() }),
  description: 'A car reservation passed the Confirm gate; its terms are locked.',
});
export const ReservationCancelled = defineEvent('cars.ReservationCancelled.v1', {
  schema: z.object({ ...base, from: z.string(), reason: z.string().nullable() }),
  description: 'A car reservation was cancelled, declined, expired or marked no-show.',
});
export const ReservationModified = defineEvent('cars.ReservationModified.v1', {
  schema: z.object({
    ...base,
    pickupAt: z.string(), returnAt: z.string(), total: z.number().int(), previousTotal: z.number().int(), currency: z.string().length(3),
    changes: z.array(z.string()), invoiceNumber: z.string().nullable(), creditNoteNumber: z.string().nullable(),
  }),
  description: 'A car reservation was changed (dates, car class, branch, extras, protection or discount) and re-priced.',
});
export const ReservationHandedOver = defineEvent('cars.ReservationHandedOver.v1', {
  schema: z.object({ ...base, vehicleId: z.string().uuid(), plate: z.string(), odometerKm: z.number().int(), fuelEighths: z.number().int(), inspectionId: z.string().uuid(), override: z.string().nullable() }),
  description: 'The car was handed over (or delivered) to the customer; the rental is on.',
});

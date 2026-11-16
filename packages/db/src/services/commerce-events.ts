/**
 * Domain events of the shared commerce context (travel through the transactional outbox). Any vertical
 * can subscribe; the order id says which booking the money belongs to.
 */
import { defineEvent } from '@rental/kernel';
import { z } from 'zod';

export const PaymentReceived = defineEvent('commerce.PaymentReceived.v1', {
  schema: z.object({
    paymentId: z.string().uuid(),
    orderId: z.string().uuid(),
    amount: z.number().int().positive(),
    currency: z.string().length(3),
    purpose: z.string(),
    method: z.string(),
    card: z.string().nullable(),
    receiptNumber: z.string().nullable(),
  }),
  description: 'Money arrived on an order: a card charge succeeded, a hold was captured, or cash or a transfer was recorded.',
});

/**
 * Payment methods an owner offers (payment plan, release 1). A method is something the customer can pick on
 * the quote page: Zelle, Venmo, cash, "pay the driver"... Cards come from a connected provider, not from here.
 * Everything is plain words on purpose: the owner should never need to know what a gateway is.
 */
import { z } from 'zod';

export const PAYMENT_KINDS = [
  { kind: 'cash', label: 'Cash', needsDetails: false, suggested: 'Pay in cash when we deliver or at pick-up.' },
  { kind: 'check', label: 'Check', needsDetails: false, suggested: 'Hand the check to our driver, or mail it to the office. Write {order} on it.' },
  { kind: 'zelle', label: 'Zelle', needsDetails: true, hint: 'Your Zelle email or phone number', suggested: 'Send {amount} by Zelle to [your Zelle email or phone]. Put {order} in the note.' },
  { kind: 'venmo', label: 'Venmo', needsDetails: true, hint: 'Your Venmo username', suggested: 'Send {amount} on Venmo to @[your Venmo name]. Put {order} in the note.' },
  { kind: 'cash_app', label: 'Cash App', needsDetails: true, hint: 'Your Cash App $cashtag', suggested: 'Send {amount} on Cash App to $[your cashtag]. Put {order} in the note.' },
  { kind: 'ach', label: 'Bank transfer', needsDetails: true, hint: 'Your bank transfer details', suggested: 'Send {amount} by bank transfer to [bank name, routing and account number]. Use {order} as the reference.' },
  { kind: 'pay_driver', label: 'Pay the driver', needsDetails: false, suggested: 'Pay our driver ({amount}, cash or check) when your order arrives.' },
  { kind: 'other', label: 'Other', needsDetails: true, hint: 'How the customer should pay', suggested: 'Tell the customer exactly how to pay.' },
] as const;
export type PaymentKind = (typeof PAYMENT_KINDS)[number]['kind'];
export const PAYMENT_KIND_VALUES = PAYMENT_KINDS.map((k) => k.kind) as [PaymentKind, ...PaymentKind[]];

export const kindInfo = (kind: string) => PAYMENT_KINDS.find((k) => k.kind === kind);

/** What a "pay the driver" choice is recorded as when the crew collects it. */
export const PAYMENT_APPLIES = ['both', 'deposit', 'balance'] as const;

/** Ready-made answers to "How do you want to get paid?". Each turns on the right methods in one click. */
export const PAYMENT_PRESETS = [
  { key: 'cards', title: 'Cards online', text: 'Customers pay by card on the quote page. Connect a card provider to switch this on.', methods: [] as PaymentKind[] },
  { key: 'cards_zelle', title: 'Cards, Zelle and Venmo', text: 'Cards plus the two apps most customers already use. Add your Zelle and Venmo details.', methods: ['zelle', 'venmo'] as PaymentKind[] },
  { key: 'driver', title: 'Pay the driver on delivery', text: 'Customers choose to pay cash or check to the driver when the order arrives.', methods: ['pay_driver'] as PaymentKind[] },
  { key: 'everything', title: 'Everything', text: 'Cards, Zelle, Venmo, cash, check and pay the driver, all offered.', methods: ['zelle', 'venmo', 'cash', 'check', 'pay_driver'] as PaymentKind[] },
] as const;
export type PaymentPresetKey = (typeof PAYMENT_PRESETS)[number]['key'];

const amount = z.union([z.literal(''), z.coerce.number().min(0, 'Use a positive amount.').max(1_000_000)]).optional()
  .transform((v) => (v === '' || v === undefined || v === 0 ? undefined : v));

export const paymentOptionSchema = z
  .object({
    id: z.uuid().optional(),
    kind: z.enum(PAYMENT_KIND_VALUES),
    label: z.string().trim().min(1, 'Give it a name your customers will recognise.').max(40, 'Keep the name under 40 characters.'),
    instructions: z.string().trim().max(600, 'Keep the instructions under 600 characters.').optional().transform((v) => v || undefined),
    enabled: z.boolean().default(true),
    locationId: z.uuid().nullable().default(null),
    appliesTo: z.enum(PAYMENT_APPLIES).default('both'),
    /** Dollars; empty means no limit. */
    minAmount: amount,
    maxAmount: amount,
  })
  .superRefine((v, ctx) => {
    if (v.enabled && kindInfo(v.kind)?.needsDetails && !v.instructions) {
      ctx.addIssue({ code: 'custom', path: ['instructions'], message: 'Add the details customers need to pay you, then switch it on.' });
    }
    if (v.enabled && /\[[^\]]+\]/.test(v.instructions ?? '')) {
      ctx.addIssue({ code: 'custom', path: ['instructions'], message: 'Replace the [bracketed] part with your own details.' });
    }
    if (v.minAmount !== undefined && v.maxAmount !== undefined && v.maxAmount < v.minAmount) {
      ctx.addIssue({ code: 'custom', path: ['maxAmount'], message: 'The largest amount cannot be below the smallest.' });
    }
  });
export type PaymentOptionInput = z.input<typeof paymentOptionSchema>;

/** Fill the {order} and {amount} placeholders for the customer. */
export function renderInstructions(text: string, vars: { order: string; amount: string }) {
  return text.replaceAll('{order}', vars.order).replaceAll('{amount}', vars.amount);
}

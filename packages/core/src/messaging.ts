/**
 * Customer messaging: message types, automation rules, template fields and
 * rendering, HTML checks and SMS segments. Pure functions, shared by the web
 * app (previews, instant sends) and the worker (scheduled sends).
 *
 * Timings follow the FreedomFun Odoo build (rental_email_log crons): pre-event
 * 3 days before start, day-before 1 day before, review 1 day after the end,
 * thank-you 2 days after, survey 7 days after, balance charged on event day.
 */
import { z } from 'zod';
import { BLOCK_KEYS, emailBlocks, sampleEmailData } from './email-blocks';
import { defaultEmailHtml } from './email-templates';
import { addDays, utcToWallTime, wallTimeToUtc } from './time';

// --- message types -------------------------------------------------------------------------

export type Channel = 'email' | 'sms';
export type MessageGroup = 'instant' | 'scheduled' | 'internal';

export const MESSAGE_TYPES = {
  quote: { label: 'Quote', group: 'instant', channels: ['email'], when: 'Sent when staff press Send quote. Includes the review, sign & pay link.' },
  invoice: { label: 'Invoice', group: 'instant', channels: ['email'], when: 'When staff press Email invoice: what is due, with a pay link.' },
  payment_partial: { label: 'Payment confirmation (partial)', group: 'instant', channels: ['email'], when: 'After a payment that leaves a balance. Also confirms the booking.' },
  payment_paid: { label: 'Payment confirmation (paid)', group: 'instant', channels: ['email'], when: 'After the payment that pays the order in full.' },
  booking_confirmation: { label: 'Booking confirmation', group: 'instant', channels: ['email'], when: 'When an order is booked without a payment (a paid booking gets the payment confirmation instead).' },
  cancellation: { label: 'Cancellation', group: 'instant', channels: ['email'], when: 'When an order is cancelled, with refund or credit details.' },
  card_declined: { label: 'Card declined', group: 'instant', channels: ['email', 'sms'], when: 'To the customer when a charge fails, with a pay-now link.' },
  coach_en_route: { label: 'Coach en route (Text 1)', group: 'instant', channels: ['sms'], when: 'When the coach presses Start En Route, with the ETA.' },
  coach_arriving: { label: 'Coach 5 minutes away (Text 2)', group: 'instant', channels: ['sms'], when: 'Once the coach’s live ETA is 5 minutes or less. Tracking then stops.' },
  pre_event: { label: 'Pre-event reminder', group: 'scheduled', channels: ['email'], when: 'Before the event: what to expect and how to prepare.' },
  quality_check: { label: 'Quality check text', group: 'scheduled', channels: ['sms'], when: 'To the on-site contact, confirming time and setup spot.' },
  day_before: { label: 'Day-before reminder', group: 'scheduled', channels: ['email'], when: 'The day before: arrival window and checklist.' },
  charge_balance: { label: 'Charge balance', group: 'scheduled', channels: ['email'], when: 'Charges the saved card for what is left, then sends the receipt.' },
  review_request: { label: 'Review request', group: 'scheduled', channels: ['email'], when: 'After the event: asks for a review.' },
  thank_you: { label: 'Thank you + survey', group: 'scheduled', channels: ['email'], when: 'After the event: thanks and a short survey.' },
  survey_reminder: { label: 'Survey reminder', group: 'scheduled', channels: ['email'], when: 'Only if the survey was not done.' },
  declined_alert: { label: 'Card declined (office)', group: 'internal', channels: ['email'], when: 'Tells the office a charge failed.' },
  last_minute: { label: 'Last-minute booking', group: 'internal', channels: ['email'], when: 'A booking made shortly before its event.' },
  change_request: { label: 'Customer asked for changes', group: 'internal', channels: ['email'], when: 'From the quote page’s Request changes.' },
  damage_report: { label: 'Damage reported', group: 'internal', channels: ['email'], when: 'A coach reported damage at close-out (warehouse maintenance flag on).' },
  payment_alert: { label: 'Payment needs attention', group: 'internal', channels: ['email'], when: 'A dispute, a refund made in Stripe, or a payment that arrived after the order was cancelled.' },
  daily_digest: { label: 'Tomorrow’s events', group: 'internal', channels: ['email'], when: 'Every evening: the events for tomorrow.' },
  weekly_report: { label: 'Weekly reports', group: 'internal', channels: ['email'], when: 'Mondays at 8:00 AM: the reports someone set to Email weekly.' },
  // Car rental (C3): instant customer emails for car bookings.
  car_confirmed: { label: 'Car booking confirmed', group: 'instant', channels: ['email', 'sms'], when: 'When a car booking is confirmed: car, pick-up, return, price and tax invoice number.' },
  car_receipt: { label: 'Car payment receipt', group: 'instant', channels: ['email'], when: 'After every payment or deposit on a car booking, with the receipt number.' },
  car_modified: { label: 'Car booking changed', group: 'instant', channels: ['email', 'sms'], when: 'When a car booking is changed: the new dates, car and price, and any new invoice.' },
  car_pickup_reminder: { label: 'Pick-up reminder', group: 'scheduled', channels: ['email', 'sms'], when: 'The day before pick-up: time, branch and map, what to bring, anything still missing.' },
  car_return_reminder: { label: 'Return reminder', group: 'scheduled', channels: ['email', 'sms'], when: 'Before the return time: where to return, the free grace period, fuel, and how to extend.' },
  car_handed_over: { label: 'Car handed over', group: 'instant', channels: ['email', 'sms'], when: 'At hand-over or delivery: the car and plate, km and fuel at check-out, damage noted, return details, roadside help.' },
  car_returned: { label: 'Car returned', group: 'instant', channels: ['email', 'sms'], when: 'At return: km and fuel, new damage, the charges and their invoice, when the deposit is released.' },
  car_review: { label: 'Thank you + review request', group: 'scheduled', channels: ['email'], when: 'The day after the return, at 10:00 branch time: thanks and a review link.' },
  car_deposit_released: { label: 'Deposit released', group: 'instant', channels: ['email', 'sms'], when: 'When the deposit goes back: how much, how, and when to expect it.' },
  car_cancelled: { label: 'Car booking cancelled', group: 'instant', channels: ['email', 'sms'], when: 'When a car booking is cancelled, with the credit note number.' },
  // Property management: to tenants, owners and staff. Switched on and off in Property settings.
  prop_rent_due: { label: 'Rent reminder', group: 'instant', channels: ['email', 'sms'], when: 'Before rent is due, if it is not paid yet: the amount and the due date.' },
  prop_rent_late: { label: 'Rent is late', group: 'instant', channels: ['email', 'sms'], when: 'When the grace days have passed and rent is still unpaid.' },
  prop_payment_received: { label: 'Payment received', group: 'instant', channels: ['email'], when: 'To the tenant, each time a payment is recorded: amount, method and what is still owed.' },
  prop_payment_returned: { label: 'Payment returned', group: 'instant', channels: ['email', 'sms'], when: 'To the tenant when a payment bounces, with what is now owed.' },
  prop_payout_sent: { label: 'Owner payment sent', group: 'instant', channels: ['email'], when: 'To the owner when their payment is marked sent.' },
  prop_statement_ready: { label: 'Owner statement ready', group: 'instant', channels: ['email'], when: 'To the owner when the monthly statement is issued.' },
  prop_renewal_offer: { label: 'Renewal offer', group: 'instant', channels: ['email'], when: 'To the tenant when a renewal is offered: new rent, term and the date the offer ends.' },
  prop_approval_needed: { label: 'Needs your approval (staff)', group: 'internal', channels: ['email'], when: 'To approvers when something waits for a second person: a payout, a month end, a deposit refund, a bank account.' },
  prop_job_assigned: { label: 'New job (to the vendor)', group: 'instant', channels: ['email', 'sms'], when: 'To the vendor when a work order is sent to them, with the job link.' },
  prop_repair_approval: { label: 'Repair needs the owner\'s approval', group: 'instant', channels: ['email'], when: 'To the owner when a repair costs more than their approval limit.' },
  prop_repair_update: { label: 'Repair update (to the tenant)', group: 'instant', channels: ['email', 'sms'], when: 'To the tenant when a repair is scheduled and when it is done.' },
  prop_owner_contribution: { label: 'Owner asked to add money', group: 'instant', channels: ['email'], when: 'To the owner when a repair costs more than the money held for them.' },
  prop_application_received: { label: 'Application received (to the applicant)', group: 'instant', channels: ['email'], when: 'To the applicant when their rental application arrives, with a link to check its status.' },
  prop_application_decision: { label: 'Application decision (to the applicant)', group: 'instant', channels: ['email'], when: 'To the applicant when their application is approved or declined. A decline based on a screening report includes the adverse action notice.' },
  prop_sign_request: { label: 'Lease to sign (to the tenant)', group: 'instant', channels: ['email'], when: 'To the tenant when a lease is sent for signature, with the signing link.' },
  prop_deadline: { label: 'Deadline coming up (staff)', group: 'internal', channels: ['email'], when: 'To approvers before a deadline: deposit refunds due, leases ending with no offer.' },
} as const satisfies Record<string, { label: string; group: MessageGroup; channels: readonly Channel[]; when: string }>;
export type MessageType = keyof typeof MESSAGE_TYPES;
export const MESSAGE_TYPE_KEYS = Object.keys(MESSAGE_TYPES) as MessageType[];
/** Car rental customer messages (listed in car workspaces only). */
export const CAR_MESSAGE_TYPES = ['car_confirmed', 'car_receipt', 'car_modified', 'car_cancelled', 'car_handed_over', 'car_returned', 'car_deposit_released', 'car_review', 'car_pickup_reminder', 'car_return_reminder'] as const satisfies readonly MessageType[];
export const CAR_REMINDER_TYPES = ['car_pickup_reminder', 'car_return_reminder'] as const satisfies readonly MessageType[];
/** Property management messages (switched in Property settings, listed in property workspaces only). */
export const PROPERTY_MESSAGE_TYPES = ['prop_rent_due', 'prop_rent_late', 'prop_payment_received', 'prop_payment_returned', 'prop_payout_sent', 'prop_statement_ready', 'prop_renewal_offer', 'prop_job_assigned', 'prop_repair_approval', 'prop_repair_update', 'prop_owner_contribution', 'prop_approval_needed', 'prop_deadline', 'prop_application_received', 'prop_application_decision', 'prop_sign_request'] as const satisfies readonly MessageType[];
const CAR_SET = new Set<string>([...CAR_MESSAGE_TYPES, ...PROPERTY_MESSAGE_TYPES]);
export const SCHEDULED_TYPES = MESSAGE_TYPE_KEYS.filter((k) => MESSAGE_TYPES[k].group === 'scheduled' && !CAR_SET.has(k));
export const INSTANT_TYPES = MESSAGE_TYPE_KEYS.filter((k) => MESSAGE_TYPES[k].group === 'instant' && !CAR_SET.has(k));

// --- automation settings (tenants.settings.messaging) ----------------------------------------

const hhmm = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Use a time like 09:00.');

export const scheduleRuleSchema = z.object({
  enabled: z.boolean(),
  /** 'charge' charges the saved card (charge_balance only). */
  channels: z.array(z.enum(['email', 'sms', 'charge'])).max(3),
  days: z.coerce.number().int().min(0).max(60),
  direction: z.enum(['before', 'after']),
  anchor: z.enum(['start', 'end']),
  time: hhmm,
});
export type ScheduleRule = z.infer<typeof scheduleRuleSchema>;

export type ScheduledType = 'pre_event' | 'quality_check' | 'day_before' | 'charge_balance' | 'review_request' | 'thank_you' | 'survey_reminder';
export const DEFAULT_SCHEDULES: Record<ScheduledType, ScheduleRule> = {
  pre_event: { enabled: true, channels: ['email'], days: 3, direction: 'before', anchor: 'start', time: '09:00' },
  quality_check: { enabled: true, channels: ['sms'], days: 2, direction: 'before', anchor: 'start', time: '10:00' },
  day_before: { enabled: true, channels: ['email'], days: 1, direction: 'before', anchor: 'start', time: '09:00' },
  charge_balance: { enabled: true, channels: ['charge', 'email'], days: 0, direction: 'before', anchor: 'start', time: '08:00' },
  review_request: { enabled: true, channels: ['email'], days: 1, direction: 'after', anchor: 'end', time: '10:00' },
  thank_you: { enabled: true, channels: ['email'], days: 2, direction: 'after', anchor: 'end', time: '10:00' },
  survey_reminder: { enabled: false, channels: ['email'], days: 7, direction: 'after', anchor: 'end', time: '10:00' },
};

const emailList = z.array(z.email('Enter a valid email address.')).max(10);

export const messagingSettingsSchema = z.object({
  /** Instant messages that are switched on. */
  instant: z.record(z.string(), z.boolean()).default({}),
  schedules: z.record(z.string(), scheduleRuleSchema).default({}),
  /** Car reminders: the pick-up reminder goes the day before at this branch time; the return reminder this many hours before. */
  carReminders: z.object({ pickupAt: hhmm.default('10:00'), returnHoursBefore: z.coerce.number().int().min(1).max(24).default(3) }).default({ pickupAt: '10:00', returnHoursBefore: 3 }),
  internal: z.record(z.string(), z.boolean()).default({}),
  replyTo: z.union([z.literal(''), z.email()]).default(''),
  cc: emailList.default([]),
  /** Which customer emails the CC addresses get a copy of (missing = the default for that type). */
  ccTypes: z.record(z.string(), z.boolean()).default({}),
  bcc: emailList.default([]),
  /** Declined cards, last-minute bookings, change requests and the daily digest go here. */
  alertsTo: emailList.default([]),
  quietFrom: hhmm.default('21:00'),
  quietTo: hhmm.default('08:00'),
  retries: z.coerce.number().int().min(0).max(10).default(3),
  /** Reminders are skipped for orders booked this close to the event. */
  skipRemindersWithinHours: z.coerce.number().int().min(0).max(240).default(48),
  lastMinuteHours: z.coerce.number().int().min(1).max(240).default(24),
  digestTime: hhmm.default('18:00'),
  /** Off until someone switches automations on (a new workspace never mails customers by surprise). */
  live: z.boolean().default(false),
});
export type MessagingSettings = z.infer<typeof messagingSettingsSchema>;

/** Customer emails, the ones the office can be copied on. */
export const CC_TYPES = MESSAGE_TYPE_KEYS.filter((k) => MESSAGE_TYPES[k].group !== 'internal' && (MESSAGE_TYPES[k].channels as readonly string[]).includes('email'));
/** Reminders and follow-ups are not copied by default: they would bury the bookings and payments. */
const CC_OFF_BY_DEFAULT = new Set<string>(['pre_event', 'day_before', 'review_request', 'thank_you', 'survey_reminder']);

/** Settings with every type filled in (defaults for anything not saved yet). */
export function resolveMessaging(m: MessagingSettings) {
  // Car emails keep their own switches too (listed only in car workspaces).
  const instant = Object.fromEntries([...INSTANT_TYPES, ...CAR_MESSAGE_TYPES].map((k) => [k, m.instant[k] ?? true])) as Record<string, boolean>;
  const schedules = Object.fromEntries(
    SCHEDULED_TYPES.map((k) => [k, m.schedules[k] ?? DEFAULT_SCHEDULES[k as ScheduledType]]),
  ) as Record<string, ScheduleRule>;
  const internal = Object.fromEntries(
    MESSAGE_TYPE_KEYS.filter((k) => MESSAGE_TYPES[k].group === 'internal' && !CAR_SET.has(k)).map((k) => [k, m.internal[k] ?? true]),
  ) as Record<string, boolean>;
  const ccOn = Object.fromEntries(CC_TYPES.map((k) => [k, m.ccTypes?.[k] ?? !CC_OFF_BY_DEFAULT.has(k)])) as Record<string, boolean>;
  return { ...m, instant, schedules, internal, ccOn };
}
export type ResolvedMessaging = ReturnType<typeof resolveMessaging>;

// --- scheduling -------------------------------------------------------------------------------

/** When a scheduled message is due: anchor's local date ± days, at the rule's local time. */
export function scheduledAt(rule: ScheduleRule, event: { startsAt: Date; endsAt: Date }, timeZone: string): Date {
  const anchor = rule.anchor === 'start' ? event.startsAt : event.endsAt;
  const local = utcToWallTime(anchor, timeZone).date;
  const date = addDays(local, rule.direction === 'before' ? -rule.days : rule.days);
  return wallTimeToUtc(date, rule.time, timeZone);
}

const minutes = (t: string) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));

/** Texts are never sent in quiet hours: a time inside them moves to the end of the quiet window. */
export function outsideQuietHours(at: Date, timeZone: string, from: string, to: string): Date {
  const { date, time } = utcToWallTime(at, timeZone);
  const t = minutes(time);
  const f = minutes(from);
  const e = minutes(to);
  const wraps = f > e; // e.g. 21:00 -> 08:00
  const inside = wraps ? t >= f || t < e : t >= f && t < e;
  if (!inside) return at;
  const day = wraps && t >= f ? addDays(date, 1) : date;
  return wallTimeToUtc(day, to, timeZone);
}

/** Short human line for a rule: "3 days before start · 09:00". */
export function describeRule(r: ScheduleRule) {
  const when = r.days === 0 ? (r.anchor === 'start' ? 'Event day' : 'Day it ends') : `${r.days} day${r.days === 1 ? '' : 's'} ${r.direction} ${r.anchor === 'start' ? 'start' : 'end'}`;
  return `${when} · ${r.time}`;
}

// --- template fields ---------------------------------------------------------------------------

export const TEMPLATE_FIELDS = [
  { key: 'customer.first_name', label: 'Customer first name', sample: 'Maria' },
  { key: 'customer.name', label: 'Customer name', sample: 'Maria Gonzalez' },
  { key: 'order.number', label: 'Order number', sample: 'Q-AUS-01043' },
  { key: 'order.total', label: 'Order total', sample: '$618.11' },
  { key: 'order.balance', label: 'Balance due', sample: '$432.68' },
  { key: 'event.type', label: 'Event type', sample: 'birthday party' },
  { key: 'event.date', label: 'Event date', sample: 'Saturday, Nov 7' },
  { key: 'event.time', label: 'Event time', sample: '1:00 – 6:00 PM' },
  { key: 'event.address', label: 'Event address', sample: '1890 Ranch Shopping Center, Cedar Park' },
  { key: 'event.items', label: 'Items', sample: 'Castle Bounce House, Popcorn Machine' },
  { key: 'deposit.amount', label: 'Deposit amount', sample: '$185.43' },
  { key: 'deposit.percent', label: 'Deposit percent', sample: '30%' },
  { key: 'payment.amount', label: 'Payment amount', sample: '$185.43' },
  { key: 'payment.number', label: 'Receipt number', sample: 'PAY-AUS-00412' },
  { key: 'card.last4', label: 'Card last 4', sample: '4242' },
  { key: 'invoice.number', label: 'Invoice number', sample: 'INV-2026-0205' },
  { key: 'invoice.amount', label: 'Invoice amount', sample: '$432.68' },
  { key: 'org.name', label: 'Business name', sample: 'Freedom Fun USA' },
  { key: 'org.phone', label: 'Business phone', sample: '(512) 981-5557' },
  { key: 'location.name', label: 'Location', sample: 'Austin' },
  { key: 'pay_link', label: 'Sign & pay link', sample: 'https://…/q/…' },
  { key: 'review_link', label: 'Review link', sample: 'https://g.page/r/…' },
  { key: 'reason', label: 'Reason', sample: 'Card declined' },
  { key: 'cancel.outcome', label: 'What happens to the money (cancellation)', sample: 'Rain check RC-0019 for $185.43, valid until November 7, 2027. Use it on a new date.' },
  { key: 'order.paid', label: 'Paid so far', sample: '$109.20' },
  { key: 'order.prepared_suffix', label: '" | Prepared by …" (empty if no salesperson)', sample: ' | Prepared by Sam Ortiz' },
  { key: 'event.days_to_go', label: 'Days to go ("3 days")', sample: '3 days' },
  { key: 'payment.status', label: 'Partial or paid in full', sample: 'Partial payment' },
  { key: 'payment.detail', label: 'How it was paid', sample: 'Card ending in 4242 · Oct 2, 2026' },
  { key: 'late_fee.text', label: 'Late-fee wording from Settings', sample: 'Under your lease, a late fee of $50.00 is charged when rent is still unpaid 3 days after it is due.' },
  { key: 'payment.next', label: 'What changes after a bounce (fee, autopay, certified funds)', sample: 'A returned-payment fee of $30.00 was added. Autopay is paused until your manager turns it back on.' },
  { key: 'org.location_name', label: 'Business - location', sample: 'Freedom Fun USA - Austin' },
  { key: 'org.email', label: 'Business email', sample: 'care@freedomfunusa.com' },
  { key: 'org.address', label: 'Business address', sample: '15122 Honeycomb Drive, Leander, TX 78641' },
  { key: 'org.website', label: 'Website', sample: 'www.freedomfunusa.com' },
  { key: 'org.website_url', label: 'Website link', sample: 'https://www.freedomfunusa.com' },
  { key: 'brand.color', label: 'Brand colour', sample: '#056690' },
  { key: 'brand.on_color', label: 'Text on brand colour', sample: '#ffffff' },
  { key: 'contract_link', label: 'Contract (PDF) link', sample: 'https://…/q/…/print?doc=agreement' },
  { key: 'quote_pdf_link', label: 'Quote (PDF) link', sample: 'https://…/q/…/print?doc=quote' },
  { key: 'coach.name', label: 'Coach name', sample: 'Alex Rivera' },
  { key: 'coach.eta_minutes', label: 'Coach ETA in minutes', sample: '5' },
  { key: 'booking.number', label: 'Car booking number', sample: 'R-MAR-00042' },
  { key: 'booking.car', label: 'Car (class and example)', sample: 'Economy · Nissan Sunny or similar' },
  { key: 'booking.pickup', label: 'Pick-up date and time', sample: 'Sat 14 Feb, 10:00' },
  { key: 'booking.return', label: 'Return date and time', sample: 'Tue 17 Feb, 10:00' },
  { key: 'booking.branch', label: 'Pick-up branch', sample: 'Dubai Marina' },
  { key: 'booking.deposit', label: 'Security deposit', sample: 'AED 1,000.00' },
  { key: 'booking.address', label: 'Pick-up branch address', sample: 'Marina Walk, Dubai Marina' },
  { key: 'booking.map_link', label: 'Map link to the branch', sample: 'https://maps.google.com/?q=25.08,55.14' },
  { key: 'booking.todo', label: 'What the customer still has to do (empty when nothing)', sample: 'Before pick-up: send your Emirates ID and sign the agreement from your booking link.' },
  { key: 'booking.grace', label: 'Free late-return grace', sample: '29 minutes' },
  { key: 'booking.return_branch', label: 'Return branch', sample: 'Dubai Marina' },
  { key: 'booking.vehicle', label: 'Car and plate', sample: 'Nissan Sunny · D 14521' },
  { key: 'booking.km_out', label: 'Odometer at hand-over', sample: '24,310' },
  { key: 'booking.fuel_out', label: 'Fuel at hand-over', sample: 'full' },
  { key: 'booking.damage_out', label: 'Damage noted at hand-over', sample: 'rear bumper scratch' },
  { key: 'booking.km_included', label: 'Kilometres included', sample: '250 km a day' },
  { key: 'booking.km_in', label: 'Odometer at return', sample: '24,935' },
  { key: 'booking.fuel_in', label: 'Fuel at return', sample: '3/4' },
  { key: 'booking.driven', label: 'Kilometres driven', sample: '625' },
  { key: 'booking.damage_in', label: 'New damage at return', sample: 'none' },
  { key: 'booking.charges', label: 'Return charges, one per line, with the invoice', sample: 'Return charges (invoice INV-000032): Fuel · 2/8 of a tank AED 60.00. Total AED 60.00.' },
  { key: 'booking.charges_short', label: 'Return charges in one sentence (for texts)', sample: 'Return charges: AED 60.00.' },
  { key: 'booking.deposit_release', label: 'Deposit release date', sample: '19 Dec 2026' },
  { key: 'booking.deposit_back', label: 'Deposit coming back (amount and how)', sample: 'AED 1,000.00 hold on your card ending 4242 is cancelled' },
  { key: 'booking.deposit_when', label: 'When the customer sees the deposit back', sample: 'Your bank removes the hold within 3 to 7 working days.' },
  { key: 'coach.eta_sentence', label: '" Estimated arrival: … minutes." (empty without an ETA)', sample: ' Estimated arrival: 18 minutes.' },
  { key: 'property.name', label: 'Property', sample: 'Elm House, 12 Elm St' },
  { key: 'lease.number', label: 'Lease number', sample: 'L-00012' },
  { key: 'rent.amount', label: 'Rent amount', sample: '$1,800.00' },
  { key: 'rent.due_date', label: 'Rent due date', sample: 'Jan 1, 2027' },
  { key: 'balance.due', label: 'What the tenant owes now', sample: '$1,800.00' },
  { key: 'payout.amount', label: 'Amount paid to the owner', sample: '$1,156.00' },
  { key: 'statement.period', label: 'Statement month', sample: 'December 2026' },
  { key: 'renewal.rent', label: 'Renewal rent', sample: '$1,900.00' },
  { key: 'renewal.term', label: 'Renewal term', sample: 'Feb 1, 2027 to Jan 31, 2028' },
  { key: 'renewal.expires', label: 'Renewal offer open until', sample: 'Jan 4, 2027' },
  { key: 'portal_link', label: 'Link to their portal', sample: 'https://app.renthatch.com/tenant/mg-property' },
  { key: 'job.number', label: 'Work order number', sample: 'WO-00012' },
  { key: 'job.title', label: 'What the job is', sample: 'Kitchen sink leaking' },
  { key: 'job.address', label: 'Job address', sample: '12 Elm St, San Antonio' },
  { key: 'job.when', label: 'Job date', sample: 'Jan 6, 2027' },
  { key: 'job.status', label: 'Job news', sample: 'is scheduled for Jan 6, 2027' },
  { key: 'job_link', label: 'Link to the job (vendor)', sample: 'https://app.renthatch.com/job/…' },
  { key: 'repair.amount', label: 'Repair cost', sample: '$450.00' },
  { key: 'contribution.amount', label: 'Amount the owner is asked to add', sample: '$250.00' },
  { key: 'application.number', label: 'Application number', sample: 'APP-00012' },
  { key: 'listing.headline', label: 'Listing headline', sample: '3-bed house near the Pearl' },
  { key: 'status_link', label: 'Link to check the application', sample: 'https://app.renthatch.com/apply/status/…' },
  { key: 'decision.text', label: 'The decision and what it means', sample: 'Your application has been approved. We will send the lease to sign shortly.' },
  { key: 'sign_link', label: 'Link to sign the lease', sample: 'https://app.renthatch.com/sign/…' },
  { key: 'sign.days', label: 'Days the signing link works', sample: '14' },
  { key: 'alert.what', label: 'What needs attention (staff)', sample: 'An owner payout of $1,156.00 for 1 owner' },
  { key: 'alert.link', label: 'Where to act (staff)', sample: 'https://app.renthatch.com/mg-property/property/payouts' },
] as const;
export type TemplateFieldKey = (typeof TEMPLATE_FIELDS)[number]['key'];
/** The fields a car rental email can use (the editor's insert palette in car workspaces). */
export const CAR_TEMPLATE_FIELD_KEYS: readonly string[] = [
  'customer.first_name', 'customer.name', 'booking.number', 'booking.car', 'booking.pickup', 'booking.return', 'booking.branch', 'booking.deposit',
  'booking.address', 'booking.map_link', 'booking.todo', 'booking.grace', 'booking.return_branch',
  'booking.vehicle', 'booking.km_out', 'booking.fuel_out', 'booking.damage_out', 'booking.km_included',
  'booking.km_in', 'booking.fuel_in', 'booking.driven', 'booking.damage_in', 'booking.charges', 'booking.charges_short', 'booking.deposit_release', 'review_link',
  'booking.deposit_back', 'booking.deposit_when',
  'order.total', 'order.paid', 'order.balance', 'payment.amount', 'payment.number', 'payment.detail', 'invoice.number',
  'reason', 'cancel.outcome', 'pay_link', 'org.name', 'org.phone', 'org.email', 'location.name',
];
/** The fields a property management message can use. */
export const PROPERTY_TEMPLATE_FIELD_KEYS: readonly string[] = [
  'customer.first_name', 'customer.name', 'property.name', 'lease.number', 'rent.amount', 'rent.due_date', 'balance.due', 'payment.amount', 'payment.detail', 'payment.next', 'late_fee.text',
  'payout.amount', 'statement.period', 'job.number', 'job.title', 'job.address', 'job.when', 'job.status', 'job_link', 'repair.amount', 'contribution.amount', 'application.number', 'listing.headline', 'status_link', 'decision.text', 'sign_link', 'sign.days', 'renewal.rent', 'renewal.term', 'renewal.expires', 'portal_link', 'alert.what', 'alert.link', 'reason', 'org.name', 'org.phone', 'org.email',
];
/** Sample values for car email previews (a Dubai booking in AED). */
export const CAR_SAMPLE_FIELDS: FieldValues = {
  'customer.first_name': 'Omar', 'customer.name': 'Omar Khalid', 'booking.number': 'R-MAR-00042', 'order.number': 'R-MAR-00042',
  'booking.car': 'Economy · Nissan Sunny or similar', 'booking.pickup': 'Sat 14 Feb, 10:00', 'booking.return': 'Tue 17 Feb, 10:00', 'booking.branch': 'Dubai Marina',
  'booking.deposit': 'AED 1,000.00', 'order.total': 'AED 297.00', 'order.paid': 'AED 150.00', 'order.balance': 'AED 147.00',
  'payment.amount': 'AED 150.00', 'payment.number': 'RCT-000017', 'payment.detail': 'card ending 4242', 'invoice.number': 'INV-000031',
  'reason': 'customer changed plans', 'cancel.outcome': 'Credit note CN-000004 cancels the invoice. You have paid AED 150.00; any refund goes back to the way you paid.',
  'location.name': 'Dubai Marina',
  'booking.address': 'Marina Walk, Dubai Marina', 'booking.map_link': 'https://maps.google.com/?q=25.0805,55.1403',
  'booking.todo': 'Before pick-up: send your Emirates ID and sign the agreement from your booking link.', 'booking.grace': '29 minutes', 'booking.return_branch': 'Dubai Marina',
  'booking.vehicle': 'Nissan Sunny · D 14521', 'booking.km_out': '24,310', 'booking.fuel_out': 'full', 'booking.damage_out': 'rear bumper scratch', 'booking.km_included': '250 km a day',
  'booking.km_in': '24,935', 'booking.fuel_in': '3/4', 'booking.driven': '625', 'booking.damage_in': 'none',
  'booking.charges': 'Return charges (invoice INV-000032): Fuel · 2/8 of a tank AED 60.00. Total AED 60.00.', 'booking.charges_short': 'Return charges: AED 60.00.', 'booking.deposit_release': '19 Dec 2026',
  'booking.deposit_back': 'AED 940.00 refunded to your card ending 4242 (AED 60.00 was used for the return charges)', 'booking.deposit_when': 'Refunds usually show on your statement within 5 to 10 working days.',
};

export type FieldValues = Partial<Record<string, string>>;
export const SAMPLE_FIELDS: FieldValues = Object.fromEntries(TEMPLATE_FIELDS.map((f) => [f.key, f.sample]));
const KNOWN = new Set<string>([...TEMPLATE_FIELDS.map((f) => f.key), ...BLOCK_KEYS]);

// {field} or {{field}}; unknown fields are left exactly as typed.
const FIELD_RE = /\{\{?\s*([a-z_]+(?:\.[a-z_0-9]+)?)\s*\}?\}/g;

export function fieldsIn(text: string) {
  const found = new Set<string>();
  for (const m of text.matchAll(FIELD_RE)) found.add(m[1]!);
  return { known: [...found].filter((f) => KNOWN.has(f)), unknown: [...found].filter((f) => !KNOWN.has(f)) };
}

export function fillFields(text: string, values: FieldValues, escape: (s: string) => string = (s) => s) {
  // Blocks are HTML we generate (already escaped inside), so they go in as is.
  return text.replace(FIELD_RE, (whole, key: string) => (KNOWN.has(key) && values[key] != null ? (BLOCK_KEYS.has(key) ? values[key]! : escape(values[key]!)) : whole));
}

/** Preview values: the sample fields plus every block rendered from the sample order in this brand. */
export function sampleFields(brand: { color: string; onColor: string }, orgName: string, logoUrl: string | null = null, type?: MessageType): FieldValues {
  const stage = type === 'quote' ? 'quote' : type === 'booking_confirmation' ? 'unpaid' : type === 'payment_paid' || type === 'charge_balance' ? 'paid' : 'deposit';
  return { ...SAMPLE_FIELDS, 'brand.color': brand.color, 'brand.on_color': brand.onColor, 'org.name': orgName, ...emailBlocks(sampleEmailData(brand, orgName, stage), logoUrl) };
}

export const escapeHtml = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

// --- templates -----------------------------------------------------------------------------------

export const templateSchema = z.object({
  subject: z.string().trim().max(200).default(''),
  body: z.string().max(20000).default(''),
  buttonText: z.string().trim().max(60).default(''),
  mode: z.enum(['builder', 'raw']).default('builder'),
  rawSource: z.string().max(400_000).default(''),
  rawKind: z.enum(['html', 'xml']).default('html'),
  attachDocument: z.boolean().default(false),
  attachAgreement: z.boolean().default(false),
  tracking: z.boolean().default(false),
  autoPlainText: z.boolean().default(true),
});
export type TemplateInput = z.infer<typeof templateSchema>;

type Default = { subject: string; body: string; buttonText: string; button: 'pay_link' | 'review_link' | null; attachDocument?: boolean; attachAgreement?: boolean };
const sms = (body: string): Default => ({ subject: '', body, buttonText: '', button: null });

/** Starting copy for every message (FreedomFun tone). Edited per workspace in the template editor. */
export const DEFAULT_TEMPLATES: Record<MessageType, Partial<Record<Channel, Default>>> = {
  quote: { email: { subject: 'Your quote {order.number} is ready, {customer.first_name}', button: 'pay_link', buttonText: 'Review, sign & pay', attachDocument: true,
    body: 'Hi {customer.first_name},\n\nThanks for thinking of us for your {event.type} on {event.date}. Your quote is ready.\n\nReview it, accept our policies, sign and pay the {deposit.percent} deposit to lock in your date. Until then, items are not reserved.' } },
  invoice: { email: { subject: 'Invoice {invoice.number} from {org.name}', button: 'pay_link', buttonText: 'Pay {invoice.amount}', attachDocument: true,
    body: 'Hi {customer.first_name},\n\nHere is invoice {invoice.number} for order {order.number} ({event.date}). The amount due is {invoice.amount}.' } },
  payment_partial: { email: { subject: 'Payment Confirmation (Partial) - Order #{order.number}', button: 'pay_link', buttonText: 'Pay remaining balance',
    body: 'Hi {customer.first_name},\n\nThank you! We received {payment.amount} for order {order.number}. Receipt number {payment.number}.\n\nRemaining balance: {order.balance}.' } },
  payment_paid: { email: { subject: 'Payment Confirmation (Paid in Full) - Order #{order.number}', button: null, buttonText: '',
    body: 'Hi {customer.first_name},\n\nThank you! We received {payment.amount} for order {order.number}. Receipt number {payment.number}. You are paid in full.' } },
  booking_confirmation: { email: { subject: 'You’re booked! {order.number} on {event.date}', button: null, buttonText: '', attachAgreement: true,
    body: 'Hi {customer.first_name},\n\nYour {event.type} on {event.date} ({event.time}) is booked and your equipment is reserved.\n\nWe’ll set up at {event.address}. The balance of {order.balance} is charged on the event day. Your signed rental agreement is attached.' } },
  cancellation: { email: { subject: 'Order {order.number} is cancelled', button: null, buttonText: '',
    body: 'Hi {customer.first_name},\n\nYour order {order.number} for {event.date} has been cancelled ({reason}).\n\n{cancel.outcome}\n\nIf this is a surprise, reply to this email and we’ll sort it out.' } },
  card_declined: {
    email: { subject: 'Payment for {order.number} didn’t go through', button: 'pay_link', buttonText: 'Pay now',
      body: 'Hi {customer.first_name},\n\nWe tried to charge {invoice.amount} for your event on {event.date}, but the card was declined. Please pay with the link below so we can keep your booking.' },
    sms: sms('{org.name}: the payment for your {event.date} event was declined. Pay here: {pay_link}'),
  },
  // Odoo freedomfun_coach_portal wording.
  coach_en_route: { sms: sms('{org.name}: Coach {coach.name} is en route to your location.{coach.eta_sentence}') },
  coach_arriving: { sms: sms('{org.name}: Coach {coach.name} is about 5 minutes away from your location! (ETA ~{coach.eta_minutes} min)') },
  pre_event: { email: { subject: '3 days to go — {order.number}', button: null, buttonText: '',
    body: 'Hi {customer.first_name},\n\nYour {event.type} is coming up on {event.date} ({event.time}). Please make sure the setup area is clear and there is a power outlet within 50 ft.\n\nQuestions? Just reply.' } },
  quality_check: { sms: sms('Hi! {org.name} here. Confirming {event.date} {event.time} at {event.address}. Reply YES to confirm or call {org.phone}.') },
  day_before: { email: { subject: 'Your event is tomorrow! — {order.number}', button: null, buttonText: '',
    body: 'Hi {customer.first_name},\n\nWe’re all set for tomorrow, {event.date}. Our crew will arrive before {event.time} to set up {event.items}.' } },
  charge_balance: { email: { subject: 'Receipt {payment.number} · balance paid', button: null, buttonText: '',
    body: 'Hi {customer.first_name},\n\nToday is the day! We charged the balance of {payment.amount} to your card ending {card.last4}. Receipt {payment.number}.' } },
  review_request: { email: { subject: 'Thank you from {org.name} — we’d love your feedback!', button: 'review_link', buttonText: 'Leave a review',
    body: 'Hi {customer.first_name},\n\nThanks for celebrating with us! If you had a great time, a quick review means the world to a small business.' } },
  thank_you: { email: { subject: 'Thank you from {org.name}!', button: null, buttonText: '',
    body: 'Hi {customer.first_name},\n\nThank you for choosing us for your {event.type}. We hope everyone had a blast.' } },
  survey_reminder: { email: { subject: 'How did we do? — {customer.first_name}', button: null, buttonText: '',
    body: 'Hi {customer.first_name},\n\nWe’d love to hear how your event went. It only takes a minute.' } },
  declined_alert: { email: { subject: 'Card declined: {order.number} · {customer.name}', button: null, buttonText: '',
    body: 'A charge of {invoice.amount} for {order.number} ({event.date}) was declined: {reason}. The customer was sent a pay link.' } },
  last_minute: { email: { subject: 'Last-minute booking: {order.number} on {event.date}', button: null, buttonText: '',
    body: '{customer.name} booked {event.items} for {event.date} {event.time} at {event.address}.' } },
  change_request: { email: { subject: '{customer.name} asked for changes to {order.number}', button: null, buttonText: '',
    body: '{customer.name} asked for changes to quote {order.number} ({event.date}):\n\n{reason}' } },
  damage_report: { email: { subject: 'Damage reported: {order.number} · {customer.name}', button: null, buttonText: '',
    body: 'Coach {coach.name} reported damage at close-out for {order.number} ({event.date}):\n\n{reason}\n\nThe warehouse maintenance flag is on. Check the equipment before it goes out again.' } },
  payment_alert: { email: { subject: 'Payment: {order.number} · {customer.name}', button: null, buttonText: '', body: '{reason}' } },
  daily_digest: { email: { subject: 'Tomorrow’s events', button: null, buttonText: '', body: '{reason}' } },
  weekly_report: { email: { subject: 'Your Monday reports', button: null, buttonText: '', body: '{reason}' } },
  car_confirmed: {
    sms: sms('{org.name}: booking {booking.number} confirmed. {booking.car}, pick-up {booking.pickup} at {booking.branch}. Send documents and sign: {pay_link}'),
    email: { subject: 'Booking {booking.number} confirmed: {booking.car} from {booking.pickup}', button: 'pay_link', buttonText: 'Send documents & sign',
    body: 'Hi {customer.first_name},\n\nYour car is booked. Pick it up at {booking.branch} on {booking.pickup} and return it by {booking.return}.\n\nPlease bring your driving licence and ID (passport or Emirates ID) for every driver. A security deposit of {booking.deposit} is taken at pick-up. Send photos of your documents and sign the rental agreement now, and pick-up takes minutes.\n\nYour tax invoice is {invoice.number}. Questions? Just reply to this email.' } },
  car_receipt: { email: { subject: 'Receipt {payment.number}: {payment.amount} for booking {booking.number}', button: null, buttonText: '',
    body: 'Hi {customer.first_name},\n\nThank you. We received {payment.amount} ({payment.detail}) for booking {booking.number}.\n\nLeft to pay: {order.balance}.' } },
  car_modified: {
    sms: sms('{org.name}: booking {booking.number} changed. Pick-up {booking.pickup} at {booking.branch}, return {booking.return}. Review and sign: {pay_link}'),
    email: { subject: 'Booking {booking.number} changed: {booking.car} from {booking.pickup}', button: 'pay_link', buttonText: 'Review & sign again',
    body: 'Hi {customer.first_name},\n\nYour booking {booking.number} has been changed ({reason}). Pick-up is now at {booking.branch} on {booking.pickup}, return by {booking.return}.\n\n{cancel.outcome}\n\nQuestions? Just reply to this email.' } },
  car_pickup_reminder: {
    sms: sms('{org.name}: see you tomorrow! Pick-up {booking.pickup} at {booking.branch}. {booking.todo} Map: {booking.map_link}'),
    email: { subject: 'Tomorrow: your {booking.car} at {booking.branch}, {booking.pickup}', button: 'pay_link', buttonText: 'Open my booking',
      body: 'Hi {customer.first_name},\n\nYour car is ready for you tomorrow. Pick-up: {booking.pickup} at {booking.branch}, {booking.address}. Directions: {booking.map_link}\n\nPlease bring the driving licence and ID of every driver, and a credit card in the main driver’s name for the {booking.deposit} security deposit.\n\n{booking.todo}' } },
  car_return_reminder: {
    sms: sms('{org.name}: please return your car by {booking.return} at {booking.return_branch}. Need longer? {pay_link}'),
    email: { subject: 'Return reminder: {booking.number} is due back {booking.return}', button: 'pay_link', buttonText: 'Need longer? Extend',
      body: 'Hi {customer.first_name},\n\nYour rental is due back {booking.return} at {booking.return_branch}. Up to {booking.grace} late is free; after that late hours are charged.\n\nPlease return the car with the same fuel level to avoid a refuelling charge. Need it longer? Reply or use the link below before the return time.' } },
  car_handed_over: {
    sms: sms('{org.name}: enjoy your drive! {booking.vehicle}, {booking.km_out} km, fuel {booking.fuel_out}. Return by {booking.return} at {booking.return_branch}. Help: {org.phone}'),
    email: { subject: 'Your {booking.vehicle} is on the road: return by {booking.return}', button: 'pay_link', buttonText: 'My booking & agreement',
      body: 'Hi {customer.first_name},\n\nEnjoy your drive. Here is what we recorded together at hand-over:\n\nCar: {booking.vehicle}\nOdometer: {booking.km_out} km · Fuel: {booking.fuel_out}\nDamage noted: {booking.damage_out}\nIncluded: {booking.km_included}\n\nReturn by {booking.return} at {booking.return_branch}, with the same fuel level.\n\nIn an accident, call the police first (999) and then us on {org.phone}: insurance needs a police report. Tolls and traffic fines during the rental are charged to you with an admin fee.' } },
  car_returned: {
    sms: sms('{org.name}: thanks, your car is back ({booking.km_in} km, fuel {booking.fuel_in}). {booking.charges_short} Deposit released on {booking.deposit_release}.'),
    email: { subject: 'Car returned: booking {booking.number}', button: 'pay_link', buttonText: 'My booking',
      body: 'Hi {customer.first_name},\n\nThank you, your car is back. What we recorded at return:\n\nOdometer: {booking.km_in} km ({booking.driven} km driven) · Fuel: {booking.fuel_in}\nNew damage: {booking.damage_in}\n\n{booking.charges}\n\nYour security deposit is released on {booking.deposit_release} (traffic fines and tolls can take that long to reach us). Questions about any charge? Just reply.' } },
  car_review: { email: { subject: 'Thank you from {org.name}: how was your drive?', button: 'review_link', buttonText: 'Leave a review',
    body: 'Hi {customer.first_name},\n\nThank you for renting with us. If you enjoyed the car and the service, a quick review helps other drivers find us. It takes a minute.' } },
  car_deposit_released: {
    sms: sms('{org.name}: your deposit for booking {booking.number} is released: {booking.deposit_back}. {booking.deposit_when}'),
    email: { subject: 'Your deposit for booking {booking.number} is released', button: null, buttonText: '',
      body: 'Hi {customer.first_name},\n\nGood news: your security deposit for booking {booking.number} is released. {booking.deposit_back}.\n\n{booking.deposit_when}\n\nThank you for renting with us.' } },
  prop_rent_due: {
    sms: sms('{org.name}: rent of {rent.amount} for {property.name} is due {rent.due_date}. Balance: {balance.due}.'),
    email: { subject: 'Rent of {rent.amount} is due {rent.due_date}', button: null, buttonText: '',
      body: 'Hi {customer.first_name},\n\nA friendly reminder that rent of {rent.amount} for {property.name} is due on {rent.due_date}. Your balance today is {balance.due}.\n\nSee your payments and balance at any time: {portal_link}\n\nAlready paid? Thank you, you can ignore this email.' } },
  prop_rent_late: {
    sms: sms('{org.name}: rent for {property.name} due {rent.due_date} is unpaid. Balance {balance.due}. Please pay or call {org.phone}.'),
    email: { subject: 'Rent for {property.name} is past due', button: null, buttonText: '',
      body: 'Hi {customer.first_name},\n\nWe have not received the rent of {rent.amount} that was due on {rent.due_date} for {property.name}. Your balance is now {balance.due}.\n\n{late_fee.text}\n\nPlease pay as soon as you can. If something has come up, reply to this email or call {org.phone} and we will talk it through.' } },
  prop_payment_received: { email: { subject: 'Payment of {payment.amount} received', button: null, buttonText: '',
    body: 'Hi {customer.first_name},\n\nThank you. We received {payment.amount} ({payment.detail}) for {property.name}.\n\nYour balance is now {balance.due}. Checks and bank payments count as paid once they clear.\n\nYour tenant portal: {portal_link}' } },
  prop_payment_returned: {
    sms: sms('{org.name}: your payment of {payment.amount} for {property.name} was returned by the bank. Balance {balance.due}. Please call {org.phone}.'),
    email: { subject: 'Your payment of {payment.amount} was returned', button: null, buttonText: '',
      body: 'Hi {customer.first_name},\n\nYour bank returned the payment of {payment.amount} for {property.name} ({reason}). Your balance is now {balance.due}.\n\n{payment.next}\n\nPlease pay again, or reply to this email or call {org.phone} if you think this is a mistake.' } },
  prop_payout_sent: { email: { subject: 'We sent you {payout.amount}', button: null, buttonText: '',
    body: 'Hi {customer.first_name},\n\nWe have sent your owner payment of {payout.amount} for {property.name}. Bank transfers usually arrive in 1 to 3 business days.\n\nSee every payment and statement in your owner portal: {portal_link}' } },
  prop_statement_ready: { email: { subject: 'Your owner statement for {statement.period}', button: null, buttonText: '',
    body: 'Hi {customer.first_name},\n\nYour statement for {statement.period} is ready: rent received, our fees, payments to you and the balance we hold.\n\nOpen it in your owner portal: {portal_link}' } },
  prop_renewal_offer: { email: { subject: 'Renewal offer for {property.name}', button: null, buttonText: '',
    body: 'Hi {customer.first_name},\n\nWe would love you to stay at {property.name}. We are offering a renewal at {renewal.rent} a month, {renewal.term}.\n\nThis offer is open until {renewal.expires}. Reply to this email to accept or ask any questions.' } },
  prop_job_assigned: {
    sms: sms('{org.name}: new job {job.number} at {job.address}: {job.title}. Details: {job_link}'),
    email: { subject: 'New job {job.number}: {job.title}', button: null, buttonText: '',
      body: 'Hi {customer.first_name},\n\nWe have a job for you at {job.address}: {job.title}.\n\nOpen the job to see the details, set the date, mark it done and send your invoice: {job_link}\n\nQuestions? Call {org.phone}.' } },
  prop_repair_approval: { email: { subject: 'Please approve a repair at {property.name}', button: null, buttonText: '',
    body: 'Hi {customer.first_name},\n\nA repair at {property.name} needs your approval: {job.title}, about {repair.amount}.\n\nApprove or decline it in your owner portal: {portal_link}\n\nQuestions? Reply to this email or call {org.phone}.' } },
  prop_repair_update: {
    sms: sms('{org.name}: your repair ({job.title}) {job.status}.'),
    email: { subject: 'Your repair {job.status}', button: null, buttonText: '',
      body: 'Hi {customer.first_name},\n\nYour repair request "{job.title}" at {property.name} {job.status}.\n\nQuestions? Reply to this email or call {org.phone}.' } },
  prop_owner_contribution: { email: { subject: 'Please add {contribution.amount} for {property.name}', button: null, buttonText: '',
    body: 'Hi {customer.first_name},\n\nWe need {contribution.amount} more for {property.name} to cover: {reason}.\n\nPlease send it to the trust account by check or bank transfer, or call {org.phone} to talk it through. Your owner portal: {portal_link}' } },
  prop_approval_needed: { email: { subject: 'Waiting for your approval: {alert.what}', button: null, buttonText: '',
    body: '{alert.what} is waiting for a second person to approve it.\n\nReview it here: {alert.link}' } },
  prop_application_received: { email: { subject: 'We received your application {application.number}', button: null, buttonText: '',
    body: 'Hi {customer.first_name},\n\nThank you for applying for {listing.headline}. Your application number is {application.number}.\n\nCheck where it stands at any time: {status_link}\n\nQuestions? Reply to this email or call {org.phone}.' } },
  prop_application_decision: { email: { subject: 'Your application {application.number}', button: null, buttonText: '',
    body: 'Hi {customer.first_name},\n\n{decision.text}\n\nQuestions? Reply to this email or call {org.phone}.' } },
  prop_sign_request: { email: { subject: 'Your lease for {property.name} is ready to sign', button: null, buttonText: '',
    body: 'Hi {customer.first_name},\n\nYour lease for {property.name} is ready. Read it and sign here: {sign_link}\n\nThe link works for {sign.days} days. Questions? Reply to this email or call {org.phone}.' } },
  prop_deadline: { email: { subject: 'Coming up: {alert.what}', button: null, buttonText: '',
    body: '{alert.what}\n\nSee it here: {alert.link}' } },
  car_cancelled: {
    sms: sms('{org.name}: booking {booking.number} is cancelled ({reason}). Questions? Call {org.phone}.'),
    email: { subject: 'Booking {booking.number} is cancelled', button: null, buttonText: '',
    body: 'Hi {customer.first_name},\n\nYour booking {booking.number} ({booking.car}, {booking.pickup}) has been cancelled: {reason}.\n\n{cancel.outcome}\n\nIf this is a surprise, reply to this email and we will sort it out.' } },
};

export function defaultTemplate(type: MessageType, channel: Channel): TemplateInput & { button: Default['button'] } {
  const d = DEFAULT_TEMPLATES[type][channel] ?? DEFAULT_TEMPLATES[type].email ?? sms('');
  const base = { ...templateSchema.parse({}), subject: d.subject, body: d.body, buttonText: d.buttonText, attachDocument: !!d.attachDocument, attachAgreement: !!d.attachAgreement, button: d.button };
  // The order emails ship as HTML in the Odoo layout (staff edit the HTML); the rest use the builder.
  const html = channel === 'email' ? defaultEmailHtml(type) : null;
  return html ? { ...base, subject: html.subject, mode: 'raw', rawSource: html.html, rawKind: 'html' } : base;
}

// --- HTML checks ------------------------------------------------------------------------------------

export type HtmlCheck = { key: string; level: 'pass' | 'warn' | 'fail'; text: string };

/** Email apps block scripts and handlers: remove them (and other active content) before sending. */
export function sanitizeEmailHtml(html: string) {
  return html
    .replace(/<script\b[\s\S]*?<\/script\s*>/gi, '')
    .replace(/<script\b[^>]*\/?>/gi, '')
    .replace(/<(iframe|object|embed|frame|frameset|applet)\b[\s\S]*?(<\/\1\s*>|\/>)/gi, '')
    .replace(/\son[a-z]+\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi, '')
    .replace(/(href|src)\s*=\s*(["'])\s*javascript:[^"']*\2/gi, '$1="#"');
}

/** Checks shown under an uploaded template (design 21): parse, fields, scripts, size. */
export function checkTemplateSource(source: string, kind: 'html' | 'xml'): HtmlCheck[] {
  const checks: HtmlCheck[] = [];
  const trimmed = source.trim();
  if (!trimmed) return [{ key: 'empty', level: 'fail', text: 'Nothing uploaded yet.' }];
  if (kind === 'xml') {
    const opens = (trimmed.match(/<([a-zA-Z][\w:-]*)(\s[^>]*)?(?<!\/)>/g) ?? []).length;
    const closes = (trimmed.match(/<\/[a-zA-Z][\w:-]*\s*>/g) ?? []).length;
    checks.push(opens === closes ? { key: 'parse', level: 'pass', text: 'XML is well-formed' } : { key: 'parse', level: 'fail', text: `XML is not well-formed (${opens} opening and ${closes} closing tags)` });
  } else {
    const ok = /<(html|body|table|div|p)\b/i.test(trimmed);
    checks.push(ok ? { key: 'parse', level: 'pass', text: 'HTML parsed' } : { key: 'parse', level: 'warn', text: 'No HTML structure found (sent as plain markup)' });
  }
  const f = fieldsIn(trimmed);
  checks.push({ key: 'fields', level: 'pass', text: `${f.known.length} field${f.known.length === 1 ? '' : 's'} found${f.known.length ? `: ${f.known.join(', ')}` : ''}` });
  if (f.unknown.length) checks.push({ key: 'unknown', level: 'warn', text: `Unknown fields left as typed: ${f.unknown.join(', ')}` });
  const scripts = (trimmed.match(/<script\b/gi) ?? []).length + (trimmed.match(/\son[a-z]+\s*=/gi) ?? []).length;
  checks.push(scripts ? { key: 'scripts', level: 'warn', text: `${scripts} script${scripts === 1 ? '' : 's'} found. Email apps block scripts, so they are stripped before sending.` } : { key: 'scripts', level: 'pass', text: 'No scripts' });
  const kb = new TextEncoder().encode(trimmed).length / 1024;
  checks.push(kb > 100 ? { key: 'size', level: 'warn', text: `${kb.toFixed(0)} KB — Gmail clips emails over 100 KB` } : { key: 'size', level: 'pass', text: `${kb.toFixed(1)} KB (under 100 KB)` });
  return checks;
}

export function htmlToText(html: string) {
  return html
    .replace(/<(style|head|script)\b[\s\S]*?<\/\1>/gi, '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|tr|h[1-6]|li)>/gi, '\n')
    .replace(/<a\b[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/gi, '$2 ($1)')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'")
    .replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n')
    .trim();
}

// --- SMS ------------------------------------------------------------------------------------------------

const GSM = /^[@£$¥èéùìòÇ\nØø\rÅåΔ_ΦΓΛΩΠΨΣΘΞ ÆæßÉ!"#¤%&'()*+,\-./0-9:;<=>?¡A-ZÄÖÑÜ§¿a-zäöñüà^{}\\[~\]|€]*$/;

/** Segments a text uses: GSM-7 160/153 per part, otherwise UCS-2 70/67. */
export function smsSegments(text: string) {
  const gsm = GSM.test(text);
  const len = gsm ? [...text].reduce((n, ch) => n + ('^{}\\[~]|€'.includes(ch) ? 2 : 1), 0) : [...text].length;
  const single = gsm ? 160 : 70;
  const multi = gsm ? 153 : 67;
  return { length: len, encoding: gsm ? 'GSM-7' : 'Unicode', segments: len === 0 ? 0 : len <= single ? 1 : Math.ceil(len / multi) };
}

// --- branded layout ----------------------------------------------------------------------------------

export type EmailBrand = {
  orgName: string; locationName?: string | null; brandColor: string; onBrand: string; logoUrl?: string | null; phone?: string | null;
  address?: string | null; footer?: string | null; header?: 'band' | 'white';
};
export type EmailSummary = { label: string; value: string }[];

/**
 * The builder layout (design 21): logo header, message, order summary, one
 * button, footer. Table-based and inline-styled so it survives Gmail and Outlook.
 */
export function builderEmail(opts: { brand: EmailBrand; body: string; summary?: EmailSummary; button?: { text: string; url: string } | null; preheader?: string }) {
  const b = opts.brand;
  const band = b.header !== 'white';
  const paras = opts.body.split(/\n{2,}/).map((p) => `<p style="margin:0 0 14px;font-size:16px;line-height:1.55;color:#353C48">${escapeHtml(p).replace(/\n/g, '<br>')}</p>`).join('');
  const logo = b.logoUrl
    ? `<img src="${escapeHtml(b.logoUrl)}" alt="" width="36" height="36" style="display:block;border-radius:8px;background:#fff;object-fit:contain">`
    : `<div style="width:36px;height:36px;border-radius:8px;background:${band ? 'rgba(255,255,255,.18)' : b.brandColor};color:${band ? b.onBrand : b.onBrand};font:700 14px/36px Arial,sans-serif;text-align:center">${escapeHtml(b.orgName.split(/\s+/).slice(0, 2).map((w) => w[0]).join('').toUpperCase())}</div>`;
  const summary = opts.summary?.length
    ? `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:6px 0 18px;border:1px solid #E2E5EA;border-radius:12px">${opts.summary
        .map((r, i) => `<tr><td style="padding:10px 16px;font-size:14px;color:#535C6B;${i ? 'border-top:1px solid #EEF0F3;' : ''}">${escapeHtml(r.label)}</td><td align="right" style="padding:10px 16px;font:600 14px Menlo,Consolas,monospace;color:#10131A;${i ? 'border-top:1px solid #EEF0F3;' : ''}">${escapeHtml(r.value)}</td></tr>`)
        .join('')}</table>`
    : '';
  const button = opts.button?.url
    ? `<p style="margin:8px 0 22px"><a href="${escapeHtml(opts.button.url)}" style="display:inline-block;background:${b.brandColor};color:${b.onBrand};text-decoration:none;font-weight:600;font-size:16px;padding:13px 22px;border-radius:10px">${escapeHtml(opts.button.text)}</a></p>`
    : '';
  const footer = [b.orgName, b.locationName, b.phone].filter(Boolean).map((s) => escapeHtml(s!)).join(' · ');
  const html = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"></head><body style="margin:0;background:#F3F4F6;font-family:Geist,'Segoe UI',Helvetica,Arial,sans-serif">
<span style="display:none;max-height:0;overflow:hidden">${escapeHtml(opts.preheader ?? '')}</span>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="padding:24px 12px"><tr><td align="center">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:600px;background:#ffffff;border-radius:16px;overflow:hidden;border:1px solid #E2E5EA">
<tr><td style="padding:18px 24px;${band ? `background:${b.brandColor};` : 'border-bottom:1px solid #EEF0F3;'}"><table role="presentation" cellpadding="0" cellspacing="0"><tr><td>${logo}</td><td style="padding-left:12px;font:700 19px Arial,sans-serif;color:${band ? b.onBrand : '#10131A'}">${escapeHtml(b.orgName)}${b.locationName ? ` · ${escapeHtml(b.locationName)}` : ''}</td></tr></table></td></tr>
<tr><td style="padding:26px 24px 8px">${paras}${summary}${button}</td></tr>
<tr><td style="padding:16px 24px;background:#F7F8FA;font-size:13px;line-height:1.5;color:#535C6B">${footer}${b.address ? `<br>${escapeHtml(b.address)}` : ''}<br>Reply to this email to reach the office.${b.footer ? `<br><br>${escapeHtml(b.footer)}` : ''}</td></tr>
</table></td></tr></table></body></html>`;
  return html;
}

/** Footer appended to uploaded templates ("we only add the legally required ... footer"). */
export function legalFooterHtml(b: EmailBrand) {
  return `<div style="padding:16px;font:12px Arial,sans-serif;color:#7D8594;text-align:center">${escapeHtml([b.orgName, b.address].filter(Boolean).join(' · '))}<br>You receive this because you booked with ${escapeHtml(b.orgName)}. Reply to this email with questions.</div>`;
}

export type RenderedMessage = { subject: string; html: string | null; text: string };

/** Render one message from its template (builder or uploaded), with fields filled. */
/** With no business phone on file, wording that offers a call is dropped instead of reading "call ." (QA AM-08). */
function withoutBlankPhone(text: string, v: FieldValues): string {
  if ((v as Record<string, unknown>)['org.phone']) return text;
  return text
    .replace(/Questions\? Call \{org\.phone\}\./g, 'Questions? Reply to this email.')
    .replace(/Please call \{org\.phone\}\./g, 'Please contact us.')
    .replace(/,? or call \{org\.phone\}( to talk it through)?/g, '')
    .replace(/ ?\{org\.phone\}/g, '');
}

export function renderMessage(opts: {
  channel: Channel; template: TemplateInput & { button?: Default['button'] }; values: FieldValues; brand: EmailBrand; summary?: EmailSummary;
  links: { pay_link?: string | null; review_link?: string | null };
}): RenderedMessage {
  const v = { ...opts.values, pay_link: opts.links.pay_link ?? opts.values.pay_link, review_link: opts.links.review_link ?? opts.values.review_link };
  if (opts.channel === 'sms') return { subject: '', html: null, text: fillFields(withoutBlankPhone(opts.template.body, v), v) };
  const subject = fillFields(opts.template.subject, v);
  if (opts.template.mode === 'raw') {
    const filled = fillFields(opts.template.rawSource, v, escapeHtml);
    const clean = sanitizeEmailHtml(filled);
    // Our own layouts carry the footer already (data-legal-footer); anything else gets ours.
    const html = /data-legal-footer/.test(clean) ? clean
      : /<\/body>/i.test(clean) ? clean.replace(/<\/body>/i, `${legalFooterHtml(opts.brand)}</body>`) : `${clean}${legalFooterHtml(opts.brand)}`;
    return { subject, html, text: htmlToText(html) };
  }
  // A field left blank (optional wording) must not leave a gap of empty lines.
  const body = fillFields(withoutBlankPhone(opts.template.body, v), v).replace(/\n{3,}/g, '\n\n');
  const target = opts.template.button === 'review_link' ? v.review_link : opts.template.button === 'pay_link' ? v.pay_link : null;
  const button = opts.template.buttonText && target ? { text: fillFields(opts.template.buttonText, v), url: target } : null;
  const html = builderEmail({ brand: opts.brand, body, summary: opts.summary, button, preheader: body.split('\n').find((l) => l.trim() && !/^hi\b/i.test(l)) });
  const text = [body, ...(opts.summary ?? []).map((r) => `${r.label}: ${r.value}`), button ? `${button.text}: ${button.url}` : '', [opts.brand.orgName, opts.brand.phone].filter(Boolean).join(' · ')]
    .filter(Boolean)
    .join('\n\n');
  return { subject, html, text };
}

import type { PricingFormula, PricingLocks, ProductPricing, ServiceMode } from '@rental/core';
import type { Role } from '@rental/kernel';

export type Addr = { line1: string; line2: string; city: string; region: string; postalCode: string; country: string; lat?: number; lng?: number };

export type BuilderLocation = {
  id: string; name: string; code: string; timezone: string; lat: number | null; lng: number | null; isPrimary: boolean; taxPercent: number;
  rules: { unit: 'mi' | 'km'; freeDistance: number; rateStaffed: number; rateDropoff: number }; paused: boolean;
  /** ZIP codes this location serves (empty = no list). Orders outside are flagged, not blocked. */
  servedZips: string[];
};

export type BuilderProduct = {
  id: string; name: string; kind: string; categoryId: string | null; icon: string | null; tint: string | null; imageUrl: string | null;
  pricing: ProductPricing; branchPrices: { locationId: string; mode: ServiceMode; priceCents: number }[]; minHours: number | null; taxable: boolean;
  turnaroundMinutes: number | null; suggestedAddonIds: string[]; tracking: string; fromCents: number; active: boolean;
};

export type BuilderCustomer = {
  id: string; name: string; firstName: string | null; email: string | null; phone: string | null; phoneSecondary: string | null; country: string;
  taxExempt: boolean; orderCount: number; tags: string[]; source: string | null; billingAddress: Addr;
  addresses: { id: string; label: string; kind: string; address: Addr }[];
};

export type BuilderCredit = { id: string; code: string; kind: string; label: string; balanceCents: number; validUntil: string | null; reason: string | null };

export type Billing = { name?: string; email?: string; phone?: string; phone2?: string; address?: Partial<Addr> };

export type BuilderOrder = {
  id: string; number: string; status: string; version: number; locationId: string; customerId: string; eventType: string | null;
  startsAt: string; endsAt: string; multiDay: boolean; cancelOutcome: string | null;
  /** Paid by card through the gateway (can go back to the card on cancel). */
  cardPaidCents: number; giftCardPaidCents: number; cardFeeCents: number; refundCardFeeDefault: boolean; discountNote: string | null; setupMap: SetupMap | null; policyAcks: Record<string, { at: string; by: string | null }>; eventLocationName: string | null; eventAddress: Addr; customerAddressId: string | null;
  contact: { name: string; mobile: string; email: string; confirmed: boolean };
  eventMiles: number | null; milesOverridden: boolean; travelInfo: Record<string, unknown> | null;
  setupSurface: string | null; eventLocationFee: boolean; eventLocationFeeCents: number; billing: Billing;
  salespersonUserId: string | null; referredByCustomerId: string | null; source: string | null;
  damageWaiver: boolean; damageWaiverPercent: number; travelFeeCents: number; travelFeeOverridden: boolean;
  discountKind: 'percent' | 'amount' | null; discountValue: number | null; couponCode: string | null; couponCents: number;
  taxPercent: number; taxOverridden: boolean; depositKind: 'percent' | 'amount' | 'none'; depositValue: number;
  internalNotes: string; customerNotes: string; totalCents: number; depositDueCents: number; paidCents: number; creditCents: number;
  unpaidReason: string | null; expectedPaymentOn: string | null; followUpNotes: string | null; cancelReason: string | null; bookedAt: string | null;
  /** Made with Duplicate order: the original's number, and the date and time as copied (ISO), for the same-date warning. */
  copiedFrom: { number: string | null; startsAt: string | null; endsAt: string | null } | null;
  lines: { id: string; productId: string | null; name: string; serviceMode: ServiceMode; quantity: number; taxable: boolean; flatRate: boolean; unitCents: number; priceOverridden: boolean; setupSurface: string | null; baseCents: number | null; extraRateCents: number | null }[];
  /** What the order was priced with (rules, tax, travel, each line); Settings changes since do not apply. */
  locks: PricingLocks;
  credits: { creditId: string; amountCents: number }[];
  payments: { id: string; number: string; method: string; amountCents: number; tipCents: number; reference: string | null; receivedAt: string; status: string; cardLast4: string | null }[];
  invoices: { id: string; number: string; kind: string; amountCents: number; paidCents: number; status: string; dueOn: string | null; autoCharge: boolean }[];
  versions: { version: number; action: string; diff: Record<string, { from: string; to: string }>; totals: { totalCents?: number }; actorName: string | null; reason: string | null; at: string }[];
};

export type SetupMap = { id: string; name: string; url: string };

export type BuilderData = {
  slug: string; currency: string; country: string; orgTimezone: string;
  locations: BuilderLocation[]; defaultLocationId: string | null; defaultDate: string | null;
  booking: {
    surfaces: { code: string; label: string; feeCents: number }[]; waiverPercent: number; waiverDefaultOn: boolean; depositPercent: number;
    /** Today's price formula, for new orders (a saved order uses its own, in order.locks). */
    formula: PricingFormula;
    cleanupMinutes: number; locationFeeCents: number; minimumBookingCents: number;
  };
  products: BuilderProduct[]; categories: { id: string; name: string }[]; salespeople: { userId: string; name: string }[];
  me: { userId: string; role: Role };
  perms: { create: boolean; overridePrice: boolean; overrideTax: boolean; recordPayment: boolean; refund: boolean; editCustomers: boolean };
  readOnly: boolean;
  /** Policies staff confirm for the customer when booking (the agreement's, without the waiver). */
  policies: { key: string; title: string; text: string }[];
  /** The customer already signed the agreement online (then no staff confirmation is needed). */
  signedOnline: boolean;
  /** Card payments in Payment Options: locations with Stripe connected, and the customer's saved card. */
  cards: { locations: Record<string, { testMode: boolean; publishableKey: string }>; saved: { customerId: string; brand: string | null; last4: string | null; expMonth: number | null; expYear: number | null } | null };
  /** Rain checks stay valid this many months (Agreement settings). */
  rainCheckMonths: number;
  customer: BuilderCustomer | null;
  credits: BuilderCredit[];
  order: BuilderOrder | null;
  /** The customer said on the quote page how they will pay (Zelle, cash, pay the driver...), until staff record it. */
  promise: { label: string; kind: string; amountCents: number; plan: string; at: string } | null;
};

/** One editable line in the builder. `price` is the typed unit price ('' = automatic). */
export type DraftLine = {
  key: string; productId: string | null; name: string; serviceMode: ServiceMode; quantity: number; taxable: boolean; flatRate: boolean;
  /** The saved line this is; keeps what it was priced with. Absent for a line added in the builder. */
  lineId?: string | null;
  price: string; setupSurface: string | null;
  /** Locked on the order (Odoo): the mode's base package and the additional-time rate, in dollars. '' = the product's price. */
  basePrice: string; extraRate: string;
};

export type DepositRule = '30' | '50' | 'full' | 'none' | 'custom';

export type Draft = {
  locationId: string;
  customer: BuilderCustomer | null;
  billing: { name: string; email: string; phone: string; phone2: string; address: Addr };
  salespersonUserId: string; source: string; referredBy: { id: string; name: string } | null;
  eventType: string; date: string; start: string; durationMin: number;
  /** Rental spans several calendar days (start date & time → end date & time). */
  multiDay: boolean;
  addressChoice: string; // 'saved:<id>' | 'billing' | 'other'
  eventAddress: Addr; saveAddress: boolean; eventLocationName: string;
  miles: string; milesOverridden: boolean; depotId: string | null; milesNote: string | null;
  setupSurface: string; eventLocationFee: boolean; eventLocationFeeAmount: string;
  contact: { name: string; mobile: string; email: string; confirmed: boolean };
  lines: DraftLine[];
  internalNotes: string; customerNotes: string;
  damageWaiver: boolean; waiverPercent: string;
  travelOverride: string | null;
  discountKind: 'percent' | 'amount'; discountValue: string; discountNote: string;
  setupMap: SetupMap | null;
  couponCode: string; coupon: { code: string; kind: 'percent' | 'amount'; value: number; label: string } | null;
  taxPercent: string; taxOverridden: boolean;
  credits: Record<string, { on: boolean; amount: string }>;
  depositRule: DepositRule; depositCustomKind: 'percent' | 'amount'; depositCustomValue: string;
};

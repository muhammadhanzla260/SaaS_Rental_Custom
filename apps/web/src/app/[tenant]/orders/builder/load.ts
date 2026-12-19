import 'server-only';
import { notFound } from 'next/navigation';
import { policyText, parseLocationSettings, resolveAgreement, type ServiceMode } from '@rental/core';
import { getCustomer, getOrder, getPaymentCredentials, latestSignature, listCategories, refundablePayments, listLocations, listProducts, listSalespeople, orderInvoices, pricingOf, pricingLocksOf, savedCard, travelRules, usableCredits, pendingPromise } from '@rental/db';
import { getFile } from '@rental/platform';
import { fileUrl } from '@/lib/urls';
import { pageContext } from '@/server/guards';
import { db } from '@/server/db';
import type { Billing, BuilderCustomer, BuilderData } from './types';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

async function customerFor(tenantId: string, id: string): Promise<BuilderCustomer | null> {
  const c = await getCustomer(db, tenantId, id);
  if (!c) return null;
  return {
    id: c.id, name: c.displayName ?? 'Customer', firstName: c.firstName, email: c.email, phone: c.phone, phoneSecondary: c.phoneSecondary, country: c.country,
    taxExempt: c.taxExempt, orderCount: c.orderCount, tags: c.tags, source: c.source,
    billingAddress: { line1: c.line1 ?? '', line2: c.line2 ?? '', city: c.city ?? '', region: c.region ?? '', postalCode: c.postalCode ?? '', country: c.country, lat: c.lat ?? undefined, lng: c.lng ?? undefined },
    addresses: c.addresses.map((a) => ({
      id: a.id, label: a.label, kind: a.kind,
      address: { line1: a.line1 ?? '', line2: a.line2 ?? '', city: a.city ?? '', region: a.region ?? '', postalCode: a.postalCode ?? '', country: a.country, lat: a.lat ?? undefined, lng: a.lng ?? undefined },
    })),
  };
}

/** Everything the order screen needs, priced and permission-checked on the server. */
export async function loadBuilder(slug: string, orderId: string | null, opts: { customerId?: string; date?: string; locationId?: string } = {}): Promise<BuilderData> {
  const ctx = await pageContext(slug, orderId ? 'orders.view' : 'orders.create');
  if (orderId && !UUID.test(orderId)) notFound();
  const order = orderId ? await getOrder(db, ctx.tenant.id, orderId) : null;
  if (orderId && !order) notFound();

  const [locations, products, categories, salespeople, invoices] = await Promise.all([
    listLocations(db, ctx.tenant.id),
    listProducts(db, ctx.tenant.id, { includeArchived: !!order }),
    listCategories(db, ctx.tenant.id),
    listSalespeople(db, ctx.tenant.id),
    order ? orderInvoices(db, ctx.tenant.id, order.id) : Promise.resolve([]),
  ]);
  const customerId = order?.customerId ?? (opts.customerId && UUID.test(opts.customerId) ? opts.customerId : null);
  const [customer, credits] = customerId
    ? await Promise.all([customerFor(ctx.tenant.id, customerId), usableCredits(db, ctx.tenant.id, customerId, order?.id ?? null)])
    : [null, []];
  const prefs = ctx.prefs;
  const [map, signature, refundable, card, gateways, promise] = await Promise.all([
    order?.setupMapFileId ? getFile(db, ctx.tenant.id, order.setupMapFileId) : Promise.resolve(null),
    order ? latestSignature(db, ctx.tenant.id, order.id) : Promise.resolve(null),
    order && order.paidCents > 0 ? refundablePayments(db, ctx.tenant.id, order.id) : Promise.resolve([]),
    customerId ? savedCard(db, ctx.tenant.id, customerId, 'stripe') : Promise.resolve(null),
    // Which locations can take cards (each may have its own Stripe account). Only the mode and the public key leave the server.
    Promise.all(locations.map(async (l) => [l.id, await getPaymentCredentials(db, ctx.tenant.id, l.id)] as const)),
    order ? pendingPromise(db, ctx.tenant.id, order.id) : Promise.resolve(null),
  ]);
  const agreement = resolveAgreement(prefs.agreement);
  // A copy's first version holds its date and time as copied, and which order it came from.
  const created = order?.copiedFromOrderId ? order.versions.find((v) => v.action === 'created') : null;
  const createdAs = (created?.diff ?? {}) as Record<string, string>;
  const usedIds = new Set(order?.lines.map((l) => l.productId) ?? []);

  return {
    slug,
    promise: promise ? { label: promise.label, kind: promise.kind, amountCents: promise.amountCents, plan: promise.plan, at: promise.createdAt.toISOString() } : null,
    currency: ctx.tenant.currency,
    country: ctx.tenant.country,
    orgTimezone: ctx.tenant.timezone,
    locations: locations
      .filter((l) => l.isActive || l.id === order?.locationId)
      .map((l) => ({
        id: l.id, name: l.name, code: l.code, timezone: l.timezone || ctx.tenant.timezone, lat: l.lat, lng: l.lng, isPrimary: l.isPrimary,
        taxPercent: l.taxRate ? Number(l.taxRate.rate) : prefs.booking.defaultTaxPercent,
        rules: travelRules(prefs, l.settings),
        paused: parseLocationSettings(l.settings).paused,
        servedZips: parseLocationSettings(l.settings).servedZips ?? [],
      })),
    defaultLocationId: (opts.locationId && locations.some((l) => l.id === opts.locationId) ? opts.locationId : null)
      ?? locations.find((l) => l.isPrimary)?.id ?? locations[0]?.id ?? null,
    defaultDate: opts.date && /^\d{4}-\d{2}-\d{2}$/.test(opts.date) ? opts.date : null,
    booking: {
      surfaces: prefs.booking.setupSurfaces.map((s) => ({ code: s.code, label: s.label, feeCents: s.feeCents })),
      waiverPercent: prefs.booking.damageWaiverPercent,
      waiverDefaultOn: prefs.booking.damageWaiverDefaultOn,
      depositPercent: prefs.booking.depositPercent,
      cleanupMinutes: prefs.booking.cleanupBufferMinutes,
      locationFeeCents: prefs.booking.eventLocationFeeCents,
      minimumBookingCents: prefs.booking.minimumBookingCents,
      formula: prefs.booking.pricingFormula,
    },
    products: products
      .filter((p) => p.status === 'active' || usedIds.has(p.id))
      .map((p) => ({
        id: p.id, name: p.name, kind: p.kind, categoryId: p.categoryId, icon: p.icon, tint: p.tint, imageUrl: fileUrl(ctx.tenant.id, p.imageFileId),
        pricing: pricingOf(p), branchPrices: p.locationPrices, minHours: p.minHours, taxable: p.taxable, turnaroundMinutes: p.turnaroundMinutes,
        suggestedAddonIds: p.suggestedAddonIds, tracking: p.tracking, fromCents: p.fromCents, active: p.status === 'active',
      })),
    categories: categories.map((c) => ({ id: c.id, name: c.name })),
    salespeople: salespeople.map((s) => ({ userId: s.userId, name: s.name })),
    me: { userId: ctx.user.id, role: ctx.role },
    perms: {
      create: ctx.can('orders.create'),
      overridePrice: ctx.can('orders.override_price'),
      overrideTax: ctx.can('orders.override_tax'),
      recordPayment: ctx.can('payments.record'),
      refund: ctx.can('payments.refund'),
      editCustomers: ctx.can('customers.manage'),
    },
    readOnly: ctx.readOnly,
    policies: agreement.policies.filter((p) => p.key !== 'waiver').map((p) => ({ key: p.key, title: p.title, text: policyText(p, agreement) })),
    signedOnline: !!signature,
    cards: {
      locations: Object.fromEntries(gateways.filter(([, c]) => c?.provider === 'stripe' && c.secret && c.publishableKey).map(([id, c]) => [id, { testMode: c!.keyMode === 'test', publishableKey: c!.publishableKey! }])),
      saved: card && card.gatewayCustomerId ? { customerId: card.customerId, brand: card.brand, last4: card.last4, expMonth: card.expMonth, expYear: card.expYear } : null,
    },
    rainCheckMonths: agreement.rainCheckMonths,
    customer,
    credits: credits.map((c) => ({ id: c.id, code: c.code, kind: c.kind, label: c.label, balanceCents: c.balanceCents, validUntil: c.validUntil, reason: c.reason })),
    order: order
      ? {
          id: order.id, number: order.number, status: order.status, version: order.version, locationId: order.locationId, customerId: order.customerId,
          eventType: order.eventType, startsAt: order.eventStartsAt.toISOString(), endsAt: order.eventEndsAt.toISOString(),
          multiDay: order.multiDay, discountNote: order.discountNote, cancelOutcome: order.cancelOutcome,
          cardPaidCents: refundable.filter((p) => p.gateway !== 'manual' && p.gatewayRef).reduce((s, p) => s + p.refundableCents, 0),
          giftCardPaidCents: refundable.filter((p) => p.method === 'gift_card').reduce((s, p) => s + p.refundableCents, 0),
          cardFeeCents: refundable.filter((p) => p.gateway !== 'manual' && p.gatewayRef).reduce((s, p) => s + (p.feeCents ?? 0), 0),
          refundCardFeeDefault: prefs.payments.refundCardFee,
          setupMap: map ? { id: map.id, name: map.filename, url: `/api/files/${ctx.tenant.id}/${map.id}` } : null,
          policyAcks: (order.policyAcks ?? {}) as Record<string, { at: string; by: string | null }>,
          eventLocationName: order.eventLocationName,
          eventAddress: {
            line1: order.eventLine1 ?? '', line2: order.eventLine2 ?? '', city: order.eventCity ?? '', region: order.eventRegion ?? '', postalCode: order.eventPostalCode ?? '',
            country: order.eventCountry, lat: order.eventLat ?? undefined, lng: order.eventLng ?? undefined,
          },
          customerAddressId: order.customerAddressId,
          contact: { name: order.eventContactName ?? '', mobile: order.eventContactMobile ?? '', email: order.eventContactEmail ?? '', confirmed: order.contactConfirmed },
          eventMiles: order.eventMiles, milesOverridden: order.milesOverridden, travelInfo: (order.travelInfo ?? null) as Record<string, unknown> | null,
          setupSurface: order.setupSurface, eventLocationFee: order.eventLocationFee, eventLocationFeeCents: order.eventLocationFeeCents,
          billing: (order.billing ?? {}) as Billing,
          salespersonUserId: order.salespersonUserId, referredByCustomerId: order.referredByCustomerId, source: order.source,
          damageWaiver: order.damageWaiver, damageWaiverPercent: Number(order.damageWaiverPercent),
          travelFeeCents: order.travelFeeCents, travelFeeOverridden: order.travelFeeOverridden,
          discountKind: order.discountKind as 'percent' | 'amount' | null, discountValue: order.discountValue == null ? null : Number(order.discountValue),
          couponCode: order.couponCode, couponCents: order.couponCents,
          taxPercent: Number(order.taxPercent), taxOverridden: order.taxOverridden,
          depositKind: order.depositKind as 'percent' | 'amount' | 'none', depositValue: Number(order.depositValue),
          internalNotes: order.internalNotes ?? '', customerNotes: order.customerNotes ?? '',
          totalCents: order.totalCents, depositDueCents: order.depositDueCents, paidCents: order.paidCents, creditCents: order.creditCents,
          unpaidReason: order.unpaidReason, expectedPaymentOn: order.expectedPaymentOn, followUpNotes: order.followUpNotes,
          cancelReason: order.cancelReason, bookedAt: order.bookedAt?.toISOString() ?? null,
          copiedFrom: created
            ? { number: /Copied from (\S+)/.exec(created.reason ?? '')?.[1] ?? null, startsAt: createdAs.Starts ?? null, endsAt: createdAs.Ends ?? null }
            : null,
          locks: pricingLocksOf(order, order.lines, prefs),
          lines: order.lines.map((l) => ({
            id: l.id, productId: l.productId, name: l.name, serviceMode: l.serviceMode as ServiceMode, quantity: l.quantity, taxable: l.taxable, flatRate: l.flatRate,
            unitCents: l.unitCents, priceOverridden: l.priceOverridden, setupSurface: l.setupSurface, baseCents: l.baseCents, extraRateCents: l.extraRateCents,
          })),
          credits: order.creditApplications.map((a) => ({ creditId: a.creditId, amountCents: a.amountCents })),
          payments: order.payments.map((p) => ({ id: p.id, number: p.number, method: p.method, amountCents: p.amountCents, tipCents: p.tipCents, reference: p.reference, receivedAt: p.receivedAt.toISOString(), status: p.status, cardLast4: p.cardLast4 })),
          invoices: invoices.map((i) => ({ id: i.id, number: i.number, kind: i.kind, amountCents: i.amountCents, paidCents: i.paidCents, status: i.status, dueOn: i.dueOn, autoCharge: i.autoCharge })),
          versions: order.versions.map((v) => ({
            version: v.version, action: v.action, diff: v.diff as Record<string, { from: string; to: string }>, totals: v.totals as { totalCents?: number },
            actorName: v.actorName, reason: v.reason, at: v.createdAt.toISOString(),
          })),
        }
      : null,
  };
}

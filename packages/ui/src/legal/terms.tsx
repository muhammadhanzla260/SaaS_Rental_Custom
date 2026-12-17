import type { ReactNode } from 'react';
import Link from 'next/link';
import { LegalDocument, type LegalSection } from './page';
import { LEGAL, type LegalProduct } from './facts';

const law = LEGAL.governingState ? `the laws of the State of ${LEGAL.governingState}` : 'the laws of the United States state in which Rent Hatch is established';

const sectionsFor = (product: LegalProduct): LegalSection[] => {
  const property = product === 'property';
  return [

  { id: 'agreement', title: 'The agreement', body: <>
    <p>These Terms of Service and End-User License Agreement (the “Agreement”) are between {LEGAL.legalName || 'the operator of Rent Hatch'} (“Rent Hatch”, “we”, “us”) and the business that uses the Rent Hatch software (“you”, “Customer”). By creating an account, accepting an invitation or using the service, you agree to this Agreement and confirm that you may bind the business you act for. If you do not agree, do not use the service.</p>
    <p>The service is for business use. You must be at least 18 years old to hold an account.</p>
  </> },
  { id: 'service', title: 'The service and your license', body: <>
    <p>{property
      ? 'Rent Hatch Property is hosted software for property managers: listings and applications, leases and signatures, rent and deposits, trust account records, owner statements and payouts, maintenance, notices, reports and optional connections to other services.'
      : 'Rent Hatch is hosted software for rental businesses: quotes and bookings, availability, agreements and signatures, payments, customer messaging, crew and delivery operations, reports and optional connections to other services.'} Features differ by plan and may change.</p>
    <p>While this Agreement is in force, we grant you a limited, non-exclusive, non-transferable, non-sublicensable right to use the service for your own business. Rent Hatch and its licensors keep all rights in the software, design and brand.</p>
  </> },
  { id: 'accounts', title: 'Accounts and your team', body: <>
    <p>Give accurate information and keep passwords and codes confidential. You decide who in your business gets access and what role they have, and you are responsible for what they do. Remove access promptly when someone leaves, and tell us at once if you suspect unauthorized use.</p>
  </> },
  { id: 'fees', title: 'Trials, plans and fees', body: <>
    <p>We may offer a free trial. Paid plan prices, billing period and renewal terms are those shown to you or agreed with you in writing before you are charged. We will not charge you for a plan you have not agreed to. Fees charged by third parties, such as card processing, text messaging or accounting subscriptions, are billed by them and are your responsibility.</p>
  </> },
  { id: 'your-data', title: 'Your data', body: <>
    <p>You own the business and customer information you and your customers put into the service (“Customer Data”). You give us permission to host, copy, transmit and process it only to provide, secure and support the service, to follow your instructions and to comply with law.</p>
    <p>You are responsible for having the notices, consents and legal basis needed to collect it, including identity documents, signatures, location data and marketing messages. Our <Link href="/privacy">Privacy Policy</Link> explains how information is handled.</p>
    <p>Do not put full payment card numbers, protected health information or other data the service was not designed for into notes, files or messages.</p>
  </> },
  ...(property ? [] : [{ id: 'quickbooks', title: 'QuickBooks Online connection', body: <>
    <p>Where the feature is available to you, you may connect one QuickBooks Online company to your Rent Hatch workspace.</p>
    <ul>
      <li><strong>Authorization.</strong> You connect on Intuit’s own sign-in page. Rent Hatch does not receive your Intuit password. By connecting, you confirm you are allowed to authorize access to that company, and you consent to the access and transfers described here and in the Privacy Policy.</li>
      <li><strong>What it does.</strong> Rent Hatch requests Intuit’s accounting permission. It reads company and account information and looks up matching records, and it creates or updates customers, items, payment methods, invoices, payments and refund records, and voids invoices, to reflect activity in Rent Hatch.</li>
      <li><strong>Automatic sending.</strong> While sending is switched on, records are sent periodically without further confirmation. You choose the accounts used and can switch sending off.</li>
      <li><strong>Your review.</strong> You remain responsible for your books, tax treatment and filings. Check synced records. Rent Hatch is not an accountant or tax advisor, and a sync can be delayed or fail.</li>
      <li><strong>Disconnecting.</strong> You can disconnect in Settings › Accounting, or from your Intuit account. Disconnecting stops further transfers. It does not delete records already in QuickBooks.</li>
    </ul>
    <p>QuickBooks is a service of Intuit Inc., governed by your agreement with Intuit. Intuit does not provide, endorse or support Rent Hatch.</p>
  </> }]),
  { id: 'third-parties', title: 'Other third-party services', body: <>
    {property ? <>
      <p>You may connect your own payment processor, bank feed, tenant screening company, email server or text-messaging provider. Their terms apply to your use of them. You are the property manager: you are responsible for your licenses, your trust account, your leases and notices, fair housing and screening decisions, and the money you hold for owners and tenants. We are not a bank, escrow agent, payment processor, broker, screening company, insurer or party to your leases or management agreements.</p>
      <p>Disclosures, notices, lease wording, deadlines and other default settings are starting points, not legal advice. Have them reviewed by an attorney for the places you operate.</p>
    </> : <>
      <p>You may connect your own payment processor (such as Stripe), email server or text-messaging provider. Their terms apply to your use of them. You are the merchant for your rentals: you are responsible for your prices, taxes, refunds, deposits, card disputes and the rental contracts with your customers. We are not a bank, payment processor, insurer or party to your rentals.</p>
      <p>Agreement templates and default settings are starting points, not legal advice. Have your rental agreement, waivers and policies reviewed for the places you operate.</p>
    </>}
  </> },
  { id: 'acceptable-use', title: 'Acceptable use', body: <>
    <p>You may not:</p>
    <ul>
      <li>break the law or another person’s rights, or send unlawful or unsolicited messages;</li>
      <li>access another business’s workspace or data, probe or bypass security or limits, or introduce harmful code;</li>
      <li>copy, resell, rent or reverse engineer the service, except where law does not allow that restriction;</li>
      <li>use the service to build a competing product, or load it with automated traffic that disrupts it.</li>
    </ul>
  </> },
  { id: 'support', title: 'Availability, support and changes', body: <>
    <p>We work to keep the service available but do not promise it will be uninterrupted or error free. Keep your own copies of records you cannot afford to lose; report exports are available in the service. When you ask for help, or where needed to protect the service, authorized Rent Hatch staff may view your workspace.</p>
  </> },
  { id: 'termination', title: 'Suspension, cancellation and deletion', body: <>
    <p>You may stop using the service and ask us to close your workspace by emailing <a href={`mailto:${LEGAL.emails.support}`}>{LEGAL.emails.support}</a> from an owner’s address. We may suspend or close access for material breach, non-payment, legal requirement or a security risk, with notice where practical.</p>
    <p>Export what you need before closing. A closed workspace is scheduled for deletion after a 30-day grace period. Copies in backups and certain security records can remain longer, as described in the <Link href="/privacy">Privacy Policy</Link>. Terms that by their nature should continue, including ownership, disclaimers, liability and indemnity, survive.</p>
  </> },
  { id: 'warranty', title: 'Disclaimer of warranties', body: <>
    <p className="uppercase">To the fullest extent permitted by law, the service is provided “as is” and “as available”. We disclaim all implied warranties, including merchantability, fitness for a particular purpose, title and non-infringement.</p>
  </> },
  { id: 'liability', title: 'Limitation of liability', body: <>
    <p className="uppercase">To the fullest extent permitted by law, neither party is liable for indirect, incidental, special, consequential or punitive damages, or for lost profits, revenue, goodwill or data. Our total liability arising from the service or this Agreement is limited to the greater of the fees you paid us in the 12 months before the event giving rise to the claim, or US $100.</p>
    <p>These limits do not apply where the law does not allow them.</p>
  </> },
  { id: 'indemnity', title: 'Indemnity', body: <>
    <p>You will defend and indemnify us against third-party claims, losses and reasonable costs arising from {property ? 'the properties you manage, your leases and management agreements' : 'your rentals and rental items'}, your Customer Data, your messages, or your breach of this Agreement or of law.</p>
  </> },
  { id: 'general', title: 'Law, disputes and general terms', body: <>
    <p>This Agreement is governed by {law}, without regard to conflict-of-law rules. Before starting a formal claim, each party will give written notice and try in good faith for 30 days to resolve it.</p>
    <p>You may not assign this Agreement without our consent; we may assign it with a merger or sale of the business. Neither party is liable for delay caused by events beyond reasonable control. If a provision is unenforceable, the rest remains. This Agreement, the Privacy Policy and any written order are the entire agreement about the service.</p>
    <p>We may update this Agreement. The effective date above will change, and we will give reasonable notice of material changes. Continued use after they take effect means you accept them.</p>
  </> },
  ];
};

/** The Rent Hatch Terms of Service and End-User License Agreement: one agreement, describing the product it is shown in. */
export const TERMS_TITLE = "Terms of Service and End-User License Agreement";

export function TermsDocument({ intro, product }: { intro: ReactNode; product: LegalProduct }) {
  return <LegalDocument title={TERMS_TITLE} intro={intro} sections={sectionsFor(product)} />;
}

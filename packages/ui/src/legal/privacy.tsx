import type { ReactNode } from 'react';
import { LegalDocument, type LegalSection } from './page';
import { LEGAL, type LegalProduct } from './facts';

const sectionsFor = (product: LegalProduct): LegalSection[] => {
  const property = product === 'property';
  return [

  { id: 'roles', title: 'Who this covers', body: <>
    <p>This policy covers the {property ? 'Rent Hatch Property' : 'Rent Hatch'} application. {property ? 'Property managers' : 'Rental businesses'} use it to run their operations (“Businesses”). For information about a Business’s own {property ? 'owners, tenants, applicants, vendors' : 'customers'} and staff, the Business decides what is collected and why, and we process it on the Business’s behalf. If you {property ? 'rent a home from, applied to or work with' : 'rented from'} a Business, contact that Business first. For account, security and website-contact information, we decide how it is used.</p>
  </> },
  { id: 'collect', title: 'Information handled', body: <>
    <ul>
      <li><strong>Accounts:</strong> name, email, password (stored hashed), role, two-step verification settings.</li>
      <li><strong>Business records:</strong> company profile, {property ? 'properties and units, leases, rent, charges, trust account and owner records, work orders, vendor bills, messages and files' : 'products, prices, bookings, invoices, payments, refunds, messages and files'}.</li>
      {property ? <>
        <li><strong>Tenants and applicants:</strong> contact details, home address, employer and income where given, household and lease details, rent history, repair requests and photos, agreements and signatures, including typed name, time, IP address and browser details.</li>
        <li><strong>Screening:</strong> an applicant’s consent, and the result or report from the screening company the Business uses.</li>
        <li><strong>Owners and vendors:</strong> contact details, ownership and management terms, taxpayer identification numbers and bank account details used for payouts and tax forms. Tax and account numbers are encrypted.</li>
      </> : <>
        <li><strong>Renter information:</strong> contact details, billing and delivery or event addresses, booking history, agreements and signatures, including typed name, time, IP address and browser details.</li>
        <li><strong>Identity documents:</strong> only where a Business asks for them, images and details of a driver license, passport or other ID, including document number and date of birth.</li>
        <li><strong>Location:</strong> address coordinates, and crew location while travelling to an assigned job. Crew location points are deleted after 90 days.</li>
      </>}
      <li><strong>Payments:</strong> card details are entered with the payment processor. Rent Hatch does not store full card numbers; it keeps references such as card brand, last four digits, expiry and transaction identifiers.</li>
      <li><strong>Technical and security records:</strong> sign-in sessions, IP address, browser details, and logs of sign-ins and changes.</li>
    </ul>
    <p>Information comes from you, from Businesses and their staff, from people using a Business’s {property ? 'listing, application, signing or portal' : 'quote or booking'} links, and from services a Business connects.</p>
  </> },
  { id: 'use', title: 'How information is used', body: <>
    <p>To provide the service the Business asked for; create and secure accounts; send verification codes, sign-in links and the Business’s customer messages; process payments; provide support; find and fix faults; prevent abuse; and meet legal obligations.</p>
    <p>We do not sell personal information, and we do not share it for cross-context behavioral advertising from within the application.</p>
  </> },
  ...(property ? [] : [{ id: 'quickbooks', title: 'QuickBooks Online data', body: <>
    <p>This applies when a Business chooses to connect QuickBooks Online, where the feature is available.</p>
    <h3>Authorization and consent</h3>
    <p>A user with permission to manage the Business’s settings starts the connection and approves it on Intuit’s sign-in page (OAuth 2.0). We never receive the Intuit password. The permission requested is Intuit’s accounting scope.</p>
    <h3>What we access, store and send</h3>
    <ul>
      <li><strong>We read:</strong> the company name, the list of active accounts, and customers, items and payment methods needed to avoid duplicates; and invoices being updated.</li>
      <li><strong>We send:</strong> customer names and contact details, invoice lines and totals, tax and fee amounts, payments, refunds, reference numbers and related notes (which can include the last four card digits).</li>
      <li><strong>We store:</strong> the company identifier and name, access and refresh tokens, your sync settings, links between Rent Hatch and QuickBooks record IDs, and a log of sync results.</li>
    </ul>
    <h3>Use</h3>
    <p>QuickBooks data is used only to provide and support the accounting connection for the Business that authorized it. We do not sell it, use it for advertising, or give it to other Businesses.</p>
    <h3>Disconnecting and deletion</h3>
    <p>Disconnect in Settings › Accounting. We ask Intuit to revoke the token and overwrite the stored tokens. You can also remove access from your Intuit account, which stops the connection from working. The company identifier and name, settings, record links and sync log are kept so that a reconnection does not create duplicates, until the workspace is deleted or you ask us to delete them at <a href={`mailto:${LEGAL.emails.privacy}`}>{LEGAL.emails.privacy}</a>. Records already created in QuickBooks stay there; manage them in QuickBooks.</p>
  </> }]),
  { id: 'sharing', title: 'Who receives information', body: <>
    <p>Service providers that process information for us:</p>
    <ul>
      <li>Vercel (application hosting)</li>
      <li>Supabase (database)</li>
      <li>Railway (background jobs)</li>
      <li>Cloudflare (database backups and file storage)</li>
      {!property && <li>Mapbox (address search, maps and distances)</li>}
      <li>An email delivery provider (account emails)</li>
    </ul>
    <p>Services a Business chooses to connect, which receive information under that Business’s direction: {property ? 'its payment processor, Plaid (bank feeds), its tenant screening company' : 'Intuit (QuickBooks), Stripe or another payment processor'}, the Business’s email server, and its text-messaging provider.</p>
    <p>We may also disclose information to comply with law or valid legal process, to protect people’s rights and safety, or as part of a merger or sale of the business.</p>
  </> },
  { id: 'security', title: 'Security and separation between businesses', body: <>
    <ul>
      <li>Each Business has its own workspace. The application checks permissions, and database row-level security rules limit access to records of the workspace being served.</li>
      <li>{property ? 'Bank-feed, payment, email and text-messaging secrets, bank account numbers and taxpayer identification numbers' : 'QuickBooks tokens and saved payment, email and text-messaging secrets, and identity document numbers'} are encrypted by the application before they are stored (AES-256-GCM).</li>
      <li>Passwords are stored as hashes. Connections to the application use HTTPS. Two-step verification is available, and sign-in attempts are rate limited.</li>
      <li>Authorized Rent Hatch staff can access a workspace for support, operation and security.</li>
    </ul>
    <p>No system is completely secure, and we cannot guarantee security. Report a concern to <a href={`mailto:${LEGAL.emails.security}`}>{LEGAL.emails.security}</a>. If a security incident affects your information, we will notify as applicable law requires.</p>
  </> },
  { id: 'retention', title: 'Retention and deletion', body: <>
    <ul>
      <li>Workspace records are kept while the workspace is open, unless deleted earlier in the service.</li>
      <li>When a workspace is closed at an owner’s request or by us, it is scheduled for deletion after a 30-day grace period, then removed from the live database.</li>
      <li>Nightly database backups are kept for about 30 days, so deleted data can remain in them until they expire.</li>
      {!property && <li>Crew location points are deleted after 90 days.</li>}
      <li>Security and activity records, and information we must keep by law, may be kept longer.</li>
    </ul>
    <p>To close a workspace or delete data, email <a href={`mailto:${LEGAL.emails.privacy}`}>{LEGAL.emails.privacy}</a>. We will verify the request first.</p>
  </> },
  { id: 'choices', title: 'Your choices and rights', body: <>
    <p>Depending on where you live, you may have the right to ask to know, access, correct, delete or receive a copy of personal information, and not to be discriminated against for asking. Email <a href={`mailto:${LEGAL.emails.privacy}`}>{LEGAL.emails.privacy}</a>. We verify requests, and you may use an authorized agent where the law allows. Requests about a Business’s records are passed to or handled with that Business.</p>
    <p>You can stop a Business’s marketing messages using the instructions in them or by contacting the Business.</p>
  </> },
  { id: 'cookies', title: 'Cookies and browser storage', body: <>
    <p>The application uses cookies needed to sign you in and keep it secure, and preference cookies or browser storage for things such as language, theme, layout and your last sign-in email. The public website at renthatch.org has its own cookie notice.</p>
  </> },
  { id: 'other', title: 'Location of data, children and changes', body: <>
    <p>The service is operated for businesses in the United States and information is processed there; providers may process some information elsewhere. The service is not directed to children under 13, and accounts are for adults.</p>
    <p>We may update this policy. The effective date will change, and we will give reasonable notice of material changes.</p>
  </> },
  ];
};

/** The Rent Hatch Privacy Policy: one policy, listing what the product it is shown in handles. */
export const PRIVACY_TITLE = "Privacy Policy";

export function PrivacyDocument({ intro, product }: { intro: ReactNode; product: LegalProduct }) {
  return <LegalDocument title={PRIVACY_TITLE} intro={intro} sections={sectionsFor(product)} />;
}

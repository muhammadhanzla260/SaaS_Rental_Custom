/**
 * Outside services a business may connect. Each kind has a do-it-yourself way that always works, so a
 * business can run without connecting anything:
 *   payments   — record payments by hand (check, money order, bank transfer, Zelle into trust)
 *   screening  — order the report on the provider's site and enter the result
 *   tax_filing — download the 1099 file and upload it to the filing service
 *
 * `live: false` means Rent Hatch does not call that provider yet: the business can save its keys (sealed)
 * so the connection works the day the connector is switched on, and the page says so plainly.
 */
export const CONNECTION_KINDS = ['payments', 'screening', 'tax_filing'] as const;
export type ConnectionKind = (typeof CONNECTION_KINDS)[number];

export type ConnectionField = { key: string; label: string; secret: boolean; hint?: string };
export type ConnectionProvider = {
  id: string;
  kind: ConnectionKind;
  name: string;
  summary: string;
  signUpUrl: string;
  /** Plain steps to get the keys, shown next to the form. */
  steps: string[];
  fields: ConnectionField[];
  live: boolean;
  /** Who pays: shown so the business knows the cost model before signing up. */
  cost: string;
};

export const CONNECTION_PROVIDERS: readonly ConnectionProvider[] = [
  {
    id: 'stripe', kind: 'payments', name: 'Stripe (bank transfer)', live: true,
    summary: 'Tenants pay rent from their portal by bank transfer (ACH). Payments are recorded and cleared by themselves.',
    signUpUrl: 'https://dashboard.stripe.com/register',
    steps: [
      'Create a Stripe account in the business name and finish its identity check.',
      'Set the payout bank account to your TRUST account, not operating.',
      'In Developers → API keys, copy the publishable key and the secret key (they start with pk_test_ and sk_test_ while testing).',
      'Paste both here and save. Rent Hatch sets up the connection to Stripe for you: there is nothing else to copy.',
    ],
    fields: [
      { key: 'publishableKey', label: 'Publishable key', secret: false, hint: 'pk_test_... or pk_live_...' },
      { key: 'secretKey', label: 'Secret key', secret: true, hint: 'sk_test_... or sk_live_...' },
    ],
    cost: 'About 0.8% per bank payment (capped at $5). You choose in Settings whether you or the tenant pays it.',
  },
  {
    id: 'transunion', kind: 'screening', name: 'TransUnion ShareAble for Rentals', live: false,
    summary: 'The applicant pays and verifies their identity with TransUnion; the credit, eviction and criminal report comes back into the application.',
    signUpUrl: 'https://www.transunion.com/product/shareable-for-rentals',
    steps: [
      'Contact TransUnion rental screening and ask for ShareAble API access for your property management company.',
      'Complete their business check (license number, company details). This can take a few weeks.',
      'They send a client ID and secret for testing, then live ones.',
    ],
    fields: [
      { key: 'clientId', label: 'Client ID', secret: false },
      { key: 'clientSecret', label: 'Client secret', secret: true },
    ],
    cost: 'The applicant pays TransUnion directly (typically $25 to $45, set by TransUnion). Nothing to you.',
  },
  {
    id: 'rentprep', kind: 'screening', name: 'RentPrep', live: false,
    summary: 'Screening backed by TransUnion through RentPrep, with full reports shown inside the application.',
    signUpUrl: 'https://rentprep.com/',
    steps: [
      'Open a RentPrep landlord or property manager account.',
      'Ask RentPrep support for API access for your software (Rent Hatch).',
      'Copy the API key they give you.',
    ],
    fields: [{ key: 'apiKey', label: 'API key', secret: true }],
    cost: 'Per report; the applicant can be asked to pay through the application fee.',
  },
  {
    id: 'myrental', kind: 'screening', name: 'MyRental (CoreLogic)', live: false,
    summary: 'Credit, eviction and criminal checks with a recommendation.',
    signUpUrl: 'https://www.myrental.com/',
    steps: [
      'Open a MyRental account and complete the business check.',
      'Ask for API (integration partner) access.',
      'Copy the account ID and API key.',
    ],
    fields: [
      { key: 'accountId', label: 'Account ID', secret: false },
      { key: 'apiKey', label: 'API key', secret: true },
    ],
    cost: 'Per report; the applicant usually pays.',
  },
  {
    id: 'avalara', kind: 'tax_filing', name: 'Avalara 1099 & W-9 (formerly Track1099)', live: false,
    summary: 'Rent Hatch sends each 1099 to Avalara, which files with the IRS and states and mails or emails the recipient copies.',
    signUpUrl: 'https://www.track1099.com/',
    steps: [
      'Sign up in the business name (payer name, EIN and address as on your IRS records).',
      'Turn on two-step sign-in in your account (Avalara requires it for API tokens).',
      'In Account → API, create a token and copy it at once (it is shown for 10 minutes).',
      'Copy the Team API ID shown under the tokens.',
    ],
    fields: [
      { key: 'apiToken', label: 'API token', secret: true },
      { key: 'teamId', label: 'Team API ID', secret: false },
    ],
    cost: 'Per form filed (a few dollars each, less in volume). Billed by Avalara.',
  },
  {
    id: 'tax1099', kind: 'tax_filing', name: 'Tax1099 (Zenwork)', live: false,
    summary: 'Rent Hatch sends each 1099 to Tax1099, which files federal and state copies and delivers recipient copies.',
    signUpUrl: 'https://www.tax1099.com/',
    steps: [
      'Sign up in the business name.',
      'Ask Tax1099 to turn on API access for your account.',
      'In Settings → API, copy the app key. Use a separate Tax1099 login made just for Rent Hatch.',
    ],
    fields: [
      { key: 'appKey', label: 'App key', secret: true },
      { key: 'login', label: 'API login (email)', secret: false },
      { key: 'password', label: 'API login password', secret: true },
    ],
    cost: 'Per form filed. Billed by Tax1099.',
  },
] as const;

export const DO_IT_YOURSELF: Record<ConnectionKind, { title: string; text: string }> = {
  payments: { title: 'Record payments yourself', text: 'Tenants pay by check, money order, bank transfer or Zelle into your trust account; you record each one under Rent. Nothing to set up.' },
  screening: { title: 'Enter screening results yourself', text: 'Order the report on the screening company\'s own site, then enter the result and upload the report on the application. The decline notice still goes out by itself.' },
  tax_filing: { title: 'Upload the 1099 file yourself', text: 'Download the 1099 file under Reports → 1099s and upload it to your filing service or IRS IRIS.' },
};

export const providersFor = (kind: ConnectionKind) => CONNECTION_PROVIDERS.filter((p) => p.kind === kind);
export const providerById = (id: string) => CONNECTION_PROVIDERS.find((p) => p.id === id) ?? null;

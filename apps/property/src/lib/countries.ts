/** Country decides the currency and number formats; it is asked, never guessed. */
export const COUNTRIES = [
  { code: 'US', name: 'United States', currency: 'USD', locale: 'en-US' },
  { code: 'CA', name: 'Canada', currency: 'CAD', locale: 'en-CA' },
  { code: 'GB', name: 'United Kingdom', currency: 'GBP', locale: 'en-GB' },
  { code: 'AE', name: 'United Arab Emirates', currency: 'AED', locale: 'en-AE' },
  { code: 'AU', name: 'Australia', currency: 'AUD', locale: 'en-AU' },
  { code: 'PK', name: 'Pakistan', currency: 'PKR', locale: 'en-PK' },
] as const;

/**
 * Where a new workspace can be opened. The trust-account rules, notices and disclosures are written for the US,
 * so nobody else is offered a product that does not fit (QA QM-LIVE-04). Workspaces made earlier keep their country.
 */
export const SIGNUP_COUNTRIES = COUNTRIES.filter((c) => c.code === 'US');

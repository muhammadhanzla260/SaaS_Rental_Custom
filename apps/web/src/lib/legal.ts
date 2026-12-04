/**
 * Facts used by /terms and /privacy. Empty values are left off the pages: fill them only with details the
 * business owner has confirmed. Change EFFECTIVE_DATE whenever the wording changes.
 */
export const LEGAL = {
  effectiveDate: 'December 4, 2026',
  brand: 'Rent Hatch',
  legalName: '', // registered company name
  address: '', // registered mailing address
  governingState: '', // e.g. 'Texas'
  website: 'https://renthatch.org',
  emails: { support: 'support@renthatch.org', privacy: 'privacy@renthatch.org', security: 'security@renthatch.org' },
};

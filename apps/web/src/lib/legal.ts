/**
 * Facts used by /terms and /privacy. Empty values are left off the pages: fill them only with details the
 * business owner has confirmed. Change EFFECTIVE_DATE whenever the wording changes.
 */
export const LEGAL = {
  effectiveDate: 'December 4, 2026',
  brand: 'Rent Hatch',
  legalName: 'Rent Hatch', // add the entity suffix (LLC, Inc.) if registered with one
  address: '30 N Gould St # 43826, Sheridan, WY 82801, United States',
  phone: '+1 (386) 205-7927',
  governingState: '', // e.g. 'Texas'
  website: 'https://renthatch.org',
  emails: { support: 'support@renthatch.org', privacy: 'privacy@renthatch.org', security: 'security@renthatch.org' },
};

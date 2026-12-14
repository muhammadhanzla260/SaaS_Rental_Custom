/** Property management is the third business type at sign-up; it has its own app and sign-up (early access). */
export const PROPERTY_CHOICE = {
  label: 'Property management',
  sub: 'Homes you manage for other owners · early access',
  href: `${(process.env.NEXT_PUBLIC_PROPERTY_APP_URL || 'https://property.renthatch.org').replace(/\/$/, '')}/register`,
};


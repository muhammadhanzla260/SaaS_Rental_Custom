/**
 * Workspace addresses (the slug in /<slug>/...), the same rule in every app: 3-40 lowercase letters,
 * numbers or dashes, and never a word an app uses for its own routes or that invites probing.
 */
export const SLUG_RE = /^[a-z0-9](?:[a-z0-9-]{1,38}[a-z0-9])$/;
export const RESERVED_SLUGS = new Set([
  'api', 'app', 'admin', 'auth', 'invite', 'onboarding', 'sign-in', 'sign-up', 'register', 'settings', 'www',
  'help', 'support', 'status', 'billing', 'static', 'assets', 'files', 'l', 'crew', 'coach', 'public', 'docs',
  'console', 'platform', 'orgs', 'mail', 'blog', 'pricing', 'terms', 'privacy', 'quote', 'pay', 'q', 'print',
  'owner', 'owner-invite', 'tenant', 'tenant-invite', 'job', 'rentals', 'apply', 'sign', 'proposal', 'pay', 'plaid',
  'access', 'account', 'login', 'logout', 'verify-email', 'reset-password', 'book', 'signin', 'signup', 'wp-admin', 'wp-login.php', 'xmlrpc.php', 'phpmyadmin',
]);

import type { Permission, Role } from '@rental/core';

/** Icon paths from the design's Sidebar.dc.html (24×24, stroke 1.8). */
export const ICONS = {
  home: 'M3 10.5 12 3l9 7.5V20a1 1 0 0 1-1 1h-5v-6H9v6H4a1 1 0 0 1-1-1z',
  ops: 'M12 3 2 20h20zM12 10v4M12 17v.01',
  calendar: 'M4 5h16v16H4zM4 10h16M8 3v4M16 3v4',
  orders: 'M6 3h12v18l-3-2-3 2-3-2-3 2zM9 8h6M9 12h6',
  pos: 'M3 5h18v10H3zM7 19h10M12 15v4',
  customers: 'M16 19v-1a4 4 0 0 0-4-4H7a4 4 0 0 0-4 4v1M9.5 10a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7M21 19v-1a4 4 0 0 0-3-3.9M15 3.1a3.5 3.5 0 0 1 0 6.8',
  products: 'M21 8 12 3 3 8v8l9 5 9-5zM3 8l9 5 9-5M12 13v8',
  inventory: 'M3 7h18v4H3zM5 11v9h14v-9M10 15h4',
  invoices: 'M14 3H6v18h12V7zM14 3v4h4M9 13h6M9 17h6',
  reports: 'M4 20V10M10 20V4M16 20v-7M22 20H2',
  leads: 'M3 4h18l-7 8v6l-4 2v-8z',
  crew: 'M12 21s-7-6.2-7-11a7 7 0 0 1 14 0c0 4.8-7 11-7 11zM12 12.5a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5',
  locations: 'M4 21V5l8-3 8 3v16M9 21v-5h6v5M8 9h1M15 9h1M8 13h1M15 13h1',
  team: 'M12 3 4 6v6c0 5 3.5 8 8 9 4.5-1 8-4 8-9V6zM9 12l2 2 4-4',
  messaging: 'M4 5h16v12H8l-4 4z',
  payments: 'M3 6h18v12H3zM3 10h18M7 15h3',
  gift: 'M3 8h18v4H3zM5 12v9h14v-9M12 8v13M12 8S10 3 7.5 4.5 9 8 12 8zM12 8s2-5 4.5-3.5S15 8 12 8z',
  workspace: 'M12 3a9 9 0 1 0 0 18c1 0 1.5-.7 1.5-1.5 0-.4-.2-.8-.4-1.1-.3-.3-.4-.6-.4-1 0-.8.7-1.4 1.5-1.4H16a5 5 0 0 0 5-5c0-4.4-4-8-9-8zM7.5 12.5h.01M9.5 8.5h.01M14.5 8.5h.01',
  activity: 'M3 12h4l3-8 4 16 3-8h4',
  overview: 'M4 4h7v9H4zM13 4h7v5h-7zM13 11h7v9h-7zM4 15h7v5H4z',
  orgs: 'M4 21V5l8-3 8 3v16M9 21v-5h6v5M8 9h1M15 9h1M8 13h1M15 13h1',
  audit: 'M14 3H6v18h12V7zM14 3v4h4M9 13h6M9 17h6',
  users: 'M16 19v-1a4 4 0 0 0-4-4H7a4 4 0 0 0-4 4v1M9.5 10a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7',
  approvals: 'M9 11l3 3 8-8M20 12v7a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11',
  car: 'M5 17h14M5 17a2 2 0 1 0 4 0M15 17a2 2 0 1 0 4 0M3 17v-5l2-5h14l2 5v5M3 12h18',
  folder: 'M3 6a1 1 0 0 1 1-1h5l2 2h9a1 1 0 0 1 1 1v10a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1z',
  tools: 'M14.7 6.3a4 4 0 0 0-5.4 5.4L3 18l3 3 6.3-6.3a4 4 0 0 0 5.4-5.4l-2.5 2.5-2.4-.6-.6-2.4z',
  plans: 'M20.6 13.4 13.4 20.6a2 2 0 0 1-2.8 0L3 13V3h10l7.6 7.6a2 2 0 0 1 0 2.8zM7.5 7.5h.01',
} as const;
export type IconKey = keyof typeof ICONS;

export type NavItem = {
  id: string;
  label: string;
  icon: IconKey;
  /** Relative to /<slug>. Omitted = arrives in a later phase (shown with its phase tag, not clickable). */
  href?: string;
  phase?: number;
  /** Shown only to people with this permission. */
  permission?: Permission;
  /** Hidden for these roles. */
  hideFor?: readonly Role[];
  /** Matches these extra path prefixes as active. */
  match?: string[];
  /** Active only on this exact page (not its sub-pages). */
  exact?: boolean;
  /** Shown only in workspaces that run this vertical. */
  vertical?: 'events' | 'cars' | 'property';
};

export type NavGroup = { label: string; items: NavItem[] };

export const ORG_NAV: NavGroup[] = [
  {
    label: 'Workspace',
    items: [
      { id: 'home', label: 'Home', icon: 'home', href: '' },
      { id: 'ops', label: 'Action needed', icon: 'ops', href: '/actions', permission: 'orders.view', vertical: 'events' },
      { id: 'approvals', label: 'Approvals', icon: 'approvals', href: '/approvals', permission: 'approvals.decide' },
      { id: 'calendar', label: 'Calendar', icon: 'calendar', href: '/calendar', permission: 'orders.view', vertical: 'events' },
      { id: 'orders', label: 'Orders', icon: 'orders', href: '/orders', permission: 'orders.view', vertical: 'events' },
      { id: 'pos', label: 'New order', icon: 'pos', href: '/orders/new', permission: 'orders.create', vertical: 'events' },
      { id: 'customers', label: 'Customers', icon: 'customers', href: '/customers', permission: 'orders.view' },
    ],
  },
  {
    label: 'Catalog',
    items: [
      { id: 'products', label: 'Products', icon: 'products', href: '/products', permission: 'orders.view', match: ['/products/'], vertical: 'events' },
      { id: 'inventory', label: 'Inventory', icon: 'inventory', href: '/inventory', permission: 'orders.view', vertical: 'events' },
    ],
  },
  {
    label: 'Money',
    items: [
      { id: 'invoices', label: 'Invoices & payments', icon: 'invoices', href: '/invoices', permission: 'orders.view', vertical: 'events' },
      { id: 'gift-cards', label: 'Gift cards', icon: 'gift', href: '/gift-cards', permission: 'orders.view', vertical: 'events' },
      { id: 'reports', label: 'Reports', icon: 'reports', href: '/reports', permission: 'reports.view', vertical: 'events' },
    ],
  },
  {
    label: 'Car rental',
    items: [
      { id: 'bookings', label: 'Bookings', icon: 'orders', href: '/reservations', permission: 'orders.view', vertical: 'cars', match: ['/reservations/'] },
      { id: 'fleet-calendar', label: 'Fleet calendar', icon: 'calendar', href: '/fleet/calendar', permission: 'orders.view', vertical: 'cars' },
      { id: 'fleet', label: 'Fleet', icon: 'car', href: '/fleet', permission: 'orders.view', vertical: 'cars', match: ['/fleet/vehicles'] },
      { id: 'rates', label: 'Rates & extras', icon: 'plans', href: '/fleet/rates', permission: 'orders.view', vertical: 'cars' },
      { id: 'car-documents', label: 'Invoices & receipts', icon: 'invoices', href: '/documents', permission: 'orders.view', vertical: 'cars' },
    ],
  },
  {
    label: 'Property management',
    items: [
      { id: 'property-overview', label: 'Overview', icon: 'overview', href: '/property', permission: 'property.view', vertical: 'property', exact: true },
      { id: 'properties', label: 'Properties', icon: 'locations', href: '/property/properties', permission: 'property.view', vertical: 'property' },
      { id: 'property-leases', label: 'Leases & renewals', icon: 'calendar', href: '/property/leases', permission: 'property.view', vertical: 'property' },
      { id: 'property-dashboard', label: 'Dashboard', icon: 'reports', href: '/property/dashboard', permission: 'property.view', vertical: 'property' },
      { id: 'property-owner-leads', label: 'Owner leads', icon: 'leads', href: '/property/owner-leads', permission: 'property.view', vertical: 'property', match: ['/property/owner-leads/'] },
      { id: 'property-onboarding', label: 'Onboarding & turnover', icon: 'locations', href: '/property/onboarding', permission: 'property.view', vertical: 'property', match: ['/property/onboarding/'] },
      { id: 'property-inspections', label: 'Inspections', icon: 'folder', href: '/property/inspections', permission: 'property.view', vertical: 'property', match: ['/property/inspections/'] },
      { id: 'property-rent', label: 'Rent', icon: 'payments', href: '/property/rent', permission: 'property.view', vertical: 'property', match: ['/property/rent/'] },
      { id: 'property-payouts', label: 'Owner payouts', icon: 'invoices', href: '/property/payouts', permission: 'property.view', vertical: 'property' },
      { id: 'property-move-out', label: 'Move-out', icon: 'orgs', href: '/property/move-out', permission: 'property.view', vertical: 'property' },
      { id: 'property-month-end', label: 'Month end', icon: 'reports', href: '/property/month-end', permission: 'property.view', vertical: 'property', match: ['/property/month-end/'] },
      { id: 'property-maintenance', label: 'Maintenance', icon: 'tools', href: '/property/maintenance', permission: 'property.view', vertical: 'property', match: ['/property/maintenance/'] },
      { id: 'property-bills', label: 'Bills', icon: 'orders', href: '/property/bills', permission: 'property.view', vertical: 'property' },
      { id: 'property-leasing', label: 'Leasing', icon: 'leads', href: '/property/leasing', permission: 'property.view', vertical: 'property', match: ['/property/leasing/'] },
      { id: 'property-reports', label: 'Reports', icon: 'reports', href: '/property/reports', permission: 'property.view', vertical: 'property', match: ['/property/reports/'] },
      { id: 'property-documents', label: 'Documents', icon: 'folder', href: '/property/documents', permission: 'property.view', vertical: 'property' },
      { id: 'property-vendors', label: 'Vendors', icon: 'crew', href: '/property/vendors', permission: 'property.view', vertical: 'property' },
      { id: 'property-notices', label: 'Notices', icon: 'messaging', href: '/property/notices', permission: 'property.view', vertical: 'property' },
      { id: 'property-records', label: 'Brokerage records', icon: 'folder', href: '/property/records', permission: 'property.view', vertical: 'property' },
      { id: 'property-compliance', label: 'Compliance', icon: 'approvals', href: '/property/compliance', permission: 'property.view', vertical: 'property' },
      { id: 'property-settings', label: 'Property settings', icon: 'plans', href: '/property/settings', permission: 'settings.manage', vertical: 'property' },
      { id: 'property-connections', label: 'Connections', icon: 'plans', href: '/property/connections', permission: 'settings.manage', vertical: 'property' },
    ],
  },
  {
    label: 'Growth',
    items: [
      { id: 'leads', label: 'Leads', icon: 'leads', phase: 4, vertical: 'events' },
      { id: 'crew', label: 'Coaches & crew', icon: 'crew', href: '/crew', permission: 'coach.manage', vertical: 'events' },
    ],
  },
  {
    label: 'Settings',
    items: [
      { id: 'workspace', label: 'Workspace & brand', icon: 'workspace', href: '/settings/workspace', permission: 'settings.manage' },
      { id: 'locations', label: 'Locations', icon: 'locations', href: '/settings/locations', permission: 'settings.manage' },
      { id: 'team', label: 'Team & roles', icon: 'team', href: '/settings/team', permission: 'members.manage' },
      { id: 'payments', label: 'Payments', icon: 'payments', href: '/settings/payments', permission: 'settings.manage' },
      { id: 'accounting', label: 'Accounting', icon: 'reports', href: '/settings/accounting', permission: 'settings.manage', vertical: 'events' },
      { id: 'messaging', label: 'Email & SMS', icon: 'messaging', href: '/settings/messaging', permission: 'settings.manage', match: ['/settings/messaging/'] },
      { id: 'cars-settings', label: 'Car rental', icon: 'car', href: '/settings/cars', permission: 'rules.manage', match: ['/settings/cars/'], vertical: 'cars' },
      { id: 'activity', label: 'Activity log', icon: 'activity', href: '/settings/activity', permission: 'settings.manage' },
    ],
  },
];

export const CONSOLE_NAV: NavGroup[] = [
  {
    label: 'Platform',
    items: [
      { id: 'orgs', label: 'Organizations', icon: 'orgs', href: '' },
      { id: 'activity', label: 'Activity', icon: 'activity', href: '/activity' },
      { id: 'audit', label: 'Audit log', icon: 'audit', href: '/audit' },
      { id: 'plans', label: 'Plans & pricing', icon: 'plans', phase: 6 },
      { id: 'users', label: 'Users', icon: 'users', phase: 6 },
    ],
  },
];

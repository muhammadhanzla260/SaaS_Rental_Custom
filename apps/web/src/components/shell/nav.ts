import type { Permission } from '@rental/core';
import type { Role } from '@rental/kernel';
import type { ShellNavGroup, ShellNavItem } from '@rental/ui/shell';



/** An events nav entry: what the shell draws, plus who sees it (filtered here before the shell gets it). */
export type NavItem = ShellNavItem & {
  /** Shown only to people with this permission. */
  permission?: Permission;
  /** Hidden for these roles. */
  hideFor?: readonly Role[];
  /** Shown only in workspaces that run this vertical. */
  vertical?: 'events' | 'cars';
};

export type NavGroup = { label: ShellNavGroup['label']; items: NavItem[] };

export const ORG_NAV: NavGroup[] = [
  {
    label: 'Workspace',
    items: [
      { id: 'home', label: 'Home', icon: 'home', href: '' },
      { id: 'ops', label: 'Action needed', icon: 'ops', href: '/actions', permission: 'orders.view', vertical: 'events' },
      { id: 'approvals', label: 'Approvals', icon: 'approvals', href: '/approvals', permission: 'approvals.decide' },
      { id: 'calendar', label: 'Calendar', icon: 'calendar', href: '/calendar', permission: 'orders.view', vertical: 'events' },
      { id: 'orders', label: 'Orders', icon: 'orders', href: '/orders', exclude: ['/orders/new'], permission: 'orders.view', vertical: 'events' },
      { id: 'pos', label: 'New order', icon: 'pos', href: '/orders/new', exact: true, permission: 'orders.create', vertical: 'events' },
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
      { id: 'payroll', label: 'Payroll', icon: 'crew', href: '/payroll', permission: 'payroll.manage', vertical: 'events' },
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
    label: 'Growth',
    items: [
      { id: 'leads', label: 'Leads', icon: 'leads', href: '/leads', permission: 'orders.view', vertical: 'events' },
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
      { id: 'website', label: 'Website', icon: 'workspace', href: '/settings/website', permission: 'settings.manage', vertical: 'events' },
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
      { id: 'plans', label: 'Plans & pricing', icon: 'plans', href: '/pricing' },
      { id: 'users', label: 'Users', icon: 'users', phase: 6 },
    ],
  },
];

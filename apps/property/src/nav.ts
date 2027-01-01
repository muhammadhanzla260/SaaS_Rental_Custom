import type { ShellNavGroup } from '@rental/ui/shell';
import type { PropertyPermission } from '@rental/property';

type Item = ShellNavGroup['items'][number] & { permission: PropertyPermission };

/**
 * The property app's side nav, in the order the work happens: win the owner, ready the home, find a tenant,
 * run it, close the month, move out. Hrefs are relative to the workspace (`/<slug>`).
 */
export const PROPERTY_NAV: { label: string; items: Item[] }[] = [
  {
    label: 'Start',
    items: [
      { id: 'property-overview', label: 'Overview', icon: 'overview', href: '', permission: 'property.view', exact: true },
    ],
  },
  {
    label: '1. Win the owner',
    items: [
      { id: 'property-owner-leads', label: 'Owner leads', icon: 'leads', href: '/owner-leads', permission: 'property.view' },
      { id: 'property-clients', label: 'Clients', icon: 'orgs', href: '/clients', permission: 'property.view' },
    ],
  },
  {
    label: '2. Get the home ready',
    items: [
      { id: 'properties', label: 'Properties', icon: 'locations', href: '/properties', permission: 'property.view' },
      { id: 'property-onboarding', label: 'Onboarding & turnover', icon: 'locations', href: '/onboarding', permission: 'property.view' },
      { id: 'property-inspections', label: 'Inspections', icon: 'folder', href: '/inspections', permission: 'property.view' },
    ],
  },
  {
    label: '3. Find a tenant',
    items: [
      { id: 'property-leasing', label: 'Leasing', icon: 'leads', href: '/leasing', permission: 'property.view' },
      { id: 'property-leases', label: 'Leases & renewals', icon: 'calendar', href: '/leases', permission: 'property.view' },
    ],
  },
  {
    label: '4. Run the home',
    items: [
      { id: 'property-rent', label: 'Rent', icon: 'payments', href: '/rent', permission: 'property.view', exclude: ['/rent/online'] },
      { id: 'property-online-payments', label: 'Online payments', icon: 'payments', href: '/rent/online', permission: 'property.view' },
      { id: 'property-maintenance', label: 'Maintenance', icon: 'tools', href: '/maintenance', permission: 'property.view' },
      { id: 'property-bills', label: 'Bills', icon: 'orders', href: '/bills', permission: 'property.view' },
    ],
  },
  {
    label: '5. Close the month',
    items: [
      { id: 'property-month-end', label: 'Month end', icon: 'reports', href: '/month-end', permission: 'property.view' },
      { id: 'property-payouts', label: 'Owner payouts', icon: 'invoices', href: '/payouts', permission: 'property.view' },
    ],
  },
  {
    label: '6. Tenant leaves',
    items: [
      { id: 'property-move-out', label: 'Move-out', icon: 'orgs', href: '/move-out', permission: 'property.view' },
    ],
  },
  {
    label: 'Records and reports',
    items: [
      { id: 'property-dashboard', label: 'Dashboard', icon: 'reports', href: '/dashboard', permission: 'property.view' },
      { id: 'property-reports', label: 'Reports', icon: 'reports', href: '/reports', permission: 'property.view' },
      { id: 'property-documents', label: 'Documents', icon: 'folder', href: '/documents', permission: 'property.view' },
      { id: 'property-forms', label: 'Forms', icon: 'folder', href: '/forms', permission: 'property.view' },
      { id: 'property-vendors', label: 'Vendors', icon: 'crew', href: '/vendors', permission: 'property.view' },
      { id: 'property-notices', label: 'Notices', icon: 'messaging', href: '/notices', permission: 'property.view' },
      { id: 'property-records', label: 'Brokerage records', icon: 'folder', href: '/records', permission: 'property.view' },
      { id: 'property-compliance', label: 'Compliance', icon: 'approvals', href: '/compliance', permission: 'property.view' },
    ],
  },
  {
    label: 'Settings',
    items: [
      { id: 'property-settings', label: 'Property settings', icon: 'plans', href: '/settings', permission: 'settings.manage', exclude: ['/settings/team'] },
      { id: 'property-connections', label: 'Connections', icon: 'plans', href: '/connections', permission: 'settings.manage' },
      { id: 'property-team', label: 'Team', icon: 'crew', href: '/settings/team', permission: 'settings.manage' },
    ],
  },
];

/** The platform console of the property app (platform admins only): this database's workspaces and logs. */
export const CONSOLE_NAV: ShellNavGroup[] = [
  {
    label: 'Platform · Property',
    items: [
      { id: 'orgs', label: 'Organizations', icon: 'orgs', href: '', exact: true },
      { id: 'activity', label: 'Activity', icon: 'activity', href: '/activity' },
      { id: 'audit', label: 'Audit log', icon: 'audit', href: '/audit' },
    ],
  },
];

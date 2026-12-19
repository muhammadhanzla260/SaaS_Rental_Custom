import type { ShellNavGroup } from '@rental/ui/shell';
import type { PropertyPermission } from '@rental/property';

type Item = ShellNavGroup['items'][number] & { permission: PropertyPermission };

/** The property app's side nav. Hrefs are relative to the workspace (`/<slug>`). */
export const PROPERTY_NAV: { label: string; items: Item[] }[] = [
  {
    label: 'Property management',
    items: [
      { id: 'property-overview', label: 'Overview', icon: 'overview', href: '', permission: 'property.view', exact: true },
      { id: 'properties', label: 'Properties', icon: 'locations', href: '/properties', permission: 'property.view' },
      { id: 'property-leases', label: 'Leases & renewals', icon: 'calendar', href: '/leases', permission: 'property.view' },
      { id: 'property-dashboard', label: 'Dashboard', icon: 'reports', href: '/dashboard', permission: 'property.view' },
      { id: 'property-owner-leads', label: 'Owner leads', icon: 'leads', href: '/owner-leads', permission: 'property.view' },
      { id: 'property-onboarding', label: 'Onboarding & turnover', icon: 'locations', href: '/onboarding', permission: 'property.view' },
      { id: 'property-inspections', label: 'Inspections', icon: 'folder', href: '/inspections', permission: 'property.view' },
      { id: 'property-rent', label: 'Rent', icon: 'payments', href: '/rent', permission: 'property.view' },
      { id: 'property-payouts', label: 'Owner payouts', icon: 'invoices', href: '/payouts', permission: 'property.view' },
      { id: 'property-move-out', label: 'Move-out', icon: 'orgs', href: '/move-out', permission: 'property.view' },
      { id: 'property-month-end', label: 'Month end', icon: 'reports', href: '/month-end', permission: 'property.view' },
      { id: 'property-maintenance', label: 'Maintenance', icon: 'tools', href: '/maintenance', permission: 'property.view' },
      { id: 'property-bills', label: 'Bills', icon: 'orders', href: '/bills', permission: 'property.view' },
      { id: 'property-leasing', label: 'Leasing', icon: 'leads', href: '/leasing', permission: 'property.view' },
      { id: 'property-reports', label: 'Reports', icon: 'reports', href: '/reports', permission: 'property.view' },
      { id: 'property-documents', label: 'Documents', icon: 'folder', href: '/documents', permission: 'property.view' },
      { id: 'property-vendors', label: 'Vendors', icon: 'crew', href: '/vendors', permission: 'property.view' },
      { id: 'property-notices', label: 'Notices', icon: 'messaging', href: '/notices', permission: 'property.view' },
      { id: 'property-records', label: 'Brokerage records', icon: 'folder', href: '/records', permission: 'property.view' },
      { id: 'property-compliance', label: 'Compliance', icon: 'approvals', href: '/compliance', permission: 'property.view' },
      { id: 'property-settings', label: 'Property settings', icon: 'plans', href: '/settings', permission: 'settings.manage' },
      { id: 'property-connections', label: 'Connections', icon: 'plans', href: '/connections', permission: 'settings.manage' },
    ],
  },
];

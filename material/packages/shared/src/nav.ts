/**
 * Sidebar definition per role — exact order and labels.
 * Prototype origin: NAV (with the *second* NAV.VENDOR definition, which wins
 * at runtime and adds "Invoices & DOs"; see plan decision (d)(13)).
 *
 * `count` names the key returned by GET /api/me/counts that draws the badge.
 */

import type { Role } from './enums.js';

export interface NavItem {
  href: string;
  label: string;
  /** key in the /me/counts payload, if this item shows a badge */
  count?: CountKey;
}

export const COUNT_KEYS = [
  'notifications',
  'pmQueue',
  'qsQueue',
  'pool',
  'docs',
  'poApprovals',
  'poValidations',
  'poMgmtApprovals',
  'issue',
  'grn',
  'receive',
  /** site returns waiting for the store's Material Receive Note */
  'storeReceive',
  'vendorRfqs',
  'pettyCash',
] as const;
export type CountKey = (typeof COUNT_KEYS)[number];

export type Counts = Partial<Record<CountKey, number>>;

export const NAV: Record<Role, readonly NavItem[]> = {
  SITE: [
    { href: '/', label: 'Home' },
    { href: '/mrs', label: 'My requests' },
    { href: '/mrs/new', label: 'New request' },
    // Read-only: where a request went once QS approved it.
    { href: '/pos', label: 'Purchase orders' },
    // Send extra material back to the store; receive what the store sends and POs delivered to site.
    { href: '/mtn', label: 'Material Transfer Note' },
    { href: '/mrn', label: 'Material Receive Note', count: 'receive' },
    { href: '/petty-cash', label: 'Petty cash GRN', count: 'pettyCash' },
    { href: '/reports', label: 'Reports' },
    { href: '/notifications', label: 'Notifications', count: 'notifications' },
  ],
  PM: [
    { href: '/', label: 'Home' },
    { href: '/pm', label: 'MR approvals', count: 'pmQueue' },
    { href: '/mrs', label: 'All MRs' },
    { href: '/pos', label: 'Purchase orders' },
    { href: '/rfqs', label: 'Enquiries' },
    { href: '/inventory', label: 'Inventory' },
    { href: '/reports', label: 'Reports' },
    { href: '/notifications', label: 'Notifications', count: 'notifications' },
  ],
  QS: [
    { href: '/', label: 'Home' },
    { href: '/qs', label: 'QS queue', count: 'qsQueue' },
    { href: '/pos/validate', label: 'PO validation', count: 'poValidations' },
    // Procurement's consolidation, to check only: no enquiry, query, rejection or PO from here.
    { href: '/pool', label: 'Consolidate MRs', count: 'pool' },
    { href: '/mrs', label: 'All MRs' },
    { href: '/pos', label: 'Purchase orders' },
    { href: '/admin/items', label: 'Item master' },
    { href: '/inventory', label: 'Inventory' },
    { href: '/reports', label: 'Reports' },
    { href: '/notifications', label: 'Notifications', count: 'notifications' },
  ],
  PROC: [
    { href: '/', label: 'Home' },
    { href: '/pool', label: 'Consolidate MRs', count: 'pool' },
    { href: '/petty-cash', label: 'Petty cash review', count: 'pettyCash' },
    { href: '/pos/new', label: 'Create PO' },
    { href: '/rfqs', label: 'Enquiries' },
    { href: '/pos', label: 'Purchase orders' },
    { href: '/docs', label: 'Invoices & DOs', count: 'docs' },
    { href: '/reports', label: 'Reports' },
    // Everything bought: item, vendor, amount, PO number and date - to look up and download.
    { href: '/purchase-history', label: 'Purchase History' },
    { href: '/notifications', label: 'Notifications', count: 'notifications' },
  ],
  PROC_MGR: [
    { href: '/', label: 'Home' },
    { href: '/pos/approvals', label: 'PO approvals', count: 'poApprovals' },
    { href: '/pool', label: 'Consolidate MRs', count: 'pool' },
    { href: '/petty-cash', label: 'Petty cash review', count: 'pettyCash' },
    { href: '/pos/new', label: 'Create PO' },
    { href: '/rfqs', label: 'Enquiries' },
    { href: '/pos', label: 'Purchase orders' },
    { href: '/docs', label: 'Invoices & DOs', count: 'docs' },
    { href: '/reports', label: 'Reports' },
    { href: '/purchase-history', label: 'Purchase History' },
    { href: '/notifications', label: 'Notifications', count: 'notifications' },
  ],
  MGMT: [
    { href: '/', label: 'Home' },
    { href: '/pos/approvals', label: 'PO approvals', count: 'poMgmtApprovals' },
    { href: '/pos', label: 'Purchase orders' },
    { href: '/mrs', label: 'All MRs' },
    { href: '/inventory', label: 'Inventory' },
    { href: '/reports', label: 'Reports' },
    { href: '/notifications', label: 'Notifications', count: 'notifications' },
  ],
  STORE: [
    { href: '/', label: 'Home' },
    { href: '/grn', label: 'GRN — receive PO', count: 'grn' },
    // Send material to site against MRs; receive what sites send back.
    { href: '/mtn', label: 'Material Transfer Note', count: 'issue' },
    { href: '/mrn', label: 'Material Receive Note', count: 'storeReceive' },
    { href: '/inventory', label: 'Inventory' },
    // the store's own register, kept by hand - separate from Inventory
    { href: '/store-stock', label: 'Store Stock' },
    { href: '/reports', label: 'Reports' },
    { href: '/notifications', label: 'Notifications', count: 'notifications' },
  ],
  ADMIN: [
    { href: '/', label: 'Home' },
    { href: '/admin/users', label: 'Users & logins' },
    { href: '/admin/projects', label: 'Projects' },
    { href: '/admin/company', label: 'Company & PO print' },
    { href: '/admin/categories', label: 'Categories' },
    { href: '/admin/items', label: 'Item master' },
    { href: '/admin/import', label: 'Import inventory' },
    { href: '/admin/notification-rules', label: 'Notification settings' },
    { href: '/admin/email', label: 'Email settings' },
    { href: '/mrs', label: 'All MRs' },
    // Raised the way a site engineer raises one: it goes to the Project Manager.
    { href: '/mrs/new', label: 'New request' },
    // Procurement's consolidation, to check only: no enquiry, query, rejection or PO from here.
    { href: '/pool', label: 'Consolidate MRs' },
    // Transfers between the store and sites, both ways, and their receipt.
    { href: '/mtn', label: 'Material Transfer Note' },
    { href: '/mrn', label: 'Material Receive Note', count: 'receive' },
    // POs delivered to the main store, received the same way the storekeeper does.
    { href: '/grn', label: 'GRN — receive PO', count: 'grn' },
    // Read-only: an admin watches the process, never approves within it.
    { href: '/pos', label: 'Purchase orders' },
    { href: '/inventory', label: 'Inventory' },
    { href: '/store-stock', label: 'Store Stock' },
    { href: '/reports', label: 'Reports' },
    { href: '/purchase-history', label: 'Purchase History' },
    { href: '/notifications', label: 'Notifications', count: 'notifications' },
  ],
  // Quantity Verifier: the item master to keep, and the MRs and reports to look at.
  VIEW: [
    { href: '/', label: 'Home' },
    // QS's steps on LAB OF FUTURE's MRs and POs.
    { href: '/qs', label: 'QV queue', count: 'qsQueue' },
    { href: '/pos/validate', label: 'PO validation', count: 'poValidations' },
    { href: '/mrs', label: 'All MRs' },
    { href: '/admin/items', label: 'Item master' },
    { href: '/reports', label: 'Reports' },
  ],
  // Operations: the first approval of corporate purchase MRs, and that project's MRs and POs.
  OPS: [
    { href: '/', label: 'Home' },
    { href: '/pm', label: 'MR approvals', count: 'pmQueue' },
    { href: '/mrs', label: 'All MRs' },
    { href: '/pos', label: 'Purchase orders' },
    { href: '/notifications', label: 'Notifications', count: 'notifications' },
  ],
  // IT Manager: the same for the IT assets project.
  IT: [
    { href: '/', label: 'Home' },
    { href: '/pm', label: 'MR approvals', count: 'pmQueue' },
    // TRG-IT POs come to the IT Manager for validation instead of QS.
    { href: '/pos/validate', label: 'PO validation', count: 'poValidations' },
    { href: '/mrs', label: 'All MRs' },
    { href: '/pos', label: 'Purchase orders' },
    { href: '/notifications', label: 'Notifications', count: 'notifications' },
  ],
  VENDOR: [
    { href: '/vendor', label: 'Enquiries', count: 'vendorRfqs' },
    { href: '/vendor/pos', label: 'My POs' },
    { href: '/vendor/docs', label: 'Invoices & DOs' },
    { href: '/notifications', label: 'Notifications', count: 'notifications' },
  ],
};

/** Where a role lands after signing in. */
export const homeFor = (role: Role): string =>
  role === 'VENDOR' ? '/vendor' : '/';

/**
 * Deep links. Prototype: openLink() — `#mr:<id>` etc.
 * We accept `?open=mr:<id>` and translate to a route.
 */
export const DEEP_LINK_ROUTES: Record<string, (id: string) => string> = {
  mr: (id) => `/mrs/${id}`,
  po: (id) => `/pos/${id}`,
  rfq: (id) => `/rfqs/${id}`,
  vrfq: (id) => `/vendor/rfqs/${id}`,
  iss: (id) => `/mtn/${id}`,
  doc: (id) => `/docs?open=${id}`,
  // lines procurement sent back to QS are answered on the QS queue
  qs: () => '/qs',
  pool: () => '/pool',
};

export const resolveDeepLink = (link: string): string | null => {
  const idx = link.indexOf(':');
  if (idx < 0) return null;
  const kind = link.slice(0, idx);
  const id = link.slice(idx + 1);
  const make = DEEP_LINK_ROUTES[kind] as ((id: string) => string) | undefined;
  return make && id ? make(id) : null;
};

/**
 * Canonical department registry.
 *
 * Single source of truth for every department dashboard: slug, titles,
 * nav appearance, dashboard route, and which roles may open it.
 *
 * Consumed by:
 *  - rolePermissionsConfig.js  → derives roleDepartments + dashboard routeAccess
 *  - indexController.js        → generic renderDepartment(slug)
 *  - indexRoutes.js            → generates one GET route per department
 *  - services/navigationService.js → res.locals.nav, which every header
 *    style in views/tailwindcss/partials/nav/ draws from
 *
 * Fields:
 *  - title       dashboard page heading
 *  - navLabel    short label in the top nav
 *  - icon        Bootstrap Icons class for the nav
 *  - roles       roles that may open the dashboard; ['public'] = any
 *                authenticated user (passthrough guard)
 *  - path        route override (default '/<slug>')
 *  - group       people | money | work | system: how the grouped, command and
 *                sidebar navigation styles cluster it (services/navigationService)
 *  - hasDashboard  false = nav link only, page served elsewhere
 *  - navArea     overview area (config/overviews/areas.js) that takes this
 *                department's place in the nav whenever the person can open
 *                it; the dashboard stays at its address
 *  - overviewFirst  with navArea: the dashboard address sends anyone who can
 *                open the area to it; the rest still get the tile page
 *  - intro       optional line under the dashboard heading
 *  - describeTiles  show each compact tile's description under its title
 *  - special     'create' = tiles come from getCreateModels, not departments
 *
 * Object order defines nav + route order. Keep this file dependency-free
 * (it is required by rolePermissionsConfig, which everything else imports).
 */
export default {
  admin: {
    title: 'Admin',
    navLabel: 'Admin',
    icon: 'bi-shield-lock',
    group: 'system',
    navArea: 'admin',
    roles: ['admin'],
    intro: 'Who can sign in, how the app is set up, and whether it is running well.',
    // A tile title alone ("Data Check", "Configuration") doesn't say what the
    // page is for, so each tile shows its one-line description too.
    describeTiles: true,
  },
  'construction-industry-scheme': {
    title: 'Construction Industry Scheme',
    navLabel: 'CIS',
    icon: 'bi-building',
    group: 'money',
    // The CIS overview stands in for this page for everyone who can open it;
    // subcontractors (who can't) keep the tile page for their own returns.
    navArea: 'subcontractors',
    overviewFirst: true,
    roles: ['admin', 'accountant', 'hmrc', 'subcontractor'],
  },
  management: {
    title: 'Management',
    navLabel: 'Management',
    icon: 'bi-folder2-open',
    group: 'work',
    roles: ['admin'],
  },
  maintenance: {
    title: 'Maintenance',
    navLabel: 'Maintenance',
    icon: 'bi-tools',
    group: 'work',
    navArea: 'fleet',
    roles: ['admin'],
  },
  payroll: {
    title: 'Payroll',
    navLabel: 'Payroll',
    icon: 'bi-cash-coin',
    group: 'money',
    // union of the old roleDepartments (accountant had 'payroll') and the
    // old admin-only route guard — accountant already saw the nav link,
    // and /payroll/dashboard already allowed accountant
    navArea: 'payroll',
    roles: ['admin', 'accountant'],
  },
  'human-resources': {
    title: 'Human Resources',
    navLabel: 'HR',
    icon: 'bi-people',
    group: 'people',
    navArea: 'human',
    roles: ['admin'],
  },
  documents: {
    // merger of the old 'paperless' dashboard and the 'company-docs' nav
    // link — Paperless OCR tiles plus a Letterhead & Policies tile
    title: 'Documents',
    navLabel: 'Documents',
    icon: 'bi-file-earmark-text',
    group: 'work',
    navArea: 'documents',
    roles: ['admin'],
  },
  finance: {
    // absorbed the old 'kashflow' department — all KF_* tiles and
    // KashFlow-synced models now live here
    title: 'Finance',
    navLabel: 'Finance',
    icon: 'bi-wallet2',
    group: 'money',
    navArea: 'finance',
    roles: ['admin', 'accountant'],
  },
  'accountant-portal': {
    // Read-only bank reconciliation surface for an external accountant.
    //
    // Deliberately its own department rather than a widening of 'finance':
    // ensureDepartment('finance') would also hand the auditor role the finance
    // dashboard and every KashFlow-synced tile on it. The portal needs none of
    // that, and the blast radius of an external login should be exactly the
    // pages it was issued for.
    //
    // hasDashboard:false keeps indexRoutes from generating a route for it —
    // accountantRoutes.js serves the page — and keeps it out of the
    // auto-generated routeAccess block, so the entry in rolePermissionsConfig
    // is written by hand and reads as deliberate.
    // Named after the page it opens (accountantController: 'Bank
    // reconciliation'); the bank icon is the one its tiles use.
    title: 'Bank reconciliation',
    navLabel: 'Bank reconciliation',
    icon: 'bi-bank',
    group: 'money',
    path: '/accountant',
    hasDashboard: false,
    roles: ['admin', 'accountant', 'auditor'],
  },
  attendance: {
    title: 'Attendance',
    navLabel: 'Attendance',
    icon: 'bi-calendar-check',
    group: 'people',
    roles: ['admin', 'employee', 'subcontractor'],
  },
  'health-safety': {
    // A nav link to the Health & Safety overview, which is the area's home.
    // Project-scoped grants add no departments, so Site Managers and
    // Supervisors don't get it: they work from the daily attendance page.
    title: 'Health & Safety',
    navLabel: 'Health & Safety',
    icon: 'bi-cone-striped',
    group: 'work',
    path: '/overview/healthSafety',
    hasDashboard: false,
    navArea: 'healthSafety',
    roles: ['admin'],
  },
  website: {
    // Authoring surface for the public site at heroncs.co.uk (hcs-web).
    //
    // Admin only, and deliberately not folded into 'management': what is
    // published here is read by the whole internet, so the set of people who
    // can change it should be named rather than inherited.
    title: 'Website',
    navLabel: 'Website',
    icon: 'bi-globe',
    group: 'system',
    roles: ['admin'],
  },
  create: {
    title: 'Create',
    navLabel: 'Create',
    icon: 'bi-plus-circle',
    group: 'system',
    roles: ['admin'],
    special: 'create',
  },
  user: {
    title: 'User',
    navLabel: 'User',
    icon: 'bi-person-circle',
    group: 'people',
    roles: ['public'],
  },
};

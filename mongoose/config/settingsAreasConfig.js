/**
 * settingsAreasConfig — every admin and settings page, sorted into the areas a
 * company owner sees on /settings, plus the System area kept for us (managed
 * hosting) and the admin.
 *
 *   Your company      who you are: name, logo, colours, data protection, connections
 *   People and access who can sign in and what each job role opens
 *   How things work   parts of the app you use, emails, reminders, what overviews show
 *   Starter packs     ready-made setups (one page of its own: /settings/starter-packs)
 *   System            logs, jobs, security events, licence, maintenance, data checks
 *
 * A page is one of:
 *   moved  { from, href }      the page now lives at `href`. GET `href` opens
 *                              the old route (same guard, same controller) and
 *                              GET `from` answers 301 to `href`. `extra` lists
 *                              the page's sub-pages that move with it.
 *   link   { href, route? }    the page stays where it is (it belongs to
 *                              another part of the app, or its address is part
 *                              of a contract we keep, like /admin/licence).
 *
 * `public: true` marks a page anyone may open (the roles guide).
 * `route` is the path whose guard decides whether the card is shown; it
 * defaults to `from`, then `href`. Only GETs move: forms still post to the old
 * addresses, and their redirects back land here through the 301.
 *
 * Every configRegistry group needs a home here (tests/settingsAreas.test.js).
 */

export const SETTINGS_HOME = '/settings';

// The System area's own permission: the System group at manage. The admin role
// always holds it; a job role holds it only when given it on the role editor.
// A Director (System view) doesn't, so company owners don't see this area.
export const SYSTEM_PERMISSION = Object.freeze({ group: 'system', level: 'manage' });

// The four company areas, and the settings home: admin, and anyone with System
// view (a Director). Each card is then shown only when its own page would open.
export const AREA_PERMISSION = Object.freeze({ group: 'system', level: 'view' });

const cfg = (group) => `/admin/config/${group}`;

export const AREAS = [
  {
    id: 'company',
    label: 'Your company',
    icon: 'bi-building',
    description: 'Your name, logo and colours, how you handle personal data, and the other systems the app talks to.',
    sections: [
      {
        label: 'About your company',
        pages: [
          { key: 'details', label: 'Company details', icon: 'bi-building-fill', from: cfg('organisation'), href: '/settings/company/details',
            description: 'Your company name, address, registration numbers and website, as printed on statements, emails and the footer.' },
          { key: 'branding', label: 'Logo', icon: 'bi-image', from: '/admin/branding', href: '/settings/company/logo',
            description: 'The picture shown in the header, in the browser tab and on phones that install the app.' },
          { key: 'appearance', label: 'Colours and layout', icon: 'bi-palette-fill', from: cfg('appearance'), href: '/settings/company/appearance',
            description: 'Your brand colour, and the menu layout and page width everyone starts with.' },
          { key: 'data-protection', label: 'Data protection (GDPR)', icon: 'bi-shield-check', from: '/admin/gdpr', href: '/settings/company/data-protection',
            description: 'Your record of how you use personal data, what to do after a data breach, and an impact-assessment template.',
            extra: [
              { from: '/admin/gdpr/ropa', href: '/settings/company/data-protection/ropa' },
              { from: '/admin/gdpr/incident-response', href: '/settings/company/data-protection/incident-response' },
              { from: '/admin/gdpr/dpia-template', href: '/settings/company/data-protection/dpia-template' },
            ] },
        ],
      },
      {
        label: 'Connections',
        intro: 'The other systems the app reads from or sends to. Each page has a button to test the connection.',
        pages: [
          { key: 'kashflow', label: 'KashFlow (accounts)', icon: 'bi-calculator-fill', from: cfg('kashflow'), href: '/settings/company/connections/kashflow',
            description: 'Signs in to your KashFlow account so purchases, quotes and projects can be sent there. Also holds your CIS line types.' },
          { key: 'staffology', label: 'Staffology (payroll)', icon: 'bi-cash-coin', from: cfg('staffology'), href: '/settings/company/connections/staffology',
            description: 'Reads your pay runs and payslips from Staffology, and how often you pay people.' },
          { key: 'pensions', label: 'Pensions', icon: 'bi-piggy-bank-fill', from: cfg('pensions'), href: '/settings/company/connections/pensions',
            description: 'Your pension provider’s details for sending contributions.' },
          { key: 'paperless', label: 'Paperless (scanned documents)', icon: 'bi-file-earmark-text-fill', from: cfg('paperless'), href: '/settings/company/connections/paperless',
            description: 'Where your scanned invoices and statements come from, and which bank account each statement belongs to.' },
          { key: 'smtp', label: 'Sending email', icon: 'bi-envelope-fill', from: cfg('smtp'), href: '/settings/company/connections/email',
            description: 'The mailbox the app sends its emails from.' },
          { key: 'graph', label: 'Sending email through Microsoft 365', icon: 'bi-microsoft', from: cfg('graph'), href: '/settings/company/connections/microsoft-365-email',
            description: 'Send the app’s emails through your Microsoft 365 mailbox instead.' },
          { key: 'sms', label: 'Text messages', icon: 'bi-chat-dots-fill', from: cfg('sms'), href: '/settings/company/connections/text-messages',
            description: 'The account the app uses to send text messages.' },
          { key: 'microsoft-sso', label: 'Sign in with Microsoft', icon: 'bi-person-badge-fill', from: cfg('microsoft-sso'), href: '/settings/company/connections/microsoft-sign-in',
            description: 'Let your team sign in with their Microsoft work account.' },
          { key: 'onedrive', label: 'OneDrive', icon: 'bi-cloud-fill', from: cfg('onedrive'), href: '/settings/company/connections/onedrive',
            description: 'Where files are filed in your OneDrive, and the OneDrive link on the dashboard.' },
        ],
      },
    ],
  },
  {
    id: 'people',
    label: 'People and access',
    icon: 'bi-people',
    description: 'Who can sign in, and who can see what: job roles like Site Manager and the parts of the app each one opens.',
    sections: [
      {
        label: 'People',
        pages: [
          { key: 'users', label: 'Users', icon: 'bi-person-fill-gear', href: '/users',
            description: 'Everyone who can sign in. Open a person to change their job roles or reset their sign-in.' },
        ],
      },
      {
        label: 'Who can see what',
        pages: [
          { key: 'roles', label: 'Job roles', icon: 'bi-person-vcard', from: '/admin/job-roles', href: '/settings/people/roles',
            description: 'What each job role opens. Add your own, such as "Site Manager", or turn one off.',
            extra: [{ from: '/admin/job-roles/:slug', href: '/settings/people/roles/:slug' }] },
          { key: 'roles-guide', label: 'What each role means', icon: 'bi-book', href: '/roles', public: true,
            description: 'A plain guide to the built-in roles, to share with your team.' },
        ],
      },
    ],
  },
  {
    id: 'how-things-work',
    label: 'How things work',
    icon: 'bi-sliders',
    description: 'The parts of the app you use, the emails it sends, the reminders it sets and what each overview shows.',
    sections: [
      {
        label: 'Rules',
        pages: [
          { key: 'modules', label: 'Parts of the app you use', icon: 'bi-toggles', from: cfg('modules'), href: '/settings/how-things-work/modules',
            description: 'Turn whole parts of the app, such as Fleet or CIS, on or off to match the work you do.' },
          { key: 'health-safety', label: 'Health and safety standards', icon: 'bi-cone-striped', from: cfg('health-safety-standards'), href: '/settings/how-things-work/health-safety',
            description: 'Your policy statement, emergency procedure, welfare standard and competent person.' },
          { key: 'customise', label: 'Names, details and the order of things', icon: 'bi-brush', href: '/settings/customise',
            description: 'What you call things, the extra details you keep, and every change made in Customise mode, with Undo and going back to an earlier day.' },
          { key: 'reminders', label: 'Your own reminders', icon: 'bi-alarm', href: '/settings/reminders',
            description: 'Reminders you write as sentences, such as “When a job has no site manager, remind the office every Monday”.' },
          { key: 'upcoming', label: 'Reminders the app will create', icon: 'bi-calendar-check', href: '/tasks/upcoming',
            description: 'The tasks the app’s checks would create, reword or close next, before they happen.' },
        ],
      },
      {
        label: 'Emails',
        pages: [
          { key: 'emails', label: 'Emails and notifications', icon: 'bi-envelope-paper-fill', from: '/admin/emails', href: '/settings/how-things-work/emails',
            description: 'Which emails the app sends, how they look, sending one to your team, and what is waiting to go.',
            extra: [
              { from: '/admin/emails/branding', href: '/settings/how-things-work/emails/look' },
              { from: '/admin/emails/types', href: '/settings/how-things-work/emails/types' },
              { from: '/admin/emails/types/:key/preview', href: '/settings/how-things-work/emails/types/:key/preview' },
              { from: '/admin/emails/compose', href: '/settings/how-things-work/emails/compose' },
              { from: '/admin/emails/outbox', href: '/settings/how-things-work/emails/outbox' },
            ] },
          { key: 'document-emails', label: 'Document emails and their wording', icon: 'bi-send-fill', from: cfg('document-notifications'), href: '/settings/how-things-work/document-emails',
            description: 'Who is sent each purchase invoice and supplier statement to approve when it arrives, who gets credit notes, and what those emails and the Discord posts say.' },
        ],
      },
      {
        label: 'Pages',
        pages: [
          { key: 'overviews', label: 'What each overview shows', icon: 'bi-grid-1x2-fill', from: '/admin/overviews', href: '/settings/how-things-work/overviews',
            description: 'Choose the figures and cards on each area’s overview page, or add a new area.',
            extra: [
              { from: '/admin/overviews/area/:key', href: '/settings/how-things-work/overviews/area/:key' },
              { from: '/admin/overviews/node/:key', href: '/settings/how-things-work/overviews/node/:key' },
            ] },
        ],
      },
    ],
  },
  {
    id: 'starter-packs',
    label: 'Starter packs',
    icon: 'bi-box-seam',
    description: 'Ready-made setups for the kind of company you are, switched on in one go and then made your own.',
    // The area is one page of its own (starterPackController), not a list of pages.
    ownPage: true,
    sections: [],
  },
  {
    id: 'system',
    label: 'System',
    icon: 'bi-gear',
    description: 'For whoever runs the hosting: logs, background jobs, security events, the licence, maintenance and data checks.',
    permission: SYSTEM_PERMISSION,
    sections: [
      {
        label: 'Is it running well?',
        pages: [
          { key: 'logs', label: 'Logs', icon: 'bi-terminal-fill', from: '/logs', href: '/settings/system/logs',
            description: 'The app’s own log, live, and the calls it made to KashFlow, Paperless and Staffology.',
            extra: [
              { from: '/logs/kashflow', href: '/settings/system/logs/kashflow' },
              { from: '/logs/paperless', href: '/settings/system/logs/paperless' },
              { from: '/logs/staffology', href: '/settings/system/logs/staffology' },
            ] },
          { key: 'jobs', label: 'Background jobs', icon: 'bi-gear-wide-connected', from: '/admin/jobs', href: '/settings/system/jobs',
            description: 'The scheduled checks and whether their last run worked. Run one now.' },
          { key: 'data-check', label: 'Data check', icon: 'bi-clipboard2-pulse', from: '/admin/data-check', href: '/settings/system/data-check',
            description: 'Finds records that are listed but whose page won’t open.' },
          { key: 'deleted-items', label: 'Deleted items', icon: 'bi-trash3', from: '/admin/deleted-items', href: '/settings/system/deleted-items',
            description: 'Browse and recover records that were deleted.' },
        ],
      },
      {
        label: 'Security',
        pages: [
          { key: 'security-events', label: 'Security events', icon: 'bi-shield-exclamation', from: '/admin/security-events', href: '/settings/system/security-events',
            description: 'Failed sign-ins, locked accounts and changes to roles and two-factor sign-in.' },
          { key: 'alerts', label: 'Alerts', icon: 'bi-bell-fill', from: '/admin/alerts', href: '/settings/system/alerts',
            description: 'Where security and system alerts go: Discord, an inbox, a phone or a webhook.',
            extra: [
              { from: '/admin/alerts/history', href: '/settings/system/alerts/history' },
              { from: '/admin/alerts/destinations/new', href: '/settings/system/alerts/destinations/new' },
              { from: '/admin/alerts/destinations/:uuid/edit', href: '/settings/system/alerts/destinations/:uuid/edit' },
            ] },
          { key: 'alert-settings', label: 'Alert thresholds', icon: 'bi-sliders', from: cfg('alerts'), href: '/settings/system/alert-thresholds',
            description: 'How many failed sign-ins raise an alert, and how long repeats are grouped.' },
          { key: 'audit', label: 'Audit log', icon: 'bi-journal-check', from: '/audit', href: '/settings/system/audit',
            description: 'Every change to a record and every sensitive read, and who made it.' },
          { key: 'security', label: 'Sign-in protection', icon: 'bi-shield-lock-fill', from: cfg('security'), href: '/settings/system/sign-in-protection',
            description: 'Lockouts after failed sign-ins, the sign-in check for robots, blocked addresses and other web security.' },
          { key: 'sso', label: 'Sessions and the sync dashboard', icon: 'bi-hourglass-split', from: cfg('sso'), href: '/settings/system/sessions',
            description: 'How long people stay signed in, and signing in to the sync dashboard.' },
          { key: 'audit-settings', label: 'Audit trail settings', icon: 'bi-journal-text', from: cfg('audit'), href: '/settings/system/audit-settings',
            description: 'What the audit log records and how long it keeps it.' },
        ],
      },
      {
        label: 'Hosting',
        pages: [
          // The licence keeps its address: licenceService lets /admin/licence
          // through while the licence is read-only, and the banner links there.
          { key: 'licence', label: 'Licence', icon: 'bi-patch-check', href: '/admin/licence',
            description: 'What this company’s licence covers, when it renews, and pasting a new licence key.' },
          { key: 'licence-settings', label: 'Licence setting', icon: 'bi-key', from: cfg('licence'), href: '/settings/system/licence-setting',
            description: 'Where the licence key is stored. It can only be changed on the Licence page, which checks it first.' },
          { key: 'maintenance', label: 'Maintenance mode', icon: 'bi-cone', from: '/admin/maintenance', href: '/settings/system/maintenance',
            description: 'Take the app offline for everyone but admins, or announce a maintenance window.' },
          { key: 'maintenance-settings', label: 'Maintenance settings', icon: 'bi-tools', from: cfg('maintenance'), href: '/settings/system/maintenance-settings',
            description: 'The maintenance switch and notice banner as stored settings.' },
          { key: 'all-settings', label: 'Every stored setting', icon: 'bi-database-gear', from: '/admin/config', href: '/settings/system/all-settings',
            description: 'All settings in one list, with where each value comes from and adopting values from the server’s file.' },
        ],
      },
      {
        label: 'Reference',
        pages: [
          { key: 'api', label: 'KashFlow API reference', icon: 'bi-code-square', href: '/help/api',
            description: 'What the app sends to and reads from KashFlow, field by field.' },
          { key: 'ui-guidelines', label: 'UI component board', icon: 'bi-palette2', from: '/admin/ui-guidelines', href: '/settings/system/ui-guidelines',
            description: 'Every pattern, colour and layout the app uses, for whoever changes its pages.' },
        ],
      },
    ],
  },
];

// ── Derived lists ────────────────────────────────────────────────────

/** Every page with its area, in order. */
export function allPages() {
  const out = [];
  for (const area of AREAS) {
    for (const section of area.sections) {
      for (const page of section.pages) out.push({ ...page, area: area.id, section: section.label });
    }
  }
  return out;
}

/** Every address that moved: [{ from, to, page, area }], sub-pages included. */
export function moves() {
  const out = [];
  for (const page of allPages()) {
    if (!page.from) continue;
    out.push({ from: page.from, to: page.href, page: page.key, area: page.area });
    for (const x of page.extra || []) out.push({ from: x.from, to: x.href, page: page.key, area: page.area });
  }
  return out;
}

export const areaById = (id) => AREAS.find((a) => a.id === id) || null;
export const areaHref = (id) => `${SETTINGS_HOME}/${id}`;

/** The config group ids given a home here. */
export function configGroupsHoused() {
  return allPages()
    .map((p) => (p.from || '').match(/^\/admin\/config\/([a-z0-9-]+)$/)?.[1])
    .filter(Boolean);
}

/** Where a config group's page lives now (its old address if it has no home). */
export function configGroupHref(id) {
  const from = `/admin/config/${id}`;
  return allPages().find((p) => p.from === from)?.href || from;
}

export default { configGroupHref, AREAS, SETTINGS_HOME, SYSTEM_PERMISSION, AREA_PERMISSION, allPages, moves, areaById, areaHref, configGroupsHoused };

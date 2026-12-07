/**
 * Custom dashboard tiles, grouped by department (see departmentsConfig.js
 * for the canonical department registry). Model-backed tiles are generated
 * from listControllerConfig.js — this file is for everything else:
 * admin tools, external links, and workflow shortcuts.
 *
 * Text and links that name the company's own systems are getters, read from
 * configuration when the dashboard renders. A tile whose link resolves to ''
 * is not shown.
 */
import org from '../../services/organisationService.js';
import { paperlessUiBase } from '../services/paperless/documentQueueService.js';
import { linkTo } from '../../services/linkService.js';

export default {
    // ── Admin ─────────────────────────────────────────────────────────
    DeletedItems: {
        title: 'Deleted Items',
        description: 'Browse and recover soft-deleted records.',
        link: '/settings/system/deleted-items',
        department: ['admin'],
        buttonClass: 'bg-green-700 hover:bg-green-800'
    },
    DataCheck: {
        title: 'Data Check',
        description: 'Find records that are listed but whose page won\'t open.',
        link: '/settings/system/data-check',
        department: ['admin'],
        buttonClass: 'bg-green-700 hover:bg-green-800'
    },
    LogViewer: {
        title: 'System Logs',
        description: 'View and monitor real-time application logs.',
        link: '/settings/system/logs',
        department: ['admin'],
        buttonClass: 'bg-green-700 hover:bg-green-800'
    },
    OverviewSettings: {
        title: 'Overview Settings',
        description: 'Choose what each overview and area shows, add figures, and create new areas.',
        link: '/settings/how-things-work/overviews',
        department: ['admin'],
        buttonClass: 'bg-green-700 hover:bg-green-800'
    },
    JobRoles: {
        title: 'Job Roles',
        description: 'Change what each job role opens, add your own job roles, or turn one off.',
        link: '/settings/people/roles',
        department: ['admin'],
        buttonClass: 'bg-green-700 hover:bg-green-800'
    },
    BackgroundJobs: {
        title: 'Background Jobs',
        description: 'Monitor scheduled tasks, notification outbox, and trigger jobs manually.',
        link: '/settings/system/jobs',
        department: ['admin'],
        buttonClass: 'bg-green-700 hover:bg-green-800'
    },
    SecurityEvents: {
        title: 'Security Events',
        description: 'Audit trail of logins, lockouts, password and 2FA changes.',
        link: '/settings/system/security-events',
        department: ['admin'],
        buttonClass: 'bg-red-700 hover:bg-red-800'
    },
    AuditLog: {
        title: 'Audit Log',
        description: 'Database audit trail of all record changes and sensitive reads, with actor attribution.',
        link: '/settings/system/audit',
        department: ['admin'],
        buttonClass: 'bg-green-700 hover:bg-green-800'
    },
    MaintenanceMode: {
        title: 'Maintenance Mode',
        description: 'Take the app offline for non-admins or announce a maintenance window.',
        link: '/settings/system/maintenance',
        department: ['admin'],
        buttonClass: 'bg-amber-700 hover:bg-amber-800'
    },
    // AdminSettings removed: it was byte-for-byte UserSettings (same title,
    // same /user/account link) filed under admin as well. An admin's own
    // password is a personal setting, and it is already one tile away under
    // User — putting it beside Maintenance Mode implied it was an admin tool.
    ConnectionSettings: {
        title: 'Settings',
        description: 'Your company, people and access, how things work, starter packs and the System area.',
        link: '/settings',
        department: ['admin'],
        buttonClass: 'bg-indigo-700 hover:bg-indigo-800'
    },
    Licence: {
        title: 'Licence',
        description: "What this company's licence covers, when it renews, and the check-in with hcs-control.",
        link: '/admin/licence',
        department: ['admin'],
        buttonClass: 'bg-green-700 hover:bg-green-800'
    },
    Branding: {
        title: 'Branding',
        description: 'The app icon and brand colour people see on every page, in the browser tab and on an installed app.',
        link: '/settings/company/logo',
        department: ['admin'],
        buttonClass: 'bg-green-700 hover:bg-green-800'
    },
    EmailDashboard: {
        title: 'Email & Notifications',
        description: 'Manage notification types, compose emails to users, and view the delivery outbox.',
        link: '/settings/how-things-work/emails',
        department: ['admin'],
        buttonClass: 'bg-blue-700 hover:bg-blue-800'
    },
    ApiReference: {
        title: 'KashFlow API',
        description: 'Internal KashFlow REST API documentation — request fields, response-only fields, and integration notes.',
        link: '/help/api',
        department: ['admin'],
        buttonClass: 'bg-violet-700 hover:bg-violet-800'
    },
    UiGuidelines: {
        title: 'UI Component Board',
        description: 'Living reference for every UI pattern, component, colour, and layout used in this application.',
        link: '/settings/system/ui-guidelines',
        department: ['admin'],
        buttonClass: 'bg-slate-700 hover:bg-slate-800'
    },
    GdprCompliance: {
        title: 'GDPR Compliance',
        description: 'Open RoPA, DPIA template, incident response playbook, and GDPR evidence links.',
        link: '/settings/company/data-protection',
        department: ['admin'],
        buttonClass: 'bg-emerald-700 hover:bg-emerald-800'
    },

    // ── User ──────────────────────────────────────────────────────────
    UserProfile: {
        title: 'Profile',
        description: 'View and manage your profile information.',
        link: '/user/profile',
        department: ['user'],
        buttonClass: 'bg-green-700 hover:bg-green-800'
    },
    MyPay: {
        title: 'My pay',
        description: 'Your pay from Staffology, week by week, with your payslips.',
        link: '/my-pay',
        department: ['user'],
        buttonClass: 'bg-green-700 hover:bg-green-800'
    },
    MyRams: {
        title: 'My RAMS',
        description: 'The RAMS you have been briefed on: read them and confirm on your phone.',
        link: '/my-rams',
        department: ['user'],
        buttonClass: 'bg-green-700 hover:bg-green-800'
    },
    UserSettings: {
        title: 'Settings',
        description: 'Manage your account, password, preferences, and two-factor authentication.',
        link: '/user/account',
        department: ['user'],
        buttonClass: 'bg-green-700 hover:bg-green-800'
    },
    GdprRequests: {
        title: 'My GDPR Requests',
        description: 'Submit or track your data subject rights requests (access, erasure, rectification, etc.).',
        link: '/gdpr/requests',
        department: ['user'],
        buttonClass: 'bg-green-600 hover:bg-green-700'
    },
    NotificationSettings: {
        title: 'Notification Settings',
        description: 'Choose which emails you receive, preview them, and control admin contact.',
        link: '/user/account/settings/notifications',
        // Personal preference, so it belongs under User only. Same reasoning
        // as the removed AdminSettings tile.
        department: ['user'],
        buttonClass: 'bg-green-700 hover:bg-green-800'
    },
    Logout: {
        title: 'Logout',
        description: 'Sign out of your account.',
        link: '/user/logout',
        department: ['user'],
        buttonClass: 'bg-red-700 hover:bg-red-800',
        // Action tile, not a list — "View Logout" reads wrong.
        cta: 'Log out',
        icon: 'bi-box-arrow-right'
    },

    // ── Attendance ────────────────────────────────────────────────────
    SubmitAttendance: {
        title: 'Submit Attendance',
        description: 'Submit your daily attendance records.',
        link: '/attendance/submit',
        department: ['attendance'],
        hideFromAdmin: true, // the route is for employees and subcontractors only
        buttonClass: 'bg-green-700 hover:bg-green-800'
    },
    // Employees reach holiday only from here: the HR area holding the
    // Holiday Requests list is not theirs to open.
    MyHolidayRequest: {
        title: 'Request holiday',
        description: 'Ask for time off. It stays pending until it is approved.',
        link: linkTo('holidayRequest', null, 'create'),
        department: ['attendance', 'user'],
        onlyRoles: ['employee'],
        needsOwnRecord: true,
        buttonClass: 'bg-green-700 hover:bg-green-800'
    },
    MyHolidayRequests: {
        title: 'Your holiday requests',
        description: 'See your holiday requests and whether each was approved.',
        link: '/holidayrequests',
        department: ['attendance', 'user'],
        onlyRoles: ['employee'],
        needsOwnRecord: true,
        buttonClass: 'bg-green-700 hover:bg-green-800'
    },
    MyDailyAttendance: {
        title: 'Your Daily Attendance',
        description: 'View your daily attendance history.',
        link: '/daily',
        department: ['attendance'],
        buttonClass: 'bg-green-700 hover:bg-green-800'
    },
    MyWeeklyAttendance: {
        title: 'Your Weekly Attendance',
        description: 'View your weekly attendance history.',
        link: '/weekly',
        department: ['attendance'],
        buttonClass: 'bg-green-700 hover:bg-green-800'
    },
    AttendanceByPerson: {
        title: 'Attendance by Person',
        description: "One employee's or subcontractor's days across weeks, with totals and approval.",
        link: '/attendance/person',
        needsOwnRecord: true, // an unlinked employee/subcontractor is sent back to Home
        department: ['attendance', 'payroll', 'human-resources'],
        buttonClass: 'bg-green-700 hover:bg-green-800'
    },
    DailyAttendance: {
        title: 'Daily Attendance',
        description: 'View daily attendance records',
        link: '/daily',
        department: ['payroll', 'human-resources'],
        buttonClass: 'bg-green-700 hover:bg-green-800'
    },
    WeeklyAttendance: {
        title: 'Weekly Attendance',
        description: 'View weekly attendance records',
        link: '/weekly',
        department: ['payroll', 'human-resources'],
        buttonClass: 'bg-green-700 hover:bg-green-800'
    },

    // ── Construction Industry Scheme ──────────────────────────────────
    CISDashboard: {
        title: 'CIS Dashboard',
        description: 'Submit CIS returns.',
        link: '/CIS/Dashboard/',
        department: ['construction-industry-scheme'],
        buttonClass: 'bg-green-700 hover:bg-green-800'
    },
    MonthlyReturns: {
        title: 'CIS Returns Reports',
        description: 'View Monthly and Yearly Returns',
        link: '/CIS/returns/form',
        department: ['construction-industry-scheme'],
        buttonClass: 'bg-green-700 hover:bg-green-800'
    },
    AssignSubcontractors: {
        title: 'Edit CIS Details',
        description: 'Edit subcontractor CIS details.',
        link: '/subcontractor/assign',
        department: ['construction-industry-scheme'],
        buttonClass: 'bg-green-700 hover:bg-green-800'
    },

    // ── Finance (incl. former KashFlow department) ────────────────────
    // PayrollOverview tile removed: overviews live on the home dashboard (see
    // index.ejs "Overviews"), not inside departments.
    InternalPayroll: {
        title: 'Payroll',
        description: 'Run payroll, view submissions, and manage PAYE settings.',
        link: '/payroll/dashboard',
        department: ['payroll', 'finance'],
        buttonClass: 'bg-green-700 hover:bg-green-800'
    },
    StaffologyPayroll: {
        title: 'Staffology pay',
        description: 'Each Staffology pay run next to approved attendance, with anything that does not match.',
        link: '/payroll/staffology',
        department: ['payroll', 'finance'],
        buttonClass: 'bg-green-700 hover:bg-green-800'
    },
    ExternalPayroll: {
        title: 'KashFlow Payroll',
        description: 'Access the external payroll management system.',
        link: 'https://go.kashflowpayroll.com/Users/SignIn',
        department: ['finance', 'payroll'],
        buttonClass: 'bg-blue-700 hover:bg-blue-800 bi bi-box-arrow-up-right'
    },
    // ── Bank reconciliation ───────────────────────────────────────────
    BankReconciliation: {
        title: 'Bank Reconciliation',
        description: 'Match bank transactions to invoices and purchases, and sign off periods.',
        link: '/bank',
        department: ['finance'],
        buttonClass: 'bg-green-700 hover:bg-green-800'
    },
    BankExceptions: {
        title: 'Bank Exceptions',
        description: 'Bank lines that will not resolve, matches whose documents have changed, and long-outstanding items.',
        link: '/bank/exceptions',
        department: ['finance'],
        buttonClass: 'bg-amber-600 hover:bg-amber-700'
    },
    BulkPayment: {
        title: 'Bulk Supplier Payment',
        description: 'Select outstanding purchase invoices and record one payment against them in KashFlow.',
        link: '/payments/bulk',
        department: ['finance'],
        buttonClass: 'bg-green-700 hover:bg-green-800'
    },
    // ── Inbound mail ──────────────────────────────────────────────────
    MailFilteringLog: {
        title: 'Mail Filtering Log',
        description: 'Why inbound mail was delivered or stopped. Search by sender or recipient to answer "did my email reach you?".',
        link: '/mail',
        department: ['admin'],
        buttonClass: 'bg-green-700 hover:bg-green-800'
    },
    /*
    KF_Customers: {
        title: 'KF Customers',
        description: 'View KF Customers',
        link: 'https://app.kashflow.com/#customers',
        department: ['finance'],
        buttonClass: 'bg-blue-700 hover:bg-blue-800 bi bi-box-arrow-up-right'
    },
    KF_Invoices: {
        title: 'KF Invoices',
        description: 'View KF Invoices',
        link: 'https://app.kashflow.com/#invoices',
        department: ['finance'],
        buttonClass: 'bg-blue-700 hover:bg-blue-800 bi bi-box-arrow-up-right'
    },
    KF_Projects: {
        title: 'KF Projects',
        description: 'View KF Projects',
        link: 'https://app.kashflow.com/projects.asp',
        department: ['finance'],
        buttonClass: 'bg-blue-700 hover:bg-blue-800 bi bi-box-arrow-up-right'
    },
    KF_Quotes: {
        title: 'KF Quotes',
        description: 'View KF Quotes',
        link: 'https://app.kashflow.com/#quotes',
        department: ['finance'],
        buttonClass: 'bg-blue-700 hover:bg-blue-800 bi bi-box-arrow-up-right'
    },
    KF_Receipts: {
        title: 'KF Receipts',
        description: 'View KF Receipts',
        link: 'https://app.kashflow.com/#receipts',
        department: ['finance'],
        buttonClass: 'bg-blue-700 hover:bg-blue-800 bi bi-box-arrow-up-right'
    },
    KF_Suppliers: {
        title: 'KF Suppliers',
        description: 'View KF Suppliers',
        link: 'https://app.kashflow.com/#suppliers',
        department: ['finance'],
        buttonClass: 'bg-blue-700 hover:bg-blue-800 bi bi-box-arrow-up-right'
    },
    */
    // ── Documents (Paperless OCR + company docs) ──────────────────────
    // Keyed `OcrDocument` so it keeps that model's icon and "unlinked" count
    // badge (dashboardCountService). It opens the list filtered to exactly the
    // documents the badge counts, rather than the dead generic `/paperless` list.
    OcrDocument: {
        title: 'OCR Documents',
        description: 'Manage OCR documents imported from Paperless-ngx.',
        link: '/paperless/ocr?unlinked=1',
        department: ['documents'],
        buttonClass: 'bg-green-700 hover:bg-green-800'
    },
    // Paperless migration: the work queues (H4) and the pre-cutover shadow report (H8)
    DocumentQueues: {
        title: 'Document Queues',
        description: 'Invoices waiting for data entry or to go to KashFlow, and supplier statements to review.',
        link: '/paperless/queues',
        department: ['documents'],
        buttonClass: 'bg-green-700 hover:bg-green-800'
    },
    KashflowCheck: {
        title: 'KashFlow Check',
        description: "Purchases in KashFlow that don't come to the invoice they were sent from.",
        link: '/paperless/kashflow-check',
        department: ['documents'],
        buttonClass: 'bg-green-700 hover:bg-green-800'
    },
    ShadowReport: {
        title: 'Shadow Report',
        description: 'What hcs-app would send against what Paperless sent, before the notification cutover.',
        link: '/paperless/shadow-report',
        department: ['documents'],
        buttonClass: 'bg-green-700 hover:bg-green-800'
    },
    Paperlessngx: {
        title: 'Document Management',
        get description() { return `Manage OCR documents imported from ${paperlessUiBase() || 'Paperless'}.`; },
        link: '/paperless/ocr',
        department: ['documents'],
        buttonClass: 'bg-green-700 hover:bg-green-800'
    },
    ExternalPaperlessngx: {
        title: 'External Document Management',
        description: 'Access the external purchase invoice document management system.',
        get link() { return paperlessUiBase(); },
        department: ['documents'],
        buttonClass: 'bg-blue-700 hover:bg-blue-800 bi bi-box-arrow-up-right'
    },
    CompanyDocs: {
        title: 'Letterhead & Policies',
        description: 'Manage the company letterhead and internal policy documents.',
        link: '/company-docs',
        department: ['documents'],
        buttonClass: 'bg-green-700 hover:bg-green-800'
    },

    // ── Website ───────────────────────────────────────────────────────
    WebsiteCaseStudies: {
        title: 'Case Studies',
        get description() { return `Project stories published at ${org.websiteHost()}/studies.`; },
        link: '/website/case-studies',
        department: ['website'],
        buttonClass: 'bg-green-700 hover:bg-green-800'
    },
    WebsitePosts: {
        title: 'Blog Posts',
        get description() { return `News and updates published at ${org.websiteHost()}/blog.`; },
        link: '/website/posts',
        department: ['website'],
        buttonClass: 'bg-green-700 hover:bg-green-800'
    },
    WebsiteServices: {
        title: 'Services',
        get description() { return `The service cards on ${org.websiteHost()}/services.`; },
        link: '/website/services',
        department: ['website'],
        buttonClass: 'bg-green-700 hover:bg-green-800'
    },
    WebsiteAccreditations: {
        title: 'Accreditations',
        description: 'Accreditation logos and registration details.',
        link: '/website/accreditations',
        department: ['website'],
        buttonClass: 'bg-green-700 hover:bg-green-800'
    },
    WebsiteMedia: {
        title: 'Media Library',
        description: 'Photographs used across the public website.',
        link: '/website/media',
        department: ['website'],
        // Green (in-app): blue is reserved for external links (which also carry the
        // box-arrow icon). The Media Library is an internal editor, so it was the
        // odd one out among the internal tiles.
        buttonClass: 'bg-green-700 hover:bg-green-800'
    },
    WebsiteSettings: {
        title: 'Site Settings',
        description: 'Company details, contact information and SEO defaults.',
        link: '/website/settings',
        department: ['website'],
        buttonClass: 'bg-gray-700 hover:bg-gray-800'
    },

    // ── Management ────────────────────────────────────────────────────
    ExternalOneDrive: {
        title: 'Microsoft OneDrive',
        description: 'Access OneDrive for document storage and management.',
        get link() { return String(process.env.ONEDRIVE_URL || '').trim(); },
        department: ['management'],
        buttonClass: 'bg-blue-700 hover:bg-blue-800 bi bi-box-arrow-up-right'
    },

    // ── Maintenance ───────────────────────────────────────────────────
    // FleetManagement ("Fleet Overview") tile removed: overviews live on the
    // home dashboard, not inside departments.

    // ── Human Resources ───────────────────────────────────────────────
    // HolidayManagement ("Holiday Overview") tile removed: overviews live on the
    // home dashboard, not inside departments.
    // HolidayRequests custom tile removed: it duplicated the model-driven tile for
    // the `holidayRequest` list (same destination, same departments), so every HR
    // and Management page showed "Holiday Requests" twice. The curated description
    // now lives on listConfig.holidayRequest.description.manage.
};

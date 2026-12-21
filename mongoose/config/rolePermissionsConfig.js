/**
 * Role-Based Access Control (RBAC) configuration.
 *
 * Single source of truth for what each role can access.
 * Used by authService middleware, route files, controllers, templates.
 *
 * Roles: none | admin | accountant | employee | subcontractor | client | hmrc
 *        | auditor (external, read-only)
 *
 * Job roles (director, contractsManager, ...) are defined as permission-group
 * grants in accessGroupsConfig.js and compiled into the same tables below --
 * see compileJobRoles(). A user holds one primary `role` plus any number of
 * job roles in `roles[]`; every helper here accepts either a single role or
 * an array (use rolesOf(user)), and grants are the union.
 */

import departmentsConfig from './departmentsConfig.js';
import accessGroups from './accessGroupsConfig.js';
// Optional modules a company has switched off (modulesConfig). Checked first in
// every access function below, admins included: an off module is off for all.
import modules from '../../services/moduleService.js';
import staffologyMode from '../../services/staffologyModeService.js';

// ── Departments each role may access ──────────────────────────────────
// Derived from departmentsConfig roles: ['public'] departments go to every
// role except 'none' (unassigned users keep an empty nav).
// 'auditor' is an external, read-only role: an outside accountant who may look
// at the reconciliation but change nothing. It has no roleModelAccess entry at
// all — that absence is what keeps it off every generic CRUD route — and the
// only routes it can reach are the GET-only ones in accountantRoutes.js.
const ALL_ROLES = ['admin', 'accountant', 'employee', 'subcontractor', 'client', 'hmrc', 'auditor'];
const roleDepartments = { none: [] };
for (const role of ALL_ROLES) roleDepartments[role] = [];
for (const [slug, dept] of Object.entries(departmentsConfig)) {
  const roles = dept.roles.includes('public') ? ALL_ROLES : dept.roles;
  for (const role of roles) {
    if (roleDepartments[role]) roleDepartments[role].push(slug);
  }
}

// ── CRUD permissions per model per role ───────────────────────────────
// Operations: c = create, r = read, u = update, d = delete, l = list
// 'own' suffix means scoped to the user's linked entity (e.g. 'r:own')
const roleModelAccess = {
  none: {
    // No model access — awaiting role assignment by admin.
  },

  admin: {
    // Admin has unrestricted access — handled as a bypass in middleware.
    // Listed here for documentation only.
    _wildcard: 'crudl',
  },

  accountant: {
    // Unscoped, not ':own' — running payroll means reading everyone's
    // attendance for the period. The weekly controller already treated
    // accountant as payroll-privileged when deciding whether to strip pay
    // figures; only the route guard had never been updated to let them in.
    attendance:         'r,l',
    invoice:            'r,l',
    purchase:           'r,l',    // listed as "supplier" receipts in KashFlow
    supplier:           'r,l',
    customer:           'r,l',
    project:            'r,l',
    quote:              'r,l',
    nominal:            'r,l',
    note:               'r,l',
    // KashFlow reference collections mirrored by hcs-sync. Read-only
    // everywhere — the write ops are denied in listControllerConfig, so 'r,l'
    // is the whole grant. Without these the finance dashboard filters the
    // tiles out for accountants (getDashboardModels checks canAccess) and the
    // pages exist for admins only.
    journal:               'r,l',
    vatReturn:             'r,l',
    accountingPeriod:      'r,l',
    country:               'r,l',
    currency:              'r,l',
    quoteCategory:         'r,l',
    purchaseOrderCategory: 'r,l',
    paymentMethod:         'r,l',
    vehicleDeployment:  'c,r,u,l',
    assignment:         'c,r,u,l',
    // Bank reconciliation. The KashFlow-synced collections are read-only
    // everywhere; matches and sign-offs are created through /bank, which has
    // its own validation, not through the generic CRUD routes.
    bankAccount:        'r,l',
    bankTransaction:    'r,l',
    bankReconciliation: 'r,l',
    bankMatch:          'r,l',
    bankSignOff:        'r,l',
    bankRule:           'r,l',
    statementImport:    'r,l',
    statementLine:      'r,l',
  },

  employee: {
    attendance:       'r:own,l:own,c:own',
    employee:         'r:own',
    employeeHoliday:  'r:own,l:own',
    holidayRequest:   'c:own,r:own,l:own',
    vehicle:          'r:own,l:own',
    vehicleFuelLog:   'r:own,l:own',
    vehicleMileageLog:'r:own,l:own',
    trainingRecord:   'r:own,l:own',
    induction:        'r:own,l:own',
    ramsBriefing:     'r:own,l:own',
    absenceRecord:    'r:own,l:own',
    familyLeave:      'r:own,l:own',
    employeeReview:   'r:own,l:own',
    healthSurveillance:'r:own,l:own',
  },

  subcontractor: {
    attendance:       'r:own,l:own,c:own',
    supplier:         'r:own',
    purchase:         'r:own,l:own',
    vehicle:          'r:own,l:own',
    vehicleFuelLog:   'r:own,l:own',
    vehicleMileageLog:'r:own,l:own',
    trainingRecord:   'r:own,l:own',
    induction:        'r:own,l:own',
    ramsBriefing:     'r:own,l:own',
  },

  client: {
    customer: 'r:own',
    invoice:  'r:own,l:own',
    quote:    'r:own,l:own',
    project:  'r:own,l:own',
  },

  hmrc: {
    supplier: 'r,l',  // subcontractor verification data
  },
};

// ── Ownership field map ──────────────────────────────────────────────
// Maps role → the User model field that links to the entity,
// and model → the document field that identifies the owner.
const ownershipFields = {
  employee: {
    userField: 'employeeId',        // req.user.employeeId
    modelFields: {
      attendance:        'employeeId',
      employee:          '_id',
      employeeHoliday:   'employeeId',
      holidayRequest:    'employeeId',
      vehicle:           'employeeId',
      vehicleFuelLog:    'employeeId',
      vehicleMileageLog: 'employeeId',
      trainingRecord:    'employeeId',
      induction:         'employeeId',
      ramsBriefing:      'employeeId',
      absenceRecord:     'employeeId',
      familyLeave:       'employeeId',
      employeeReview:    'employeeId',
      healthSurveillance:'employeeId',
    },
  },
  subcontractor: {
    userField: 'subcontractorId',   // req.user.subcontractorId
    modelFields: {
      attendance:        'subcontractorId',
      supplier:          '_id',
      purchase:          'SupplierId',
      vehicle:           'subcontractorId',
      vehicleFuelLog:    'subcontractorId',
      vehicleMileageLog: 'subcontractorId',
      trainingRecord:    'subcontractorId',
      induction:         'subcontractorId',
      ramsBriefing:      'subcontractorId',
    },
  },
  client: {
    userField: 'clientId',          // req.user.clientId
    modelFields: {
      customer: '_id',
      invoice:  'CustomerId',
      quote:    'CustomerId',
      project:  'CustomerCode',
    },
  },
};

// ── Custom route access (non-CRUD routes) ────────────────────────────
// Maps route pattern → allowed roles.
const routeAccess = {
  // Attendance views
  // 'accountant' reads these for payroll: Payroll is a periodic run, and the
  // attendance for the period is its input. Everyone else here is scoped to
  // their own records in the controller; the accountant is not, deliberately.
  '/daily':               ['admin', 'accountant', 'employee', 'subcontractor'],
  '/weekly':              ['admin', 'accountant', 'employee', 'subcontractor'],
  '/attendance/person':   ['admin', 'accountant', 'employee', 'subcontractor'],
  '/weekly-flow':         ['admin', 'accountant'],
  '/weekly-sheet':        ['admin', 'accountant'], // same as /weekly-flow
  '/job-register':        ['admin', 'accountant'], // Job Register (Commercial; accountant reads)
  '/attendance/submit':   ['employee', 'subcontractor'],
  // The approval actions. Without their own entries the '/attendance'
  // dashboard entry (employee, subcontractor) covered them by prefix and
  // refused a Site Manager whom their ensureGroup guard lets in. Job roles
  // reach them through Site Ops approve (accessGroupsConfig).
  '/attendance/:uuid/approve':      ['admin'],
  '/attendance/:uuid/reject':       ['admin'],
  '/attendance/:uuid/not-attended': ['admin'],
  '/attendance/bulk-approve':       ['admin'],
  '/attendance/approve-selected':   ['admin'],
  '/attendance/approve-all':        ['admin'],

  // CIS
  '/CIS/Dashboard':       ['admin', 'accountant', 'hmrc'],
  '/CIS/returns':         ['admin', 'accountant', 'hmrc', 'subcontractor'],

  // Bank reconciliation.
  //
  // matchRoutePattern matches by path prefix, so '/bank' alone covers the
  // whole module.
  //
  // The two admin-only actions — reversing a confirmation, and reopening a
  // signed period, both of which undo something a reviewer put their name to —
  // are enforced by the adminGuard on those routes in bankRoutes.js.
  '/bank':                ['admin', 'accountant'],

  // Bulk supplier payments. Same longest-prefix rule and same finance audience
  // as '/bank': the one '/payments' entry covers the whole module. The confirm
  // step writes real payments to KashFlow — see the strict limiter in
  // paymentRoutes.js.
  '/payments':            ['admin', 'accountant'],

  // Website content editor. Same longest-prefix rule as '/bank': one entry
  // covers the whole module.
  //
  // The public content API is NOT listed here on purpose. routeAccess is only
  // consulted for a request that already has req.user, and that API is read by
  // hcs-web with a bearer token and no session at all — an entry here would
  // govern nothing. Its guard is the token check in webApiRoutes.js.
  '/website':             ['admin'],

  // Read-only accountant portal. Same longest-prefix rule as '/bank' above, so
  // this one entry covers the whole surface.
  //
  // 'auditor' appears here and nowhere else. Note this does NOT give it '/bank':
  // that pattern is longer and more specific, so a request to /bank matches
  // '/bank' and is refused. The write half of the module stays unreachable by
  // routing, not merely by hidden buttons.
  '/accountant':          ['admin', 'accountant', 'auditor'],

  // Overview (analytics) pages.
  //
  // These were guarded only by ensureRole* in overviewRoutes.js and had no
  // entry here at all, which made routeAccess incomplete as a registry — and
  // dashboard tiles pointing at them could not be role-filtered, because
  // matchRoutePattern returned nothing to filter on.
  //
  // Every line below mirrors the guard already on the route, so nothing gains
  // or loses access; the point is that the fact is now written down where the
  // rest of the app can read it. '/overview' is deliberately NOT a blanket
  // entry: '/overview/finance' and '/overview/payroll' are wider than the
  // rest, and longest-prefix matching would hide that.
  '/overview/admin':          ['admin'],
  '/admin/overviews':         ['admin'],
  '/admin/job-roles':         ['admin'],
  '/admin/data-check':        ['admin'],
  '/overview/assignment':     ['admin'],
  '/overview/attendance':     ['admin'],
  '/overview/site':       ['admin'],
  '/overview/customer':       ['admin', 'accountant'],
  '/overview/documents':      ['admin'],
  '/overview/employee':       ['admin'],
  '/overview/finance':        ['admin', 'accountant'],
  '/overview/fleet':          ['admin'],
  '/overview/holiday':        ['admin'],
  '/overview/human':          ['admin'],
  '/overview/invoice':        ['admin', 'accountant'],
  '/overview/payroll':        ['admin', 'accountant'],
  '/overview/payrollRun':     ['admin', 'accountant'],
  '/overview/payrollSubmission': ['admin', 'accountant'],
  '/overview/policies':       ['admin'],
  '/overview/policyDocument': ['admin'],
  '/overview/project':        ['admin'],
  '/overview/purchase':       ['admin', 'accountant'],
  '/overview/quote':          ['admin', 'accountant'],
  '/overview/projects':       ['admin'],
  '/overview/subcontractors': ['admin', 'accountant', 'hmrc'],
  '/overview/subcontractor':  ['admin', 'accountant', 'hmrc'],
  '/overview/cisReturn':      ['admin', 'accountant', 'hmrc'], // same as /CIS/Dashboard
  '/overview/supplier':       ['admin', 'accountant'],
  '/overview/task':           ['admin'],
  '/overview/user':           ['admin'],
  '/overview/vehicle':        ['admin'],
  '/overview/vehicleFuelLog': ['admin'],
  '/overview/vehicleMileageLog': ['admin'],
  '/overview/weekly':         ['admin', 'accountant'], // same as /weekly-flow
  '/overview/vehicleService': ['admin'],
  '/overview/healthSafety':   ['admin'],
  '/health-safety/standards': ['admin'],
  '/overview/trainingRecord': ['admin'],
  '/overview/induction':      ['admin'],
  '/inductions/record':       ['admin'],
  '/overview/rams':           ['admin'],
  '/overview/ramsTask':       ['admin'],
  '/overview/ramsBriefing':   ['admin'],
  '/rams/brief':              ['admin'],
  '/rams/build':              ['admin'],
  '/site-day':                ['admin'],
  '/site-day/brief':          ['admin'],
  '/inspect':             ['admin'],
  '/toolbox-talks':       ['admin'],
  '/cards':               ['admin'],
  '/accidents':               ['admin'],
  '/overview/accidentReport': ['admin'],
  '/overview/healthSurveillance': ['admin'],
  '/overview/absenceRecord':  ['admin'],
  '/overview/familyLeave':    ['admin'],
  '/overview/hrCase':         ['admin'],
  '/overview/employeeReview': ['admin'],
  '/overview/employeeChecklist': ['admin'],

  // Subcontractor administration
  '/subcontractor/assign':['admin'],
  '/supplier/change':     ['admin'],

  // Submission changes
  '/receipts/change-submission': ['admin'],
  '/purchase/change':            ['admin'],

  // Department dashboards — generated from departmentsConfig
  ...Object.fromEntries(
    Object.entries(departmentsConfig)
      .filter(([, dept]) => dept.hasDashboard !== false)
      .map(([slug, dept]) => [
        dept.path || `/${slug}`,
        dept.roles.includes('public') ? '*' : dept.roles,
      ]),
  ),
  '/payroll/dashboard':   ['admin', 'accountant'],
  // Mirror the guards in payrollRoutes.js so the overviews can tell who may see runs and submissions
  '/payroll/runs':        ['admin', 'accountant'],
  '/payroll/submissions': ['admin', 'accountant'],
  '/payroll/staffology':  ['admin', 'accountant'],
  '/payroll/staffology/employees': ['admin', 'accountant'],
  '/payroll/staffology/payslip/:entryUuid': ['admin', 'accountant'],
  // My pay (Staffology mode only): anyone signed in; the page itself shows only
  // the user's own pay, through their linked employee.
  '/my-pay':              '*',
  '/my-pay/:entryUuid/payslip': '*',
  // My RAMS (worker sign-off): anyone signed in; only their own briefings.
  '/my-rams':             '*',
  '/my-rams/:uuid':       '*',
  // Legacy dashboard URLs that now redirect (kashflow → finance,
  // paperless dashboard → documents; /paperless/* OCR routes listed below)
  '/kashflow':            ['admin', 'accountant'],
  '/paperless':           ['admin'],

  // Settings / profile (all authenticated users)
  '/user/profile':        '*',
  '/user/account':        '*',
  '/user/2fa':            '*',
  '/user/logout':         '*',

  // Holiday dismiss (all authenticated users)
  '/holiday/dismiss':     '*',

  // GDPR requests
  '/gdpr/requests':       '*',
  '/admin/gdpr/requests': ['admin'],

  // Logs
  '/logs':                ['admin'],

  // Background jobs dashboard
  '/admin/jobs':          ['admin'],

  // Upcoming system tasks (what the compliance jobs would do)
  '/tasks/upcoming':      ['admin'],

  // Saved views: sharing a view with the company (savedViewService.canShare).
  // Not a page of its own: the permission the save and manage forms check.
  '/views/share':         ['admin'],

  // Maintenance mode controls
  '/admin/maintenance':   ['admin'],

  // Licence (what it covers, check-in, paste a key)
  '/admin/licence':       ['admin'],

  // Security audit trail
  '/admin/security-events': ['admin'],
  '/audit':                 ['admin'],

  // Files
  '/files':               ['admin'],

  // External connection settings
  '/admin/connections': ['admin'],
  '/admin/config': ['admin'],

  // Email & notifications admin dashboard
  '/admin/emails': ['admin'],

  // Personal notification settings (all authenticated users)
  '/user/account/settings/notifications': '*',
  // In-app notifications (each person sees only their own)
  '/notifications': '*',

  // Internal API reference
  '/help/api': ['admin'],

  // Paperless OCR
  '/paperless/ocr':                    ['admin'],
  '/paperless/ocr/:paperlessId':       ['admin'],
  '/paperless/ocr/:paperlessId/draft': ['admin'],
  '/paperless/ocr/:paperlessId/send':  ['admin'],
  '/paperless/ocr/:paperlessId/ingest':['admin'],
  '/paperless/ocr/:paperlessId/unlink':['admin'],
  '/paperless/ocr/:paperlessId/kashflow-update': ['admin'],
  '/paperless/suppliers':              ['admin'],
  '/paperless/ingest':                 ['admin'],
  '/paperless/ingest/trigger':         ['admin'],
  '/paperless/ocr/:paperlessId/entry':       ['admin'],
  '/paperless/ocr/:paperlessId/credit-note': ['admin'],
  '/paperless/ocr/:paperlessId/not-for-kashflow': ['admin'],
  '/paperless/ocr/:paperlessId/reopen':      ['admin'],
  '/paperless/ocr/:paperlessId/resend-invoice': ['admin'],
  '/paperless/ocr/:paperlessId/reviewed':    ['admin'],
  '/paperless/ocr/:paperlessId/type':        ['admin'],
  '/paperless/ocr/:paperlessId/supplier':    ['admin'],
  '/paperless/ocr/:paperlessId/type-confirmed': ['admin'],
  '/paperless/ocr/:paperlessId/file':        ['admin'],
  '/paperless/ocr/:paperlessId/insights':        ['admin'],
  '/paperless/ocr/:paperlessId/read':            ['admin'],
  '/paperless/ocr/:paperlessId/reprocess':       ['admin'],
  '/paperless/ocr/:paperlessId/reading-fixture': ['admin'],
  '/paperless/reading':                          ['admin'],
  '/paperless/reading/supplier/:correspondentId':        ['admin'],
  '/paperless/reading/supplier/:correspondentId/teach':  ['admin'],
  '/paperless/reading/supplier/:correspondentId/forget': ['admin'],
  '/paperless/reading/supplier/:correspondentId/labels': ['admin'],
  '/paperless/reading/supplier/:correspondentId/due-terms': ['admin'],
  '/paperless/shadow-report':          ['admin'],
  '/paperless/kashflow-check':         ['admin'],
  '/paperless/mail-rules':             ['admin'],
  '/paperless/queues':                 ['admin'],
  '/paperless/queues/:queue':          ['admin'],

  // Company Documents (letterhead + policies)
  '/company-docs':                                  ['admin'],
  '/company-docs/letterhead':                       ['admin'],
  '/company-docs/policies':                         ['admin'],
  '/company-docs/policies/create':                  ['admin'],
  '/company-docs/policies/:uuid/edit':              ['admin'],
  '/company-docs/policies/:uuid/print':             ['admin'],
};

// ── Job roles: compiled from permission groups ───────────────────────
// Every job role in accessGroupsConfig becomes ordinary entries in
// roleDepartments, roleModelAccess and routeAccess, so nothing downstream
// needs to know groups exist. Route lists are copied before a job role is
// added, so departmentsConfig's own `roles` arrays are never mutated.
function compileJobRoles() {
  const { groups, jobRoles, LEVEL_OPS, READ_ONLY_MODELS, levelsUpTo } = accessGroups;
  // A turned-off job role compiles to nothing.
  const active = Object.entries(jobRoles).filter(([slug]) => accessGroups.isJobRoleAvailable(slug));
  const routeKeys = Object.keys(routeAccess);
  const expandRoute = (key) => (key.endsWith('*')
    ? routeKeys.filter((k) => k.startsWith(key.slice(0, -1)))
    : routeKeys.filter((k) => k === key));
  const grantRoute = (key, slug) => {
    const current = routeAccess[key];
    if (current === '*' || !Array.isArray(current)) return;
    if (!current.includes(slug)) routeAccess[key] = [...current, slug];
  };

  // A 'flag' role compiles twice: without its values grants, and as
  // `<slug>+values` with them (see accessGroupsConfig VALUES_SUFFIX).
  const compiled = [];
  for (const [slug, def] of active) {
    if (roleModelAccess[slug] || ownershipFields[slug]) {
      throw new Error(`Job role "${slug}" collides with a hand-written role`);
    }
    if (!['always', 'never', 'flag'].includes(def.values)) {
      throw new Error(`Job role "${slug}" needs values: 'always' | 'never' | 'flag'`);
    }
    compiled.push([slug, def.values === 'always' ? def.grants : def.grants.filter((g) => !g.values)]);
    if (def.values === 'flag') compiled.push([slug + accessGroups.VALUES_SUFFIX, def.grants]);
  }

  const { PROJECT_SCOPE_FIELDS, PROJECT_SCOPE_MAX_LEVEL, PROJECT_SCOPE_ROUTES } = accessGroups;
  for (const [slug, grants] of compiled) {
    const departments = new Set();
    const modelOps = {};   // model -> Map(op -> '' (all records) | 'project')

    for (const grant of grants) {
      const scope = grant.scope || 'all';
      const group = groups[grant.group];
      if (!group) throw new Error(`Job role "${slug}" grants unknown group "${grant.group}"`);
      const levels = levelsUpTo(grant.level);
      if (!levels.length) throw new Error(`Job role "${slug}" grants unknown level "${grant.level}"`);

      if (scope === 'project') {
        // Read and list only, on models that can be limited to a site, and
        // only the routes whose data is scoped per record (see
        // accessGroupsConfig PROJECT_SCOPE_*). No department dashboards.
        const viewLevels = levelsUpTo(PROJECT_SCOPE_MAX_LEVEL).filter((l) => levels.includes(l));
        const ops = LEVEL_OPS[viewLevels[viewLevels.length - 1]] || [];
        for (const model of group.models) {
          if (!PROJECT_SCOPE_FIELDS[model]) continue;
          const m = modelOps[model] || (modelOps[model] = new Map());
          for (const op of ops) if (!m.has(op)) m.set(op, 'project');
        }
        for (const level of levels) {
          for (const key of (group.routes && group.routes[level]) || []) {
            for (const matched of expandRoute(key)) {
              if (PROJECT_SCOPE_ROUTES.has(matched)) grantRoute(matched, slug);
            }
          }
        }
        continue;
      }

      for (const d of group.departments) departments.add(d);
      // approveModels hold health or conduct records: they open only from
      // approve up, never at view/edit or on a project scope.
      const approveUp = levelsUpTo(grant.level).includes('approve');
      for (const model of [...group.models, ...(approveUp ? (group.approveModels || []) : [])]) {
        const ops = READ_ONLY_MODELS.has(model) ? LEVEL_OPS.view : LEVEL_OPS[grant.level];
        const m = modelOps[model] || (modelOps[model] = new Map());
        for (const op of ops) m.set(op, ''); // all records beats project
      }
      for (const level of levels) {
        for (const key of (group.routes && group.routes[level]) || []) {
          for (const matched of expandRoute(key)) grantRoute(matched, slug);
        }
      }
    }

    // Department dashboards ('public' ones come with every role).
    for (const [deptSlug, dept] of Object.entries(departmentsConfig)) {
      if (dept.roles.includes('public')) departments.add(deptSlug);
    }
    roleDepartments[slug] = Object.keys(departmentsConfig).filter((d) => departments.has(d));
    for (const d of roleDepartments[slug]) {
      const dept = departmentsConfig[d];
      if (dept.hasDashboard !== false && !dept.roles.includes('public')) grantRoute(dept.path || `/${d}`, slug);
    }

    const order = ['c', 'r', 'u', 'd', 'l'];
    roleModelAccess[slug] = Object.fromEntries(
      Object.entries(modelOps).map(([m, ops]) => [m, order
        .filter((o) => ops.has(o))
        .map((o) => (ops.get(o) ? `${o}:${ops.get(o)}` : o))
        .join(',')]),
    );
  }
}
// The hand-written tables as they stand before any job role is compiled in,
// so recompileJobRoles() can start again from them.
const BASE_ROUTE_ACCESS = Object.fromEntries(Object.entries(routeAccess)
  .map(([k, v]) => [k, Array.isArray(v) ? [...v] : v]));
const BASE_DEPARTMENT_ROLES = new Set(Object.keys(roleDepartments));
const BASE_MODEL_ROLES = new Set(Object.keys(roleModelAccess));

compileJobRoles();

const JOB_ROLES = new Set(accessGroups.JOB_ROLE_SLUGS.filter(accessGroups.isJobRoleAvailable));

/**
 * Rebuild every job role's entries after accessGroups.applyJobRoleOverrides()
 * (the role editor, phase 4). The tables are reset in place to their
 * hand-written state and compiled again, so every module holding them sees
 * the change on its next request. Throws if a definition doesn't compile;
 * the caller puts the previous definitions back and calls this again.
 */
function recompileJobRoles() {
  for (const k of Object.keys(roleDepartments)) if (!BASE_DEPARTMENT_ROLES.has(k)) delete roleDepartments[k];
  for (const k of Object.keys(roleModelAccess)) if (!BASE_MODEL_ROLES.has(k)) delete roleModelAccess[k];
  for (const [k, v] of Object.entries(BASE_ROUTE_ACCESS)) routeAccess[k] = Array.isArray(v) ? [...v] : v;
  compileJobRoles();
  JOB_ROLES.clear();
  for (const slug of accessGroups.JOB_ROLE_SLUGS.filter(accessGroups.isJobRoleAvailable)) JOB_ROLES.add(slug);
}

/**
 * Every role a user holds, as compiled role names: the primary `role` plus
 * any available job roles in `roles[]`. Anything in `roles[]` that is not an
 * available job role (including a legacy role such as 'admin') is ignored, so
 * the secondary list can never be used to grant a primary role.
 *
 * A 'flag' job role (Site Manager, Supervisor) resolves to `<slug>+values`
 * when the user's canSeeValues is ticked, so its money-bearing grants apply.
 * @param {Object} user  req.user
 * @returns {string[]}
 */
function rolesOf(user) {
  if (!user) return [];
  const primary = user.role || 'none';
  const extra = (Array.isArray(user.roles) ? user.roles : [])
    .filter((r) => JOB_ROLES.has(r))
    .map((r) => (accessGroups.jobRoles[r].values === 'flag' && user.canSeeValues === true
      ? r + accessGroups.VALUES_SUFFIX
      : r));
  return [...new Set([primary, ...extra])];
}

/** The job roles (not the primary role) a user holds, as compiled names. */
function jobRolesOf(user) {
  return rolesOf(user).filter((r) => JOB_ROLES.has(accessGroups.baseRole(r)));
}

/**
 * May this user see money: pay and day rates, costs, purchase and project
 * values? Admin and accountant always; a job role by its `values` rule; a
 * 'flag' role (Site Manager, Supervisor) only when canSeeValues is ticked.
 *
 * Phase 2 moves the checks that hide pay figures onto this, in place of
 * comparing the role to 'admin' / 'accountant'.
 * @param {Object} user  req.user
 * @returns {boolean}
 */
function canSeeValues(user) {
  if (!user) return false;
  if (user.role === 'admin' || user.role === 'accountant') return true;
  return jobRolesOf(user).some((r) => r.endsWith(accessGroups.VALUES_SUFFIX)
    || accessGroups.jobRoles[accessGroups.baseRole(r)]?.values === 'always');
}

/**
 * Does this user hold `group` at `level` or above, through a job role?
 * Admin always does. Legacy roles (accountant, employee, ...) hold no groups:
 * a caller that also wants them names them itself, e.g.
 * ensureGroup('siteOps', 'approve', 'admin').
 *
 * A 'project'-scoped grant counts only with { project: true } (the caller
 * checks each record against the viewer's sites), and a values grant only
 * counts where the role sees values.
 * @param {Object} user   req.user
 * @param {string} group  key in accessGroupsConfig.groups
 * @param {string} level  'view' | 'edit' | 'approve' | 'manage'
 * @returns {boolean}
 */
function hasGroup(user, group, level, { project = false } = {}) {
  if (!accessGroups.groups[group]) throw new Error(`Unknown permission group "${group}"`);
  const need = accessGroups.LEVELS.indexOf(level);
  if (need < 0) throw new Error(`Unknown permission level "${level}"`);
  if (!user) return false;
  if (user.role === 'admin') return true;
  // A project-scoped grant counts only where the caller checks each record
  // against the viewer's sites ({ project: true }); then at its full level.
  return jobRolesOf(user).some((compiled) => {
    const def = accessGroups.jobRoles[accessGroups.baseRole(compiled)];
    if (!def) return false;
    const seesValues = def.values === 'always' || compiled.endsWith(accessGroups.VALUES_SUFFIX);
    return def.grants.some((g) => {
      if (g.group !== group || !(seesValues || !g.values)) return false;
      const scope = g.scope || 'all';
      if (scope === 'project') {
        return project && accessGroups.LEVELS.indexOf(g.level) >= need;
      }
      return accessGroups.LEVELS.indexOf(g.level) >= need;
    });
  });
}

/**
 * Model access across several roles, for display: { model: 'c,r:own,...' }.
 * Where two roles grant the same operation, the unscoped grant wins over
 * ':own'. Admin's '_wildcard' passes through as-is.
 * @param {string|string[]} roleOrRoles
 * @returns {Object<string,string>}
 */
function mergedModelAccess(roleOrRoles) {
  const byModel = {};
  for (const r of toRoles(roleOrRoles)) {
    for (const [model, perms] of Object.entries(roleModelAccess[r] || {})) {
      const ops = byModel[model] || (byModel[model] = new Map());
      for (const { op, scope } of parsePerms(perms)) {
        if (!ops.has(op) || scope !== 'own') ops.set(op, scope);
      }
    }
  }
  return Object.fromEntries(Object.entries(byModel).map(([model, ops]) => [
    model,
    [...ops].map(([op, scope]) => (scope ? `${op}:${scope}` : op)).join(','),
  ]));
}

/** Normalise a role-or-roles argument to an array. */
function toRoles(roleOrRoles) {
  if (Array.isArray(roleOrRoles)) return roleOrRoles.filter(Boolean);
  return roleOrRoles ? [roleOrRoles] : [];
}

// ── Helpers ──────────────────────────────────────────────────────────

/**
 * Parse a permission string like 'r:own,l:own,c' into entries.
 * @param {string} perms
 * @returns {{ op: string, scope: string|undefined }[]}
 */
function parsePerms(perms) {
  if (!perms) return [];
  return perms.split(',').map(e => {
    const [op, scope] = e.trim().split(':');
    return { op, scope };
  });
}

/**
 * Return the departments a role can access, merged with any custom
 * per-user departments.
 * @param {string} role
 * @param {Object} [customPerms]  user.customPermissions
 * @returns {string[]}
 */
function getDepartmentsForRole(role, customPerms) {
  const roles = toRoles(role);
  const base = roles.length === 1
    ? (roleDepartments[roles[0]] || [])
    : [...new Set(roles.flatMap((r) => roleDepartments[r] || []))];
  const extra = customPerms?.departments || [];
  const all = extra.length ? [...new Set([...base, ...extra])] : base;
  return all.filter((d) => modules.isDepartmentEnabled(d));
}

/**
 * Check whether a role (+ optional custom permissions) may perform an
 * operation on a model.
 * @param {string}  role
 * @param {string}  model
 * @param {string}  operation  one of 'c','r','u','d','l'
 * @param {Object}  [customPerms]  user.customPermissions
 * @returns {{ allowed: boolean, ownOnly: boolean }}
 */
function canAccess(role, model, operation, customPerms) {
  if (!modules.isModelEnabled(model)) return { allowed: false, ownOnly: false };
  if (staffologyMode.hidesModel(model)) return { allowed: false, ownOnly: false };
  const roles = toRoles(role);
  if (roles.includes('admin')) return { allowed: true, ownOnly: false };

  // 1) Role-level access, across every role held. Any unscoped grant wins;
  //    otherwise remember the first role that grants it own-scoped, so the
  //    caller can build that role's ownership filter, and whether any role
  //    grants it project-scoped (the user's sites; dataScopingService).
  let ownRole = null;
  let projectScoped = false;
  for (const r of roles) {
    const perms = roleModelAccess[r] && roleModelAccess[r][model];
    if (!perms) continue;
    for (const { op, scope } of parsePerms(perms)) {
      if (op !== operation) continue;
      if (!scope) return { allowed: true, ownOnly: false };
      if (scope === 'project') projectScoped = true;
      else if (!ownRole) ownRole = r;
    }
  }
  // A scoped role grant is returned before custom grants are looked at, as
  // it always has been. `ownOnly` means "limited", own records and/or sites.
  if (ownRole || projectScoped) {
    const out = { allowed: true, ownOnly: true };
    if (ownRole) out.ownRole = ownRole;
    if (projectScoped) out.projectScoped = true;
    return out;
  }

  // 2) Check user-level custom permissions (always additive)
  if (customPerms?.models) {
    const customModelPerms = customPerms.models instanceof Map
      ? customPerms.models.get(model)
      : customPerms.models[model];
    if (customModelPerms) {
      for (const { op } of parsePerms(customModelPerms)) {
        if (op === operation) {
          // Custom per-user model access is never own-scoped (admin granted it)
          return { allowed: true, ownOnly: false };
        }
      }
    }
  }

  return { allowed: false, ownOnly: false };
}

/**
 * Return the ownership config for a role + model combination.
 * @param {string} role
 * @param {string} model
 * @returns {{ userField: string, modelField: string } | null}
 */
function getOwnershipConfig(role, model) {
  if (Array.isArray(role)) {
    for (const r of role) {
      const found = getOwnershipConfig(r, model);
      if (found) return found;
    }
    return null;
  }
  const cfg = ownershipFields[role];
  if (!cfg) return null;
  const modelField = cfg.modelFields[model];
  if (!modelField) return null;
  return { userField: cfg.userField, modelField };
}

/**
 * Get the allowed roles for a custom route.
 * Returns '*' for any-authenticated, an array of role strings, or null.
 * @param {string} routePattern
 * @returns {string[]|'*'|null}
 */
function getAllowedRolesForRoute(routePattern) {
  return routeAccess[routePattern] || null;
}

/**
 * Match a real request path (e.g. '/CIS/Dashboard/2026/2') to the best
 * routeAccess key using longest-prefix matching, segment by segment. A key
 * segment starting with ':' matches any one segment ('/attendance/:uuid/approve'
 * covers '/attendance/<uuid>/approve'). The key with the most segments wins;
 * on a tie, the one with more literal segments ('/attendance/bulk-approve'
 * beats a '/attendance/:uuid').
 * Returns the matched pattern key, or null if no pattern covers this path.
 * @param {string} reqPath
 * @returns {string|null}
 */
function matchRoutePattern(reqPath) {
  // Strip trailing slash for consistent comparison
  const normalised = reqPath.endsWith('/') && reqPath.length > 1
    ? reqPath.slice(0, -1)
    : reqPath;
  const segs = normalised.split('/');
  let best = null;
  let bestRank = [-1, -1];
  for (const pattern of Object.keys(routeAccess)) {
    const keySegs = pattern.split('/');
    if (keySegs.length > segs.length) continue;
    let literal = 0;
    const matches = keySegs.every((k, i) => {
      if (k.startsWith(':')) return segs[i] !== '';
      literal += 1;
      return k === segs[i];
    });
    if (!matches) continue;
    if (keySegs.length > bestRank[0] || (keySegs.length === bestRank[0] && literal > bestRank[1])) {
      best = pattern;
      bestRank = [keySegs.length, literal];
    }
  }
  return best;
}

/**
 * Check whether a user can access a custom route (role + custom grants).
 * @param {string} role
 * @param {string} routePattern
 * @param {Object} [customPerms]  user.customPermissions
 * @returns {boolean}
 */
function canAccessRoute(role, routePattern, customPerms) {
  if (!modules.isPathEnabled(routePattern)) return false;
  if (staffologyMode.hidesPath(routePattern)) return false;
  const roles = toRoles(role);
  if (roles.includes('admin')) return true;
  const allowed = routeAccess[routePattern];
  if (allowed === '*') return true;
  if (Array.isArray(allowed) && roles.some((r) => allowed.includes(r))) return true;
  if (customPerms?.routes?.includes(routePattern)) return true;
  if (departmentGrantOpens(routePattern, customPerms)) return true;
  return false;
}

/**
 * A department given to one person (customPermissions.departments) opens the
 * page its navigation link goes to: the department's dashboard, or its `path`
 * for one served elsewhere. The navigation shows that link on the same grant
 * (canAccessDepartment), so the page agrees with the link.
 * @param {string} routePattern  a routeAccess key
 * @param {Object} [customPerms]  user.customPermissions
 * @returns {boolean}
 */
function departmentGrantOpens(routePattern, customPerms) {
  const granted = customPerms?.departments;
  if (!Array.isArray(granted) || !granted.length) return false;
  return granted.some((slug) => {
    const dept = departmentsConfig[slug];
    return !!dept && (dept.path || `/${slug}`) === routePattern && modules.isDepartmentEnabled(slug);
  });
}

/**
 * Check whether a role can access a given department.
 * @param {string} role
 * @param {string} department
 * @param {Object} [customPerms]  user.customPermissions
 * @returns {boolean}
 */
function canAccessDepartment(role, department, customPerms) {
  if (!modules.isDepartmentEnabled(department)) return false;
  const roles = toRoles(role);
  if (roles.includes('admin')) return true;
  if (roles.some((r) => (roleDepartments[r] || []).includes(department))) return true;
  if (customPerms?.departments?.includes(department)) return true;
  return false;
}

/**
 * Get all models a role can list (for nav/UI filtering).
 * @param {string} role
 * @param {Object} [customPerms]  user.customPermissions
 * @returns {{ model: string, ownOnly: boolean }[]}
 */
function getListableModels(role, customPerms) {
  const roles = toRoles(role);
  // Admin's wildcard is narrowed by callers through canAccess, which refuses
  // models of modules that are off.
  if (roles.includes('admin')) return [{ model: '_wildcard', ownOnly: false }];

  const result = [];
  const seen = new Set();

  // Role-level, across every role held
  for (const r of roles) {
    for (const model of Object.keys(roleModelAccess[r] || {})) {
      if (seen.has(model)) continue;
      const { allowed, ownOnly } = canAccess(roles, model, 'l');
      if (allowed) { result.push({ model, ownOnly }); seen.add(model); }
    }
  }

  // Custom user-level
  if (customPerms?.models) {
    const entries = customPerms.models instanceof Map
      ? [...customPerms.models.entries()]
      : Object.entries(customPerms.models);
    for (const [model, perms] of entries) {
      if (seen.has(model) || !modules.isModelEnabled(model) || staffologyMode.hidesModel(model)) continue;
      for (const { op } of parsePerms(perms)) {
        if (op === 'l') { result.push({ model, ownOnly: false }); seen.add(model); break; }
      }
    }
  }

  return result;
}

export default {
  recompileJobRoles,
  roleDepartments,
  roleModelAccess,
  ownershipFields,
  routeAccess,
  getDepartmentsForRole,
  canAccess,
  canAccessRoute,
  matchRoutePattern,
  getOwnershipConfig,
  getAllowedRolesForRoute,
  canAccessDepartment,
  getListableModels,
  rolesOf,
  jobRolesOf,
  canSeeValues,
  hasGroup,
  mergedModelAccess,
  JOB_ROLES,
};

export { recompileJobRoles, roleDepartments, roleModelAccess, ownershipFields, routeAccess, getDepartmentsForRole, canAccess, canAccessRoute, matchRoutePattern, getOwnershipConfig, getAllowedRolesForRoute, canAccessDepartment, getListableModels, rolesOf, jobRolesOf, canSeeValues, hasGroup, mergedModelAccess, JOB_ROLES };

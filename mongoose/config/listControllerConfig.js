import rbac from './rolePermissionsConfig.js';
import { scopeQuery, matchesFilter } from '../../services/dataScopingService.js';
import __path from 'path';
import mdb from '../services/mongooseDatabaseService.js';
import { cisSupplierQuery } from '../../services/cisService.js';
import { siteSafety } from '../services/siteSafetyService.js';
import { assessCdm, cdmStarted } from '../services/cdmService.js';
import { canEditCdm } from '../controllers/cdmController.js';
import { readLocals as ramsTaskReadLocals, canEditTasks } from '../controllers/ramsTaskController.js';
import { readLocals as ramsReadLocals } from '../controllers/ramsBuilderController.js';
import { ramsView } from '../services/ramsViewService.js';
import { emergencyStarted, missingEmergency } from '../services/siteEmergencyService.js';
import { loadEmployeePolicies } from '../controllers/companyDocsController.js';
import { linkTo, linkToList } from '../../services/linkService.js';
import hrPerson from '../services/hrPersonService.js';
import checklists from '../services/checklistService.js';
import hrStages from '../services/hrStageService.js';
import { TICK_PATHS } from '../models/mongoose/INTERNAL/employeeChecklist.js';
import { moves as settingsMoves } from './settingsAreasConfig.js';
import { projectStatusFilter, withProjectStatus, moneyStatusFilter, PROJECT_STATUSES } from '../services/restStatusService.js';
import { lineItemRefs } from '../services/lineItemRefsService.js';
import { paymentMethodNames } from '../services/paymentMethodNamesService.js';

// "View all" links from a synced record's page open the list filtered to it
// (listController `key` filters). Rows are matched by code or id, so a record
// is found whichever its sync carried (KashFlow dropped SupplierId from
// purchases in 2026, for one).
// A customer's invoices and quotes: by its Id or its Code.
const byCustomer = (c) => {
  const or = [];
  if (c?.Id != null) or.push({ CustomerId: c.Id });
  if (c?.Code) or.push({ CustomerCode: c.Code });
  return or.length ? { $or: or } : { _id: { $in: [] } };
};
// The customer an invoice or quote belongs to: by Id, else by Code.
async function customerOf(item) {
  if (!mdb.REST?.customer) return null;
  const sel = 'uuid Name Code';
  return (item.CustomerId != null ? await mdb.REST.customer.findOne({ Id: item.CustomerId }).select(sel).lean() : null)
    || (item.CustomerCode ? await mdb.REST.customer.findOne({ Code: item.CustomerCode }).select(sel).lean() : null);
}
const BY_CUSTOMER = { field: 'customer', label: 'customer', type: 'key', model: 'customer', fields: { CustomerCode: 'Code', CustomerId: 'Id' } };
const BY_SUPPLIER = { field: 'supplier', label: 'supplier', type: 'key', model: 'supplier', fields: { SupplierCode: 'Code', SupplierId: 'Id' } };
// A money record is on a job when it, or one of its lines, carries the number.
const BY_PROJECT = { field: 'project', label: 'project', type: 'key', number: true, paths: ['ProjectNumber', 'LineItems.ProjectNumber'] };
const onProject = (n) => ({ $or: [{ ProjectNumber: n }, { 'LineItems.ProjectNumber': n }] });

// Invoice and purchase statuses as KashFlow stores them (no "Outstanding").
const MONEY_STATUS_TABS = (extra = []) => [
  { value: 'all', label: 'All' },
  { value: 'Unpaid', label: 'Unpaid' },
  { value: 'Overdue', label: 'Overdue' },
  { value: 'Paid', label: 'Paid' },
  ...extra,
];
const moneyStatusSelect = (extra = []) => ({
  field: 'Status', label: 'Status', type: 'select', match: moneyStatusFilter,
  options: [{ label: 'Unpaid', value: 'Unpaid' }, { label: 'Overdue', value: 'Overdue' }, { label: 'Paid', value: 'Paid' }, ...extra],
});

// "3 Dec 2026" for header lines on record pages.
const ukDate = (v) => {
  const d = v ? new Date(v) : null;
  return d && !Number.isNaN(d.getTime()) ? d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'Europe/London' }) : '';
};


/**
 * listControllerConfig.js
 * ─────────────────────────────────────────────────────────────────────────────
 * Drives the auto-generated list views produced by listController.js.
 *
 * Each key maps to a Mongoose model name (case-insensitive, singular or plural).
 * Alias configs (aliasOf) point to an existing model but apply a baseFilter so
 * the same collection can be surfaced as a different route (e.g. subcontractor
 * is the supplier collection filtered to CIS-registered suppliers).
 *
 * Key options:
 *   layout        – 'table' (default) or 'rows' (card-per-record layout)
 *   hideFields    – fields suppressed from the list view entirely
 *   fieldOrder    – explicit column/field ordering (extras appended after)
 *   strictOrder   – if true, only fieldOrder fields are shown (no extras)
 *   labelOverrides – human-readable column headers
 *   sortField/sortOrder – default sort (-1 = desc, 1 = asc)
 *   deny          – array of CRUD operations to block: 'c','r','u','d','l'
 *   department    – restricts route to users whose department matches
 *   filters       – per-model filter panel definitions (see applyFilterParams)
 *   fieldTransforms – resolve ObjectId references to display names + links
 *   referenceFilters – scopes the options available in reference dropdowns
 *   tabsby        – field to build tab navigation from
 *   tabsValues    – explicit tab definitions (or tabsDynamic: true for auto)
 *   headerActions – extra action buttons rendered in the list header
 *   baseFilter    – static Mongoose query merged into every list query (aliases)
 * ─────────────────────────────────────────────────────────────────────────────
 */

// The HR card and Record menu on the employee page (hrPersonService): what is
// open for the person now, the history lists, and what the viewer may start.
// A record type the viewer can't list for this person (e.g. absence below HR
// approve) adds nothing: no rows, no history line.
export const EMPLOYEE_HR_RECORDS = hrPerson.PERSON_HR_RECORDS;

const OPEN_ROWS = {
  absenceRecord: { key: 'absences', select: 'uuid startDate endDate fitNote.receivedDate returnToWork.date', sort: { startDate: -1 } },
  familyLeave: { key: 'leaves', select: 'uuid type startDate endDate expectedReturnDate', sort: { startDate: 1 } },
  hrCase: { key: 'cases', select: 'uuid type status', filter: { status: { $ne: 'Closed' } }, sort: { raisedDate: -1 } },
  employeeChecklist: { key: 'checklists', filter: { completedDate: null }, sort: { createdAt: -1 } },
};

async function mayListFor(def, item, user, roles) {
  const Model = mdb.INTERNAL?.[def.model];
  if (!Model || !rbac.canAccess(roles, def.model, 'l', user.customPermissions).allowed) return null;
  // Only the records the viewer may list: an employee role lists its own, so
  // an unscoped count showed how many sickness or leave records someone
  // else had. Nothing they may list for this person: nothing shown.
  const scope = await scopeQuery({ user }, def.model, 'l', { project: false });
  if (scope === null) return null;
  const own = { employeeId: item._id };
  if (Object.keys(scope).length && !matchesFilter(own, scope)) return null;
  return Model;
}

export async function loadEmployeeHrCard(item, user, now = new Date()) {
  if (!item?._id || !user) return { open: [], history: [], menu: [] };
  const roles = rbac.rolesOf(user);
  const own = { employeeId: item._id };
  const data = { employee: item };
  const counted = [];
  await Promise.all(EMPLOYEE_HR_RECORDS.map(async (def) => {
    const Model = await mayListFor(def, item, user, roles);
    if (!Model) return;
    const open = OPEN_ROWS[def.model];
    const [count, rows] = await Promise.all([
      Model.countDocuments(own),
      open ? Model.find({ ...own, ...(open.filter || {}) }).select(open.select || '').sort(open.sort).limit(20).lean() : null,
    ]);
    counted.push({ model: def.model, count });
    if (open) data[open.key] = rows || [];
    // Checklist progress is worked out from the person's records, once for all of theirs.
    if (def.model === 'employeeChecklist' && rows?.length) {
      const facts = await checklists.loadFacts(item._id);
      for (const c of rows) {
        const steps = checklists.stepStates(c, facts, now);
        c.progress = checklists.progress(steps);
        if (await checklists.syncCompletion(c, steps, Model, now)) c.completedDate = now;
      }
    }
  }));
  counted.sort((a, b) => EMPLOYEE_HR_RECORDS.findIndex((r) => r.model === a.model) - EMPLOYEE_HR_RECORDS.findIndex((r) => r.model === b.model));
  // Probation is on the employee record itself: shown to whoever may list reviews.
  if (!counted.some((c) => c.model === 'employeeReview')) data.employee = { ...item, probation: null };
  const mayCreate = (model) => !(listControllerConfig[model]?.deny || []).includes('c')
    && rbac.canAccess(roles, model, 'c', user.customPermissions).allowed;
  const open = hrPerson.openHrRows(data, now).map((row) => (
    row.kind === 'probation' && !mayCreate('employeeReview') ? { ...row, actions: [] } : row
  ));
  return { open, history: hrPerson.historyRows(item, counted), menu: hrPerson.recordMenu(item, mayCreate) };
}


/**
 * Config for a uuid-less settings model edited only on its own page: the
 * generic create, read, update and delete are denied, the list header links
 * to `page`, and each row's link column opens `rowHref(row)` (default `page`;
 * null leaves the row unlinked).
 */
export const NO_UUID_SETTINGS_MODELS = Object.freeze([
  'appConfig', 'appIcon', 'companyConfigVersion', 'emailBranding', 'homeLayout', 'jobRoleConfig',
  'layoutPreference', 'learningPreference', 'letterhead', 'navPreference', 'overviewConfig',
]);

// A settings page's current address. Pages that moved under /settings keep
// their old /admin/... address as a 301; link straight to the new one.
// `from` is the old pattern, e.g. '/admin/job-roles/:slug'.
export function settingsPageHref(from, params = {}) {
  const moved = settingsMoves().find((m) => m.from === from);
  const pattern = moved ? moved.to : from;
  return pattern.replace(/:([A-Za-z_]+)/g, (_, k) => encodeURIComponent(params[k] ?? ''));
}

function settingsOnly(model, title, page, { rowHref, linkField = 'updatedAt', hideFields = [] } = {}) {
  const href = rowHref || (() => page);
  return {
    [model]: {
      title,
      deny: ['c', 'r', 'u', 'd'],
      linkField,
      hideFields: ['_id', '__v', ...hideFields],
      settingsPage: page,
      fieldLinks: (row) => {
        const target = href(row);
        return target ? { [linkField]: target } : {};
      },
      headerActions: [
        { label: 'Open the settings page', href: page, icon: 'bi bi-gear' },
      ],
    },
  };
}

/**
 * An append-only log with no uuid (audit trail, security events, API calls).
 * Its rows open the generic read page by _id (linkTo falls back to it, and the
 * read page finds a record by _id), read-only: never made, edited or removed
 * through the generic pages. The column named by linkField carries the link.
 */
export const LOG_ENTRY_MODELS = Object.freeze([
  'auditLog', 'securityEvent', 'kashflowApiLog', 'paperlessApiLog', 'staffologyApiLog',
]);

function logEntries(model, title, linkField, { page } = {}) {
  return {
    [model]: {
      title,
      deny: ['c', 'u', 'd'],
      linkField,
      logEntry: true,
      hideFields: ['__v'],
      ...(page ? { page } : {}),
      fieldLinks: (row) => {
        const href = row?._id ? linkTo(model, row) : null;
        return href ? { [linkField]: href } : {};
      },
    },
  };
}

/**
 * uuid-less models whose list rows deliberately open nothing, and why. The
 * guard test (tests/noUuidModels.test.js) requires every uuid-less list to be
 * a settings list, a log list, or named here.
 */
export const NO_LINK_LIST_MODELS = Object.freeze({});

// A staged HR record's page: named by what it is, the person underneath, the
// next steps worked out from the record (hrStageService), one card per stage.
const hrRecordPage = (model, title, cards, extra = {}) => ({
  page: {
    title: (item) => title(item),
    subtitle: (item, locals) => (locals.hrPerson
      ? [{ icon: 'bi-person', text: locals.hrPerson.name, href: locals.canUpdate ? locals.hrPerson.href : undefined }] : []),
    steps: (item) => hrStages.stageActions(model, item),
    cards,
    ...extra,
  },
  readLocals: async (item) => {
    const e = item?.employeeId && mdb.INTERNAL?.employee
      ? await mdb.INTERNAL.employee.findOne({ _id: item.employeeId }).select('uuid name').lean() : null;
    return { hrPerson: e ? { name: e.name, href: linkTo('employee', e.uuid) } : null };
  },
});

const listControllerConfig = {
  assignment: {
    title: 'Assignments',
    layout: 'rows',
    linkField: 'title',
    // description is a long free-text field — shown on the detail view, too verbose for a list row
    hideFields: ['_id', 'createdAt', 'updatedAt', 'uuid'],
    // listOnlyHideFields: off the list only. hideFields also takes a field off
    // the create/edit form and drops it on save, so these could not be entered.
    listOnlyHideFields: ['description'],
    sortField: 'createdAt',
    sortOrder: -1,
    department: ['management'],
    // Quick-filter by workflow stage — Planned/In Progress/Done mirrors the enum
    tabsby: 'status',
    tabsValues: [
      { value: 'all', label: 'All' },
      { value: 'Planned', label: 'Planned' },
      { value: 'In Progress', label: 'In Progress' },
      { value: 'Done', label: 'Done' },
    ],
    labelOverrides: {
      siteId: 'Site'
    },
    fieldOrder: ['title', 'siteId', 'weekStart', 'status', 'estimatedHours', 'assignedEmployees', 'assignedSubcontractors'],
    referenceFilters: {
      // Scope the subcontractor dropdown to CIS subcontractors (cisService.cisSupplierQuery),
      // keeping ordinary trade suppliers out of the picker.
      assignedSubcontractors: cisSupplierQuery(),
    },
    fieldTransforms: {
      // These resolve MongoDB ObjectId references stored in the assignment document
      // into display names + hyperlinks. The list view shows names, not raw IDs.
      siteId: {
        fromModel: 'site',
        matchField: '_id',
        returnField: 'title',
        linkTo: (matched) => linkTo('site', matched.uuid)
      },
      assignedEmployees: {
        fromModel: 'employee',
        matchField: '_id',
        returnField: 'name',
        linkTo: (matched) => linkTo('employee', matched.uuid)
      },
      // assignedSubcontractors are stored as supplier _ids (subcontractors live in the
      // supplier collection) — resolved to Name for display.
      assignedSubcontractors: {
        fromModel: 'supplier',
        matchField: '_id',
        returnField: 'Name',
        linkTo: (matched) => linkTo('supplier', matched)
      }
    },
    // The record page (recordPageService): two cards, each edited on its own,
    // and the next status step in the header.
    sections: [
      { key: 'details', label: 'Details', icon: 'bi-info-circle',
        fields: ['title', 'siteId', 'weekStart', 'estimatedHours', 'status', 'description'] },
      { key: 'people', label: 'Who is on it', icon: 'bi-people',
        fields: ['assignedEmployees', 'assignedSubcontractors'],
        empty: { text: 'Nobody assigned yet.', action: 'Assign someone' } },
    ],
    page: {
      title: 'title',
      status: 'status',
      statusFlow: { steps: ['Planned', 'In Progress', 'Done'], labels: { 'In Progress': 'Start', Done: 'Mark done' } },
      subtitle: (item, locals) => [
        locals.site && { icon: 'bi-folder2-open', text: locals.site.name, href: linkTo('site', locals.site.uuid) },
        item.createdAt && { icon: 'bi-calendar-plus', text: `Added ${ukDate(item.createdAt)}` },
      ].filter(Boolean),
      other: false,
    },
    // Resolve ObjectId refs to display name + uuid for the header.
    readLocals: async (item) => {
      const pick = (ref) =>
        mdb.REST?.[ref] || mdb.INTERNAL?.[ref] || mdb.PAPERLESS?.[ref] || mdb[ref];
      const Site = pick('site');
      const Employee = pick('employee');
      const Supplier = pick('supplier');

      const siteDoc = item.siteId && Site
        ? await Site.findById(item.siteId).select('title uuid').lean()
        : null;

      const empIds = Array.isArray(item.assignedEmployees) ? item.assignedEmployees : [];
      const empDocs = empIds.length && Employee
        ? await Employee.find({ _id: { $in: empIds } }).select('name uuid').lean()
        : [];

      const subIds = Array.isArray(item.assignedSubcontractors) ? item.assignedSubcontractors : [];
      const subDocs = subIds.length && Supplier
        ? await Supplier.find({ _id: { $in: subIds } }).select('Name uuid').lean()
        : [];

      return {
        site: siteDoc ? { name: siteDoc.title, uuid: siteDoc.uuid } : null,
        employees: empDocs.map((e) => ({ name: e.name, uuid: e.uuid })),
        subcontractors: subDocs.map((s) => ({ name: s.Name, uuid: s.uuid })),
      };
    },
  },
  attendance: {
    title: 'Attendances',
    linkField: 'date',
    hideFields: ['_id', 'createdAt', 'updatedAt', 'uuid',
      // siteAssignmentId — internal join key linking the attendance record to a
      // specific assignment; the resolved projectId/locationId are shown instead
      'siteAssignmentId'],
    fieldOrder: ['date', 'type', 'status', 'employeeId', 'subcontractorId', 'hoursWorked', 'dayRate', 'locationId', 'projectId', 'notes'],
    sortField: 'date',
    sortOrder: -1,
    // The eponymous department, plus management, which reviews it. Tiles are
    // role-filtered by rbac.canAccess(...).allowed — note the `.allowed`: that
    // filter was reading a truthy object and letting everything through until
    // it was fixed alongside this.
    department: ['attendance', 'management'],
    // Delete selected confirmation (bulkDeleteService.describeRecords): who,
    // where (the first of job, site, project, location the day has),
    // then what. The date is the label.
    bulkDeleteFields: [
      ['employeeId', 'subcontractorId'],
      ['jobRegisterId', 'siteId', 'projectId', 'locationId'],
      'type',
      'status',
      'hoursWorked',
    ],
    bulkDeleteTransforms: {
      jobRegisterId: {
        fromModel: 'jobRegister',
        matchField: '_id',
        returnField: (j) => [j.projectNumber, j.site].filter((x) => x != null && String(x).trim()).join(' '),
      },
      siteId: { fromModel: 'site', matchField: '_id', returnField: 'title' },
    },
    tabsby: 'type',
    tabsValues: [
      { value: 'all', label: 'All' },
      { value: 'work', label: 'Work' },
      { value: 'off', label: 'Off' },
      { value: 'holiday', label: 'Holiday' },
      { value: 'sick', label: 'Sick' },
      { value: 'training', label: 'Training' },
      { value: 'leave', label: 'Leave' }
    ],
    labelOverrides: {
      employeeId: 'Employee',
      subcontractorId: 'Subcontractor',
      locationId: 'Location',
      projectId: 'Project'
    },
    fieldTransforms: {
      employeeId: {
        fromModel: 'employee',
        matchField: '_id',
        returnField: 'name',
        linkTo: (matched) => linkTo('employee', matched.uuid)
      },
      subcontractorId: {
        fromModel: 'supplier',
        matchField: '_id',
        returnField: 'Name',
        linkTo: (matched) => linkTo('supplier', matched)
      },
      locationId: {
        fromModel: 'location',
        matchField: '_id',
        returnField: 'name',
        linkTo: (matched) => linkTo('location', matched.uuid)
      },
      projectId: {
        fromModel: 'project',
        matchField: ['_id', 'Id'],
        returnField: 'Name',
        linkTo: (matched) => linkTo('project', matched)
      }
    }
  },
  site: {
    title: 'Sites',
    layout: 'rows',
    linkField: 'title',
    // Quick-filter by workflow stage — Planned/In Progress/Completed mirrors the enum
    tabsby: 'status',
    tabsValues: [
      { value: 'all', label: 'All' },
      { value: 'Planned', label: 'Planned' },
      { value: 'In Progress', label: 'In Progress' },
      { value: 'Completed', label: 'Completed' },
    ],
    // A KashFlow project's "View all" sites: ?f_project=<job number>.
    filters: [{ field: 'project', label: 'project', type: 'key', model: 'project', by: 'Number', fields: { projectId: '_id' } }],
    labelOverrides: {
      uuid: 'Site ID',
      title: 'Name',
      location: 'Address',
      status: 'Current Status',
      startDate: 'Start Date',
      endDate: 'End Date',
      projectId: 'Project',
      locationId: 'Saved location',
      siteManagers: 'Site managers',
    },
    hideFields: ['_id', 'createdAt', 'updatedAt', 'uuid',
      // quoteId — the originating KashFlow quote that generated this site;
      // accessible via the site detail view, not needed in the list
      'quoteId',
      // CDM answers and emergency details have their own sections on the site page
      'cdm', 'emergency'],
    // Site managers first of the plain fields: the rows layout shows only two.
    fieldOrder: ['title', 'status', 'startDate', 'endDate', 'siteManagers', 'location', 'projectId', 'locationId', 'notes'],
    sortField: 'createdAt',
    sortOrder: -1,
    department: ['management'],
    fieldTransforms: {
      projectId: {
        fromModel: 'project',
        matchField: ['_id', 'Id'],
        returnField: 'Name',
        linkTo: (matched) => linkTo('project', matched)
      },
      locationId: {
        fromModel: 'location',
        matchField: '_id',
        returnField: 'name',
        linkTo: (matched) => linkTo('location', matched.uuid)
      },
      siteManagers: {
        fromModel: 'user',
        matchField: '_id',
        returnField: 'username',
        // Site roles can't see an open site until someone is named on it.
        emptyLabel: (row) => (row.status === 'Completed' ? '' : 'Nobody named'),
      },
    },
    // The record page (recordPageService): header with the next status step,
    // the section cards (sections in CRUDControllerConfig), the site's Health &
    // Safety, and the assignments that belong to it.
    page: {
      title: 'title',
      status: 'status',
      statusFlow: {
        steps: ['Planned', 'In Progress', 'Completed'],
        labels: { 'In Progress': 'Start work', Completed: 'Mark completed' },
      },
      subtitle: (item) => (item.location ? [{ icon: 'bi-geo-alt', text: item.location }] : []),
      cards: [
        'details', 'links', 'managers', 'emergency', 'cdm',
        { key: 'safety', label: 'Health & Safety', view: __path.join('tailwindcss', 'site', '_card-safety') },
      ],
      related: [{
        key: 'assignments',
        label: 'Assignments',
        icon: 'bi-calendar-week text-blue-500',
        count: true,
        rows: (item, locals) => locals.assignments || [],
        empty: 'No assignments for this site yet.',
        add: {
          label: 'New', id: 'site-new-assignment',
          href: (item) => linkTo('assignment', null, 'create', { query: { siteId: item.uuid } }),
          show: (ctx) => ctx.canUpdate,
        },
        columns: [
          { label: 'Title', value: (a) => a.title, href: (a) => linkTo('assignment', a.uuid) },
          { label: 'Week Start', value: (a) => a.weekStart, format: 'date' },
          { label: 'Status', badge: (a) => a.status || 'Planned' },
          { label: 'Employees', value: (a) => a.empCount, align: 'right' },
          { label: 'Subs', value: (a) => a.subCount, align: 'right' },
        ],
      }],
    },
    readLocals: async (item, req) => {
      const pick = (ref) =>
        mdb.REST?.[ref] || mdb.INTERNAL?.[ref] || mdb.PAPERLESS?.[ref] || mdb[ref];
      const Project = pick('project');
      const Location = pick('location');
      const Quote = pick('quote');
      const Assignment = pick('assignment');

      const projectDoc = item.projectId && Project
        ? await Project.findById(item.projectId).select('Name name uuid').lean()
        : null;
      const locationDoc = item.locationId && Location
        ? await Location.findById(item.locationId).select('name uuid').lean()
        : null;
      const quoteDoc = item.quoteId && Quote
        ? await Quote.findById(item.quoteId).select('Number Reference uuid').lean()
        : null;

      const assignmentDocs = item._id && Assignment
        ? await Assignment.find({ siteId: item._id })
            .select('uuid title weekStart status assignedEmployees assignedSubcontractors')
            .sort({ weekStart: -1 })
            .lean()
        : [];

      const siteManagerDocs = item.siteManagers?.length && pick('user')
        ? await pick('user').find({ _id: { $in: item.siteManagers } }).select('uuid username').sort({ username: 1 }).lean()
        : [];

      return {
        siteManagers: siteManagerDocs.map((u) => ({ uuid: u.uuid, username: u.username })),
        safety: await siteSafety(req, item),
        cdm: await (async () => {
          const canEdit = await canEditCdm(req, item);
          if (!canEdit && !cdmStarted(item.cdm)) return null;
          return { ...assessCdm(item.cdm || {}), started: cdmStarted(item.cdm), canEdit, f10Reference: item.cdm?.f10Reference || '' };
        })(),
        emergency: await (async () => {
          const canEdit = await canEditCdm(req, item);
          if (!canEdit && !emergencyStarted(item.emergency)) return null;
          return { ...(item.emergency || {}), started: emergencyStarted(item.emergency), missing: missingEmergency(item.emergency), canEdit };
        })(),
        project: projectDoc ? { name: projectDoc.Name || projectDoc.name, uuid: projectDoc.uuid } : null,
        location: locationDoc ? { name: locationDoc.name, uuid: locationDoc.uuid } : null,
        quote: quoteDoc ? { label: quoteDoc.Number || quoteDoc.Reference || 'Quote', uuid: quoteDoc.uuid } : null,
        assignments: assignmentDocs.map((a) => ({
          uuid: a.uuid,
          title: a.title,
          weekStart: a.weekStart,
          status: a.status,
          empCount: Array.isArray(a.assignedEmployees) ? a.assignedEmployees.length : 0,
          subCount: Array.isArray(a.assignedSubcontractors) ? a.assignedSubcontractors.length : 0,
        })),
      };
    },
  },
  customer: {
    title: 'Customers',
    layout: 'rows',
    linkField: 'Name',
    // Customers are synced read-only from KashFlow — deny all writes from the app.
    hideFields: ['_id', 'createdAt', 'updatedAt', 'uuid',
      // Nested arrays / objects — too complex to render in a list row
      'Contacts', 'Addresses', 'DeliveryAddresses', 'CustomCheckBoxes', 'CustomTextBoxes',
      'PaymentTerms', 'Currency', 'WHTReferences',
      // Internal KashFlow IDs / system keys not meaningful to users
      'Id', 'Key', 'Source',
      // KashFlow UI / print-layout flags — only relevant in KashFlow itself
      'AutoIncludeVATNumber', 'ShowDiscount', 'InvoiceFileFormat', 'OverrideInvoiceFileFormat',
      'EnvelopeUrl', 'PDFThemeId', 'CreateCustomerCodeIfDuplicate', 'CreateCustomerNameIfEmptyOrNull',
      // Account-level settings shown on the customer detail view, not the list
      'AverageDaysToPay', 'UseCustomDeliveryAddress', 'AutomaticCreditControlEnabled',
      'IsGoCardlessMandateSet',
      // Contact channels — Fax/Mobile rarely populated
      'UniqueEntityNumber', 'FaxNumber', 'MobileNumber', 'Website',
      // Fields already expressed more clearly elsewhere in fieldOrder
      'DefaultNominalCode', 'EmailTemplateNumber', 'ReceivesWholesalePricing', 'ApplyWHT'],
    // Off the list only: the record page's Contact card shows it.
    listOnlyHideFields: ['TelephoneNumber'],
    fieldOrder: [
      'Name', 'Code', 'Note',
      'OutstandingBalance', 'InvoicedNetAmount', 'TotalPaidAmount', 'InvoicedVATAmount',
      'IsArchived', 'InvoiceCount', 'DiscountRate', 'WHTRate',
      'CreatedDate', 'FirstInvoiceDate', 'LastInvoiceDate', 'LastUpdatedDate',
      'DisplayName', 'DefaultCustomerReference', 'VATNumber',
      'IsRegisteredInEC', 'IsRegisteredOutsideEC', 'Email',
    ],
    labelOverrides: {
      OutstandingBalance: 'Outstanding',
      InvoicedNetAmount: 'Net Invoiced',
      InvoicedVATAmount: 'VAT',
      TotalPaidAmount: 'Total Paid',
      InvoiceCount: 'Invoices',
      DiscountRate: 'Discount',
      WHTRate: 'WHT Rate',
      DefaultCustomerReference: 'Ref',
      TelephoneNumber: 'Telephone',
      VATNumber: 'VAT Number',
      FirstInvoiceDate: 'First Invoice',
      LastInvoiceDate: 'Last Invoice',
      CreatedDate: 'Customer Since',
    },
    displayHints: { DiscountRate: 'percent', WHTRate: 'percent' },
    // The record page (recordPageService). Customers are synced from KashFlow,
    // so the cards have no Edit; invoices, quotes and projects are related tables.
    sections: [
      { key: 'contact', label: 'Contact', icon: 'bi-person-lines-fill', fields: ['Code', 'Email', 'TelephoneNumber', 'VATNumber'] },
      { key: 'balances', label: 'Balances', icon: 'bi-cash-coin', fields: ['OutstandingBalance', 'InvoicedNetAmount', 'InvoicedVATAmount', 'TotalPaidAmount'] },
      { key: 'account', label: 'Account', icon: 'bi-journal-text', fields: ['InvoiceCount', 'FirstInvoiceDate', 'LastInvoiceDate', 'CreatedDate', 'DiscountRate', 'WHTRate'] },
      { key: 'note', label: 'Note', icon: 'bi-card-text', fields: ['Note'], empty: { text: 'No note in KashFlow.' } },
    ],
    page: {
      title: 'Name',
      status: false,
      badges: (item) => [item.IsArchived ? { text: 'Archived', tone: 'gray' } : { text: 'Active', tone: 'green' }],
      subtitle: (item) => [
        item.Code && { icon: 'bi-hash', text: item.Code },
        item.Email && { icon: 'bi-envelope', text: item.Email, href: `mailto:${item.Email}` },
        item.TelephoneNumber && { icon: 'bi-telephone', text: item.TelephoneNumber },
      ].filter(Boolean),
      other: false,
      related: [
        {
          key: 'invoices', label: 'Invoices', icon: 'bi-receipt text-green-500',
          rows: (item, locals) => locals.relatedInvoices || [],
          viewAll: (item) => linkToList('invoice', { f_customer: item.Code }),
          empty: 'No invoices found for this customer.',
          columns: [
            { label: 'Number', value: (r) => `#${r.Number}`, href: (r) => linkTo('invoice', r), mono: true },
            { label: 'Issued', value: (r) => r.IssuedDate, format: 'date' },
            { label: 'Status', badge: (r) => r.Status },
            { label: 'Gross', value: (r) => r.GrossAmount, format: 'money', align: 'right' },
            { label: 'Paid', value: (r) => r.AmountPaid, format: 'money', align: 'right' },
          ],
        },
        {
          key: 'quotes', label: 'Quotes', icon: 'bi-file-earmark-text text-blue-500',
          rows: (item, locals) => locals.relatedQuotes || [],
          viewAll: (item) => linkToList('quote', { f_customer: item.Code }),
          empty: 'No quotes found for this customer.',
          columns: [
            { label: 'Number', value: (r) => `#${r.Number}`, href: (r) => linkTo('quote', r), mono: true },
            { label: 'Date', value: (r) => r.Date, format: 'date' },
            { label: 'Status', badge: (r) => r.Status },
            { label: 'Gross', value: (r) => r.GrossAmount, format: 'money', align: 'right' },
          ],
        },
        {
          key: 'projects', label: 'Projects', icon: 'bi-folder2-open text-violet-500',
          rows: (item, locals) => locals.relatedProjects || [],
          viewAll: (item) => linkToList('project', { f_customer: item.Code }),
          empty: 'No projects found for this customer.',
          columns: [
            { label: 'Ref', value: (r) => `#${r.Number}`, href: (r) => linkTo('project', r), mono: true },
            { label: 'Name', value: (r) => r.Name },
            { label: 'Status', badge: (r) => r.Status },
            { label: 'Start', value: (r) => r.StartDate, format: 'date' },
            { label: 'End', value: (r) => r.EndDate, format: 'date' },
          ],
        },
      ],
    },
    sortField: 'Name',
    sortOrder: 1,
    department: ['finance'],
    deny: ['c', 'u', 'd'],
    // IsArchived is Boolean — controller casts 'true'/'false' strings to boolean for the query
    tabsby: 'IsArchived',
    tabsValues: [
      { value: 'all', label: 'All' },
      { value: 'false', label: 'Active' },
      { value: 'true', label: 'Archived' },
    ],
    filters: [
      { field: 'IsArchived', label: 'Status', type: 'boolean', falseLabel: 'Active', trueLabel: 'Archived' },
      { field: 'OutstandingBalance', label: 'Outstanding', type: 'numberrange' },
      { field: 'InvoicedNetAmount', label: 'Net Invoiced', type: 'numberrange' },
    ],
    readLocals: async (item) => {
      const [relatedInvoices, relatedQuotes, relatedProjects] = await Promise.all([
        mdb.REST?.invoice?.find(byCustomer(item)).select('uuid Number Status IssuedDate GrossAmount AmountPaid').sort({ Number: -1 }).limit(50).lean() ?? [],
        mdb.REST?.quote?.find(byCustomer(item)).select('uuid Number Status Date GrossAmount').sort({ Number: -1 }).limit(50).lean() ?? [],
        mdb.REST?.project?.find({ CustomerCode: item.Code }).select('uuid Number Name Status StatusName StartDate EndDate').sort({ Number: -1 }).limit(50).lean() ?? [],
      ]);
      return { relatedInvoices, relatedQuotes, relatedProjects: (relatedProjects || []).map(withProjectStatus) };
    },
  },
  employee: {
    title: 'Employees',
    layout: 'rows',
    linkField: 'name',
    hideFields: ['_id', 'createdAt', 'updatedAt', 'uuid',
      // site / holidayPolicy — embedded sub-documents with their own detail views;
      // showing them inline in the list would produce unreadable nested JSON
      'site', 'holidayPolicy'],
    fieldOrder: ['name', 'email', 'phoneNumber', 'position', 'status', 'type', 'ir35', 'definedRate', 'dailyRate', 'weeklyRate', 'monthlyRate', 'yearlyRate', 'hourlyRate', 'hireDate', 'managerId', 'subcontractorSupplierId'],
    sortField: 'name',
    sortOrder: 1,
    department: ['payroll', 'human-resources'],
    handlesDocuments: true,
    tabsby: 'status',
    tabsValues: [
      { value: 'all', label: 'All' },
      { value: 'active', label: 'Active' },
      { value: 'inactive', label: 'Inactive' },
    ],
    labelOverrides: {
      phoneNumber: 'Number',
      // The person to ring if something happens to them (starter checklist step).
      contactName: 'Emergency contact name',
      contactNumber: 'Emergency contact phone',
      managerId: 'Manager',
      ir35: 'IR35',
      subcontractorSupplierId: 'Linked Supplier'
    },
    filters: [
      { field: 'status', label: 'Status', type: 'select', options: [
        { label: 'Active', value: 'active' },
        { label: 'Inactive', value: 'inactive' },
      ]},
      { field: 'type', label: 'Type', type: 'select', options: [
        { label: 'Employee', value: 'employee' },
        { label: 'Subcontractor', value: 'subcontractor' },
      ]},
      { field: 'ir35', label: 'IR35', type: 'select', options: [
        { label: 'Inside', value: 'inside' },
        { label: 'Outside', value: 'outside' },
      ]},
    ],
    fieldTransforms: {
      managerId: {
        fromModel: 'employee',
        matchField: '_id',
        returnField: 'name',
        linkTo: (matched) => linkTo('employee', matched.uuid)
      },
      subcontractorSupplierId: {
        fromModel: 'supplier',
        matchField: '_id',
        returnField: 'Name',
        linkTo: (matched) => linkTo('supplier', matched)
      }
    },
    // The record page (recordPageService); the cards are the sections in
    // CRUDControllerConfig. Payroll is only shown to people who can change it.
    page: {
      title: 'name',
      status: 'status',
      badges: (item) => [
        item.type && { text: item.type, tone: 'blue' },
        item.overhead && { text: 'Overhead', tone: 'gray' },
        item.ir35 && { text: 'IR35', tone: 'violet' },
      ].filter(Boolean),
      subtitle: (item) => [
        item.position && { icon: 'bi-briefcase', text: item.position },
        item.email && { icon: 'bi-envelope', text: item.email, href: `mailto:${item.email}` },
        item.phoneNumber && { icon: 'bi-telephone', text: item.phoneNumber },
        item.createdAt && { icon: 'bi-calendar-plus', text: `Added ${ukDate(item.createdAt)}` },
      ].filter(Boolean),
      actions: [{
        label: 'Attendance', icon: 'bi-calendar-week',
        href: (item) => `/attendance/person/employee/${encodeURIComponent(item.uuid)}`,
        show: (ctx) => typeof ctx.canRoute === 'function' && ctx.canRoute('/attendance/person'),
      }, {
        // Notice given, last working day and reason; saving a last working
        // day starts the leaver checklist (CRUDControllerConfig afterUpdate).
        label: 'Start leaving', icon: 'bi-box-arrow-right',
        href: (item) => linkTo('employee', item.uuid, 'update', { section: 'leaving' }),
        show: (ctx) => !!ctx.canUpdate && !ctx.item?.leaving?.lastWorkingDate,
      }],
      // What the viewer may record for this person (hrPersonService.recordMenu).
      menus: [{ label: 'Record', icon: 'bi-plus-circle', items: (item, ctx) => ctx.locals?.hrCard?.menu || [] }],
      cards: ['details', 'personal', 'contract', 'leaving', 'rates', 'holiday-policy', 'right-to-work', 'payroll',
        { key: 'hr-records', label: 'HR', view: __path.join('tailwindcss', 'employee', '_card-hr-records') },
        { key: 'policies', label: 'Policies', view: __path.join('tailwindcss', 'employee', '_card-policies') }],
      other: false,
      related: [
        { key: 'vehicles', label: 'Vehicles', icon: 'bi-car-front text-blue-500', hideWhenEmpty: true,
          rows: (item, locals) => locals.relatedVehicles,
          columns: [
            { label: 'Reg', value: (v) => v.registrationNumber, href: (v) => linkTo('vehicle', v.uuid), mono: true },
            { label: 'Make / Model', value: (v) => [v.make, v.model].filter(Boolean).join(' ') },
            { label: 'Year', value: (v) => v.year },
            { label: 'Status', badge: (v) => v.availabilityStatus },
          ] },
        { key: 'entitlements', label: 'Holiday Entitlements', icon: 'bi-calendar-check text-green-500', hideWhenEmpty: true,
          rows: (item, locals) => locals.relatedHolidayEntitlements,
          viewAll: (item) => `/employeeHolidays?employeeId=${item._id}`,
          columns: [
            { label: 'Period', value: (h) => `${ukDate(h.periodStart)} – ${ukDate(h.periodEnd)}`, href: (h) => linkTo('employeeHoliday', h.uuid) },
            { label: 'Entitlement', value: (h) => h.entitlementDays, format: 'days', align: 'right' },
            { label: 'Accrued', value: (h) => h.accruedDays, format: 'days', align: 'right' },
            { label: 'Taken', value: (h) => h.takenDays, format: 'days', align: 'right' },
            { label: 'Carry Over', value: (h) => h.carryOverDays, format: 'days', align: 'right' },
          ] },
        { key: 'holiday-requests', label: 'Holiday Requests', icon: 'bi-clock-history text-amber-500', hideWhenEmpty: true,
          rows: (item, locals) => locals.relatedHolidayRequests,
          viewAll: (item) => `/holidayRequests?employeeId=${item._id}`,
          columns: [
            { label: 'From', value: (r) => r.startDate, format: 'date', href: (r) => linkTo('holidayRequest', r.uuid) },
            { label: 'To', value: (r) => r.endDate, format: 'date' },
            { label: 'Days', value: (r) => r.daysRequested, align: 'right' },
            { label: 'Type', value: (r) => r.leaveType },
            { label: 'Status', badge: (r) => r.status },
          ] },
      ],
    },
    // Read view locals live here only: a readLocals in CRUDControllerConfig
    // would replace this one (merged config, CRUD wins).
    readLocals: async (item, req) => {
      const [relatedVehicles, relatedHolidayRequests, relatedHolidayEntitlements, relatedManager, relatedLinkedSupplier, employeePolicies] = await Promise.all([
        mdb.INTERNAL?.vehicle?.find({ employeeId: item._id }).select('uuid registrationNumber make model year availabilityStatus').sort({ registrationNumber: 1 }).lean() ?? [],
        mdb.INTERNAL?.holidayRequest?.find({ employeeId: item._id }).select('uuid startDate endDate daysRequested leaveType status').sort({ startDate: -1 }).limit(20).lean() ?? [],
        mdb.INTERNAL?.employeeHoliday?.find({ employeeId: item._id }).select('uuid periodStart periodEnd entitlementDays takenDays accruedDays carryOverDays').sort({ periodStart: -1 }).lean() ?? [],
        item.managerId && mdb.INTERNAL?.employee
          ? mdb.INTERNAL.employee.findOne({ _id: item.managerId }).select('uuid name').lean()
          : null,
        item.subcontractorSupplierId && mdb.REST?.supplier
          ? mdb.REST.supplier.findOne({ _id: item.subcontractorSupplierId }).select('uuid Name').lean()
          : null,
        // Policies card: documents assigned to this employee in Company Docs.
        loadEmployeePolicies(item, req?.user),
      ]);
      const hrCard = await loadEmployeeHrCard(item, req?.user);
      return { relatedVehicles, relatedHolidayRequests, relatedHolidayEntitlements, relatedManager, relatedLinkedSupplier, employeePolicies, hrCard };
    },
  },
  holiday: {
    title: ' Government Holidays',
    hideFields: ['_id', 'createdAt', 'updatedAt', 'uuid'],
    fieldOrder: ['title', 'date', 'division', 'bunting', 'notes'],
    linkField: 'title',
    sortField: 'title',
    sortOrder: -1,
    department: ['human-resources'],
    deny: ['c', 'u', 'd'],
    description: {
      manage: 'Read government holidays.',
    },
    tabsby: 'division',
    tabsValues: [
      { value: 'all', label: 'All' },
      { value: 'scotland', label: 'Scotland' },
      { value: 'england-and-wales', label: 'England and Wales' },
      { value: 'northern-ireland', label: 'Northern Ireland' }
    ],
  },
  invoice: {
    title: 'Invoices',
    linkField: 'Number',
    // Invoices are synced read-only from KashFlow — deny all writes from the app.
    hideFields: ['_id', 'createdAt', 'updatedAt', 'uuid',
      // Arrays / objects — line items and payment detail live on the invoice detail view
      'LineItems', 'PaymentLines', 'Address', 'DeliveryAddress', 'ReminderLetters',
      // Internal KashFlow IDs — Id is the KashFlow DB primary key; CustomerKey is an
      // opaque account reference; CustomerCode duplicates CustomerName in this context
      'Id', 'CustomerKey', 'CustomerCode',
      // Redundant amount fields: Paid is a raw 0/1 flag; HomeCurrency* are exchange-rate
      // conversions not relevant for GBP-only accounts; DueAmount / FormattedDueAmount
      // duplicate GrossAmount minus payments
      'Paid', 'HomeCurrencyGrossAmount', 'HomeCurrencyVATAmount', 'DueAmount', 'FormattedDueAmount',
      // Navigation / print-layout fields — PreviousNumber/NextNumber are invoice chain links
      // used in KashFlow's UI; Permalink is the KashFlow-hosted PDF URL;
      // SuppressNumber hides the invoice number on printed output;
      // PayOnlinePaymentProcessor is a KashFlow payment gateway enum
      'PreviousNumber', 'NextNumber', 'ProjectNumber', 'ProjectName', 'ProjectGrossAmount',
      'Permalink', 'PackingSlipPermalink', 'SuppressNumber', 'PayOnlinePaymentProcessor',
      // Customer contact snapshot — KashFlow copies contact details at invoice time;
      // the live customer record is linked via CustomerId/CustomerName
      'CustomerContactName', 'CustomerContactFirstName', 'CustomerContactLastName',
      // Flags only relevant in CIS-reverse-charge or VAT return workflows;
      // CISRCNet/Vat amounts surface on the CIS returns pages instead
      'CreatedDate', 'Type', 'FileCount', 'IsArchived', 'IsCISReverseCharge', 'IsWhtDeductionToBeApplied',
      'CISRCNetAmount', 'CISRCVatAmount', 'TradeBorderType',
      // Address-update flags — KashFlow UI options to sync delivery/billing address back;
      // not meaningful in a read-only list
      'UpdateCustomerDeliveryAddress', 'UseCustomDeliveryAddress', 'VATNumber', 'VATReturnId'],
    fieldOrder: ['Number', 'CustomerId', 'CustomerName', 'CustomerReference', 'Currency',
      'NetAmount', 'GrossAmount', 'VATAmount', 'AmountPaid', 'TotalPaidAmount',
      'IssuedDate', 'DueDate', 'PaidDate', 'LastPaymentDate',
      'Status', 'OverdueDays', 'AutomaticCreditControlEnabled', 'CustomerDiscount',
      'EmailCount', 'InvoiceInECMemberState', 'InvoiceOutsideECMemberState', 'UpdateCustomerAddress'],
    sortField: 'Number',
    sortOrder: -1,
    department: ['finance'],
    deny: ['c', 'u', 'd'],
    // Tabs give one-click access to the most common status filters
    tabsby: 'Status',
    tabsValues: MONEY_STATUS_TABS([{ value: 'Credited', label: 'Credited' }, { value: 'Cancelled', label: 'Cancelled' }]),
    tabMatch: (v) => (v === 'Unpaid' ? moneyStatusFilter(v) : null),
    filters: [
      moneyStatusSelect([{ label: 'Credited', value: 'Credited' }, { label: 'Cancelled', value: 'Cancelled' }]),
      BY_CUSTOMER, BY_PROJECT,
      { field: 'IssuedDate', label: 'Issued Date', type: 'daterange' },
      { field: 'GrossAmount', label: 'Gross Amount', type: 'numberrange' },
    ],
    labelOverrides: {
      Number: 'KashFlow Number',
      CustomerId: 'Customer',
      NetAmount: 'Net',
      VATAmount: 'VAT',
      GrossAmount: 'Gross',
      AmountPaid: 'Paid',
      IssuedDate: 'Issued',
      DueDate: 'Due',
      PaidDate: 'Paid Date',
      LastPaymentDate: 'Last Payment',
    },
    displayHints: { AmountPaid: 'currency' },
    fieldTransforms: {
      CustomerId: {
        fromModel: 'customer',
        matchField: 'Id',
        returnField: 'Name',
        linkTo: (matched) => linkTo('customer', matched)
      },
      Number: {
        fromModel: 'invoice',
        matchField: 'Number',
        returnField: 'Number',
        linkTo: (matched) => linkTo('invoice', matched)
      },
    },
    // The record page (recordPageService): synced from KashFlow, so no Edit.
    sections: [
      { key: 'amounts', label: 'Amounts', icon: 'bi-cash-stack', fields: ['NetAmount', 'VATAmount', 'GrossAmount', 'AmountPaid'] },
      { key: 'dates', label: 'Dates', icon: 'bi-calendar3', fields: ['IssuedDate', 'DueDate', 'PaidDate', 'LastPaymentDate'] },
    ],
    page: {
      title: (item) => `Invoice #${item.Number}`,
      status: 'Status',
      subtitle: (item, locals) => [
        locals.relatedCustomer
          ? { icon: 'bi-building', text: locals.relatedCustomer.Name, href: linkTo('customer', locals.relatedCustomer) }
          : { icon: 'bi-building', text: item.CustomerName || '—' },
        item.CustomerReference && { icon: 'bi-tag', text: `Ref ${item.CustomerReference}` },
      ].filter(Boolean),
      actions: [{
        label: 'Open in KashFlow', icon: 'bi-box-arrow-up-right', external: true,
        href: (item) => `https://app.kashflow.com/#invoices/${encodeURIComponent(item.Number)}`,
      }],
      cards: ['amounts', 'dates', { key: 'lineitems', label: 'Items', view: __path.join('tailwindcss', 'partials', 'record', '_card-lineitems') }, { key: 'payments', label: 'Payments', view: __path.join('tailwindcss', 'partials', 'record', '_card-payments') }],
      other: false,
    },
    readLocals: async (item, req) => ({ relatedCustomer: await customerOf(item), ...(await lineItemRefs(item, req)), ...(await paymentMethodNames(item, 'invoice')) }),
  },
  location: {
    title: 'Locations',
    layout: 'rows',
    linkField: 'name',
    hideFields: ['_id', 'createdAt', 'updatedAt', 'uuid'],
    fieldOrder: ['name', 'address', 'city', 'postalCode', 'country', 'latitude', 'longitude'],
    sortField: 'name',
    sortOrder: 1,
    department: ['management'],
  },
  meta: {
    // meta stores internal app configuration (e.g. sync run IDs, feature flags).
    // It must never be exposed through any list, read, or edit route.
    deny: ['c', 'r', 'u', 'd', 'l'],
  },
  project: {
    fieldOrder: [
      'Number', 'Name', 'Status', 'CustomerCode', 'CustomerName',
      'Reference', 'Description', 'Note',
      'StartDate', 'EndDate',
      'ActualSalesAmount', 'ActualPurchasesAmount', 'WorkInProgressAmount',
      'TargetSalesAmount', 'TargetPurchasesAmount', 'AssociatedQuotesCount',
    ],
    title: 'Projects',
    layout: 'rows',
    linkField: 'Number',
    sortField: 'Number',
    sortOrder: -1,
    hideFields: ['_id', 'createdAt', 'updatedAt', 'uuid',
      // hcs-sync tracking fields — deleted projects are soft-deleted; lastSeenRun
      // records which sync run last touched the document
      'deletedAt', 'lastSeenRun',
      // Id — KashFlow's internal DB primary key; Number is the user-facing job reference
      'Id',
      // ExcludeVAT — KashFlow billing flag, not relevant to project progress tracking
      // ActualSalesVATAmount / ActualPurchasesVATAmount — VAT breakdowns of the totals
      // already shown via ActualSalesAmount / ActualPurchasesAmount
      // ActualJournalsAmount — manual journal adjustments, rarely used; shown on detail
      'ExcludeVAT', 'ActualSalesVATAmount', 'ActualPurchasesVATAmount', 'ActualJournalsAmount'],
    department: ['finance'],
    deny: ['c', 'u', 'd'],
    handlesDocuments: true,
    labelOverrides: {
      CustomerCode: 'Customer',
      CustomerName: 'Customer Name',
      Number: 'Job Ref',
      StartDate: 'Start',
      EndDate: 'End',
      ActualSalesAmount: 'Actual Sales',
      ActualPurchasesAmount: 'Actual Purchases',
      WorkInProgressAmount: 'WIP',
      TargetSalesAmount: 'Target Sales',
      TargetPurchasesAmount: 'Target Purchases',
      AssociatedQuotesCount: 'Quotes',
    },
    fieldTransforms: {
      CustomerCode: {
        fromModel: 'customer',
        matchField: 'Code',
        returnField: 'Name',
        linkTo: (matched) => linkTo('customer', matched),
      }
    },
    // KashFlow may store Status as a number (StatusName beside it): rows
    // read it in words, and tabs and the filter find either form.
    displayRow: withProjectStatus,
    tabMatch: (v, Model) => (PROJECT_STATUSES.includes(v) ? projectStatusFilter(v, Model) : null),
    filters: [
      { field: 'Status', label: 'Status', type: 'select', match: (v) => projectStatusFilter(v), options: [
        { label: 'Active', value: 'Active' },
        { label: 'Archived', value: 'Archived' },
        { label: 'Completed', value: 'Completed' },
      ]},
      { field: 'customer', label: 'customer', type: 'key', model: 'customer', fields: { CustomerCode: 'Code' } },
      { field: 'StartDate', label: 'Start Date', type: 'daterange' },
      { field: 'ActualSalesAmount', label: 'Actual Sales', type: 'numberrange' },
    ],
    tabsby: 'Status',
    tabsValues: [
      { value: 'all', label: 'All' },
      { value: 'Active', label: 'Active' },
      { value: 'Archived', label: 'Archived' },
      { value: 'Completed', label: 'Completed' }
    ],
    description: {
      manage: 'Manage projects and their documents.',
    },
    // The record page (recordPageService): synced from KashFlow, so no Edit;
    // the app keeps its documents (Upload in the header) and its sites.
    sections: [
      { key: 'dates', label: 'Dates', icon: 'bi-calendar3', fields: ['StartDate', 'EndDate', 'AssociatedQuotesCount'] },
      { key: 'money', label: 'Sales and purchases', icon: 'bi-cash-stack',
        fields: ['ActualSalesAmount', 'ActualPurchasesAmount', 'WorkInProgressAmount', 'TargetSalesAmount', 'TargetPurchasesAmount'] },
      { key: 'about', label: 'Description and note', icon: 'bi-card-text', fields: ['Description', 'Note'],
        empty: { text: 'No description or note in KashFlow.' } },
    ],
    page: {
      title: (item) => `#${item.Number} ${item.Name || 'Project'}`,
      status: 'Status',
      subtitle: (item, locals) => [
        locals.relatedCustomer
          ? { icon: 'bi-building', text: locals.relatedCustomer.Name, href: linkTo('customer', locals.relatedCustomer) }
          : (item.CustomerName && { icon: 'bi-building', text: item.CustomerName }),
        item.Reference && { icon: 'bi-tag', text: `Ref ${item.Reference}` },
      ].filter(Boolean),
      other: false,
      related: [{
        key: 'invoices', label: 'Invoices', icon: 'bi-receipt text-green-500',
        rows: (item, locals) => locals.relatedInvoices || [],
        viewAll: (item) => linkToList('invoice', { f_project: item.Number }),
        empty: 'No invoices on this project.',
        columns: [
          { label: 'Number', value: (r) => `#${r.Number}`, href: (r) => linkTo('invoice', r), mono: true },
          { label: 'Customer', value: (r) => r.CustomerName },
          { label: 'Issued', value: (r) => r.IssuedDate, format: 'date' },
          { label: 'Status', badge: (r) => r.Status },
          { label: 'Gross', value: (r) => r.GrossAmount, format: 'money', align: 'right' },
        ],
      }, {
        key: 'purchases', label: 'Purchases', icon: 'bi-bag text-amber-500',
        rows: (item, locals) => locals.relatedPurchases || [],
        viewAll: (item) => linkToList('purchase', { f_project: item.Number }),
        empty: 'No purchases on this project.',
        columns: [
          { label: 'Number', value: (r) => `#${r.Number}`, href: (r) => linkTo('purchase', r), mono: true },
          { label: 'Supplier', value: (r) => r.SupplierName },
          { label: 'Issued', value: (r) => r.IssuedDate, format: 'date' },
          { label: 'Status', badge: (r) => r.Status },
          { label: 'Gross', value: (r) => r.GrossAmount, format: 'money', align: 'right' },
        ],
      }, {
        key: 'quotes', label: 'Quotes', icon: 'bi-file-earmark-text text-blue-500',
        rows: (item, locals) => locals.relatedQuotes || [],
        viewAll: (item) => linkToList('quote', { f_project: item.Number }),
        empty: 'No quotes on this project.',
        columns: [
          { label: 'Number', value: (r) => `#${r.Number}`, href: (r) => linkTo('quote', r), mono: true },
          { label: 'Date', value: (r) => r.Date, format: 'date' },
          { label: 'Status', badge: (r) => r.Status },
          { label: 'Gross', value: (r) => r.GrossAmount, format: 'money', align: 'right' },
        ],
      }, {
        key: 'sites', label: 'Sites', icon: 'bi-geo-alt text-blue-500',
        rows: (item, locals) => locals.relatedSites || [],
        viewAll: (item) => linkToList('site', { f_project: item.Number }),
        empty: 'No sites linked to this project.',
        columns: [
          { label: 'Title', value: (r) => r.title, href: (r) => linkTo('site', r.uuid) },
          { label: 'Status', badge: (r) => r.status },
          { label: 'Start', value: (r) => r.startDate, format: 'date' },
          { label: 'End', value: (r) => r.endDate, format: 'date' },
        ],
      }],
    },
    readLocals: async (item) => {
      const [relatedCustomer, relatedSites] = await Promise.all([
        item.CustomerCode && mdb.REST?.customer
          ? mdb.REST.customer.findOne({ Code: item.CustomerCode }).select('uuid Name Code').lean()
          : null,
        mdb.INTERNAL?.site?.find({ projectId: item._id }).select('uuid title status startDate endDate').sort({ startDate: -1 }).lean() ?? [],
      ]);
      // The money on this job, by its number (on the record or one of its lines).
      const n = Number(item.Number);
      const onJob = Number.isFinite(n) ? onProject(n) : null;
      const [relatedInvoices, relatedPurchases, relatedQuotes] = onJob ? await Promise.all([
        mdb.REST?.invoice?.find(onJob).select('uuid Number CustomerName IssuedDate Status GrossAmount').sort({ Number: -1 }).limit(50).lean() ?? [],
        mdb.REST?.purchase?.find(onJob).select('uuid Number SupplierName IssuedDate Status GrossAmount').sort({ Number: -1 }).limit(50).lean() ?? [],
        mdb.REST?.quote?.find(onJob).select('uuid Number Date Status GrossAmount').sort({ Number: -1 }).limit(50).lean() ?? [],
      ]) : [[], [], []];
      return { relatedCustomer, relatedSites, relatedInvoices, relatedPurchases, relatedQuotes };
    },
  },
  quote: {
    title: 'Quotes',
    linkField: 'Number',
    // Quotes are synced read-only from KashFlow — deny all writes from the app.
    hideFields: ['_id', 'createdAt', 'updatedAt', 'uuid',
      // Arrays / objects — line item and address detail shown on the quote detail view
      'LineItems', 'Addresses', 'DeliveryAddresses', 'UseCustomDeliveryAddress',
      // Id — KashFlow DB primary key; Number is the user-facing quote reference
      // HomeCurrencyGrossAmount — exchange-rate conversion, not needed for GBP accounts
      // FileCount — attachment count, shown on detail view
      // IsEmailSent — KashFlow emailing flag, not relevant in the app
      // SuppressAmount — print-layout flag to hide amounts on the printed quote
      'Id', 'HomeCurrencyGrossAmount', 'FileCount', 'IsEmailSent', 'SuppressAmount',
      // ProjectNumber/Name — duplicated from KashFlow; the project list is the source of truth
      // Permalink — KashFlow-hosted quote PDF URL
      // PreviousNumber/NextNumber — quote revision chain links used in KashFlow's UI
      'ProjectNumber', 'ProjectName', 'Permalink', 'PreviousNumber', 'NextNumber'],
    fieldOrder: ['Number', 'CustomerId', 'CustomerName', 'CustomerCode', 'CustomerReference',
      'Date', 'GrossAmount', 'NetAmount', 'VATAmount',
      'Status', 'Category', 'Currency'],
    sortField: 'Number',
    sortOrder: -1,
    department: ['finance'],
    deny: ['c', 'u', 'd'],
    filters: [
      { field: 'Status', label: 'Status', type: 'select', options: [
        { label: 'Outstanding', value: 'Outstanding' },
        { label: 'Accepted', value: 'Accepted' },
        { label: 'Declined', value: 'Declined' },
        { label: 'Draft', value: 'Draft' },
        { label: 'Cancelled', value: 'Cancelled' },
      ]},
      BY_CUSTOMER, BY_PROJECT,
      { field: 'Date', label: 'Date', type: 'daterange' },
      { field: 'GrossAmount', label: 'Gross Amount', type: 'numberrange' },
    ],
    tabsby: 'Category.Name',
    tabsDynamic: true,
    labelOverrides: {
      Number: 'Quote Ref',
      CustomerId: 'Customer',
      NetAmount: 'Net',
      VATAmount: 'VAT',
      GrossAmount: 'Gross',
    },
    fieldTransforms: {
      CustomerId: {
        fromModel: 'customer',
        matchField: 'Id',
        returnField: 'Name',
        linkTo: (matched) => linkTo('customer', matched)
      }
    },
    // The record page (recordPageService): synced from KashFlow, so no Edit.
    sections: [
      { key: 'amounts', label: 'Amounts', icon: 'bi-cash-stack', fields: ['NetAmount', 'VATAmount', 'GrossAmount', 'Date'] },
    ],
    page: {
      title: (item) => `Quote #${item.Number}`,
      status: 'Status',
      badges: (item) => [item.Category?.Name && { text: item.Category.Name, tone: 'blue' }].filter(Boolean),
      subtitle: (item, locals) => [
        locals.relatedCustomer
          ? { icon: 'bi-building', text: locals.relatedCustomer.Name, href: linkTo('customer', locals.relatedCustomer) }
          : { icon: 'bi-building', text: item.CustomerName || '—' },
        item.CustomerReference && { icon: 'bi-tag', text: `Ref ${item.CustomerReference}` },
      ].filter(Boolean),
      actions: [{
        label: 'Open in KashFlow', icon: 'bi-box-arrow-up-right', external: true,
        href: (item) => `https://app.kashflow.com/#quotes/${encodeURIComponent(item.Number)}`,
      }],
      cards: ['amounts', { key: 'lineitems', label: 'Items', view: __path.join('tailwindcss', 'partials', 'record', '_card-lineitems') }],
      other: false,
    },
    readLocals: async (item, req) => ({ relatedCustomer: await customerOf(item), ...(await lineItemRefs(item, req)) }),
  },
  purchase: {
    title: 'Purchases',
    linkField: 'Number',
    // Purchases are synced read-only from KashFlow — deny all writes from the app.
    hideFields: ['_id', 'createdAt', 'updatedAt', 'uuid',
      // Arrays / objects — line item breakdown shown on purchase detail view
      'LineItems',
      // ReadableString — KashFlow-generated human summary, superseded by our own rendering
      // CISRCNet/Vat — CIS reverse charge sub-totals, shown on the CIS returns pages
      'ReadableString', 'CISRCNetAmount', 'CISRCVatAmount',
      // Navigation / print fields (same pattern as invoice)
      'Permalink', 'PreviousNumber', 'NextNumber',
      // IsCISReverseCharge — boolean flag; the CIS module reads this separately
      // Type — always 'Purchase' for this collection, no value in showing it
      // SupplierCode — internal KashFlow code; SupplierName is shown in the list
      'IsCISReverseCharge', 'Type', 'SupplierCode',
      // StockManagementApplicable — KashFlow inventory flag, not used in this workflow
      // ProjectName/Number — available via the project list; duplicated here by KashFlow
      // AdditionalFieldValue — custom field placeholder, always empty in practice
      'StockManagementApplicable', 'ProjectName', 'ProjectNumber', 'AdditionalFieldValue',
      // SupplierId — KashFlow integer FK; SupplierName is the display value
      // FileCount — attachment count, shown on detail view
      // HomeCurrencyGrossAmount — exchange-rate conversion, not relevant for GBP accounts
      'SupplierId', 'FileCount', 'HomeCurrencyGrossAmount',
      // IsWhtDeductionToBeApplied — WHT flag handled by CIS module, not the purchase list
      // Id — KashFlow DB primary key, Number is the user-facing reference
      // IsEmailSent — KashFlow emailing flag, irrelevant in the app
      'IsWhtDeductionToBeApplied', 'Id', 'IsEmailSent',
      // ProjectGrossAmount — project-level roll-up, shown on project detail not purchase list
      // TradeBorderType — EC trade classification, not relevant for UK domestic purchases
      // VATReturnId — links to KashFlow VAT return; the VAT module handles this separately
      'ProjectGrossAmount', 'TradeBorderType', 'VATReturnId',
      // hcs-sync tracking fields — internal to the sync process, not user-facing
      'deletedAt', 'lastSeenRun', 'createdByRunId',
      // Currency — object type (Mixed), always GBP; OverdueDays — computed nightly by KashFlow
      // number — lowercase duplicate of Number (data quality issue in older syncs)
      // SubmissionDate/TaxMonth/TaxYear — CIS submission fields, shown on the CIS returns pages
      // PurchaseInECMemberState — EC VAT flag, not relevant for CIS/domestic workflow
      'Currency', 'number', 'OverdueDays', 'SubmissionDate', 'TaxMonth', 'TaxYear',
      'PurchaseInECMemberState'],
    fieldOrder: ['Number', 'SupplierName', 'SupplierReference', 'GrossAmount', 'NetAmount', 'VATAmount', 'Status', 'TotalPaidAmount', 'IssuedDate', 'DueAmount', 'DueDate', 'PaidDate'],
    strictOrder: true,
    searchFields: ['Number', 'SupplierName', 'SupplierCode', 'SupplierReference'],
    sortField: 'Number',
    sortOrder: -1,
    department: ['finance'],
    deny: ['c', 'u', 'd'],
    // Tabs give one-click access to the most common status filters
    tabsby: 'Status',
    tabsValues: MONEY_STATUS_TABS([{ value: 'Cancelled', label: 'Cancelled' }]),
    tabMatch: (v) => (v === 'Unpaid' ? moneyStatusFilter(v) : null),
    filters: [
      moneyStatusSelect([{ label: 'Cancelled', value: 'Cancelled' }]),
      BY_SUPPLIER, BY_PROJECT,
      { field: 'IssuedDate', label: 'Issued Date', type: 'daterange' },
      { field: 'GrossAmount', label: 'Gross Amount', type: 'numberrange' },
    ],
    labelOverrides: {
      Number: 'KashFlow Number',
      PaymentLines: 'Payments',
      NetAmount: 'Net',
      VATAmount: 'VAT',
      GrossAmount: 'Gross',
      TotalPaidAmount: 'Paid',
      IssuedDate: 'Issued',
      DueDate: 'Due',
      PaidDate: 'Paid Date',
      SupplierId: 'Supplier',
      syncedAt: 'Last Synced',
      detailSyncedAt: 'Detail Last Synced',
    },
    fieldTransforms: {
      SupplierId: {
        fromModel: 'supplier',
        matchField: 'Id',
        returnField: 'Name',
        linkTo: (matched) => linkTo('supplier', matched)
      }
    },
    // The record page (recordPageService): synced from KashFlow, so no Edit.
    sections: [
      { key: 'amounts', label: 'Amounts', icon: 'bi-cash-stack', fields: ['NetAmount', 'VATAmount', 'GrossAmount', 'TotalPaidAmount'] },
      { key: 'dates', label: 'Dates', icon: 'bi-calendar3', fields: ['IssuedDate', 'DueDate', 'PaidDate', 'DueAmount'] },
    ],
    page: {
      title: (item) => `Purchase #${item.Number}`,
      status: 'Status',
      badges: (item, locals) => {
        const rate = locals.relatedSupplier?.WithholdingTaxRate;
        return rate != null && Number(rate) >= 0 ? [{ text: `CIS ${rate}%`, tone: 'green' }] : [];
      },
      subtitle: (item, locals) => [
        locals.relatedSupplier
          ? { icon: 'bi-box-seam', text: locals.relatedSupplier.Name, href: linkTo('supplier', locals.relatedSupplier) }
          : { icon: 'bi-box-seam', text: item.SupplierName || '—' },
        item.SupplierReference && { icon: 'bi-tag', text: `Ref ${item.SupplierReference}` },
      ].filter(Boolean),
      actions: [
        {
          label: 'View Document', icon: 'bi-file-earmark-text',
          show: (ctx) => !!ctx.locals.paperlessDoc,
          href: (item, ctx) => `/paperless/ocr/${encodeURIComponent(ctx.locals.paperlessDoc.paperlessId)}`,
        },
        {
          label: 'Open in KashFlow', icon: 'bi-box-arrow-up-right', external: true,
          href: (item) => `https://app.kashflow.com/#purchases/${encodeURIComponent(item.Number)}`,
        },
      ],
      cards: ['amounts', 'dates', { key: 'lineitems', label: 'Items', view: __path.join('tailwindcss', 'partials', 'record', '_card-lineitems') }, { key: 'payments', label: 'Payments', view: __path.join('tailwindcss', 'partials', 'record', '_card-payments') }],
      other: false,
    },
    readLocals: async (item, req) => {
      const supSel = 'uuid Name Code WithholdingTaxRate';
      const supplier = !mdb.REST?.supplier ? null
        : (item.SupplierId != null ? await mdb.REST.supplier.findOne({ Id: item.SupplierId }).select(supSel).lean() : null)
          || (item.SupplierCode ? await mdb.REST.supplier.findOne({ Code: item.SupplierCode }).select(supSel).lean() : null);
      // Paperless document that was sent to KashFlow as this purchase (PICP linkage).
      // Only surface the link to people who can open /paperless/ocr (Documents view).
      let paperlessDoc = null;
      if (rbac.hasGroup(req?.user, 'documents', 'view') && mdb.PAPERLESS?.OcrDocument) {
        const or = [];
        if (item.Id != null) or.push({ kashflowPurchaseId: item.Id });
        if (item.Number != null) or.push({ kashflowPurchaseNumber: item.Number });
        if (or.length) {
          paperlessDoc = await mdb.PAPERLESS.OcrDocument.findOne({ $or: or, deletedInPaperlessAt: null })
            .select('paperlessId title').lean();
        }
      }
      // Line items' projects and nominals by name (shared with invoices and quotes).
      const { lineItemProjects, lineItemNominals } = await lineItemRefs(item, req);
      return { relatedSupplier: supplier, paperlessDoc, lineItemProjects, lineItemNominals, ...(await paymentMethodNames(item, 'purchase')) };
    },
  },
  session: {
    // Raw Express session documents — contain auth tokens, CSRF state and TOTP
    // session data. Must never be exposed through any route under any circumstance.
    deny: ['c', 'r', 'u', 'd', 'l'],
  },
  subcontractor: {
    // Alias of the supplier collection — subcontractors are suppliers with CIS details
    // (registered under the Construction Industry Scheme); see baseFilter.
    // Using an alias means we avoid a separate collection while still giving CIS users
    // a focused view with CIS-relevant fields prominently shown.
    aliasOf: 'supplier',
    layout: 'rows',
    basePath: 'supplier',
    // A subcontractor is a supplier with CIS details: withholding tax applied in KashFlow,
    // a CIS rate set in hcs-app (Edit CIS details), or HMRC references recorded
    // (cisService.cisSupplierQuery — the one definition used app-wide).
    // History: { Subcontractor: true } was unreliable (KashFlow doesn't always set it), and
    // { WithholdingTaxRate: { $gte: 0 } } matched almost every supplier because KashFlow
    // stores 0 for suppliers that aren't in CIS at all, so it matched nearly every supplier.
    baseFilter: cisSupplierQuery(),
    title: 'Subcontractors',
    linkField: 'Name',
    hideFields: ['_id', 'createdAt', 'updatedAt', 'uuid',
      // Nested objects / arrays — too complex for a list row
      'PaymentTerms', 'Currency', 'Contacts', 'Address', 'DeliveryAddresses',
      'BankAccount', 'WithholdingTaxReferences', 'CISDetailsSetAt', 'CISDetailsSetBy',
      // KashFlow UI / print-layout flags not relevant in the CIS context
      'Website', 'DefaultPdfTheme', 'PaymentMethod', 'SourceName', 'TradeBorderType',
      'UsesDefaultPdftTheme', 'CreateSupplierCodeIfDuplicate', 'CreateSupplierNameIfEmptyOrNull',
      // VAT / billing fields — subcontractors are managed under CIS, not standard VAT billing
      'ApplyWithholdingTax', 'BilledNetAmount', 'BilledVatAmount', 'DefaultVatRate',
      'DoesSupplierHasTransactionsInVATReturn', 'IsCISReverseCharge', 'IsVatRateEnabled', 'VatExempt',
      // Id — KashFlow DB primary key, Code is the user-facing identifier
      // IsRegisteredInEC — EC VAT flag, not relevant for CIS domestic subcontractors
      // IsArchived — subcontractor list always shows active; filtered via baseFilter
      'Id', 'IsRegisteredInEC', 'IsArchived',
      // Subcontractor / IsSubcontractor — legacy boolean flags replaced by WithholdingTaxRate
      // CISRate / CISNumber — hcs-app-managed CIS detail, shown on the subcontractor detail
      // view and the CIS dashboard; not needed in the summary list
      'Subcontractor', 'IsSubcontractor', 'CISRate', 'CISNumber'],
    fieldOrder: ['Name', 'Code', 'WithholdingTaxRate', 'Note', 'OutstandingBalance', 'TotalPaidAmount', 'VatNumber'],
    labelOverrides: {
      WithholdingTaxRate: 'WHT Rate',
      OutstandingBalance: 'Outstanding',
      TotalPaidAmount: 'Total Paid',
      VatNumber: 'VAT No.',
    },
    searchFields: ['Name', 'Code'],
    sortField: 'Name',
    sortOrder: 1,
    department: ['construction-industry-scheme'],
    deny: ['c', 'u', 'd'],
    // WithholdingTaxRate is a Number — tab values are cast to numbers by the controller
    tabsby: 'WithholdingTaxRate',
    tabsValues: [
      { value: 'all', label: 'All' },
      { value: '0', label: '0%' },
      { value: '20', label: '20%' },
      { value: '30', label: '30%' },
    ],
    filters: [
      { field: 'WithholdingTaxRate', label: 'WHT Rate', type: 'select', options: [
        { label: '0%', value: 0 },
        { label: '20%', value: 20 },
        { label: '30%', value: 30 },
      ]},
      { field: 'OutstandingBalance', label: 'Outstanding', type: 'numberrange' },
    ],
    headerActions: [
      { label: 'Edit CIS Details', href: '/subcontractor/assign', icon: 'bi bi-pencil-square' },
    ],
    description: {
      manage: 'Manage subcontractors (suppliers with CIS details).',
    },
  },
  supplier: {
    title: 'Suppliers',
    layout: 'rows',
    linkField: 'Name',
    // Suppliers are synced read-only from KashFlow — deny all writes from the app.
    hideFields: ['_id', 'createdAt', 'updatedAt', 'uuid',
      // Nested objects / arrays — address and contact detail is on the supplier detail view
      'PaymentTerms', 'Currency', 'Contacts', 'Address', 'DeliveryAddresses',
      'WithholdingTaxReferences', 'BankAccount', 'CISDetailsSetAt', 'CISDetailsSetBy',
      // KashFlow UI / print-layout flags — only meaningful inside KashFlow
      'Website', 'DefaultPdfTheme', 'PaymentMethod', 'SourceName', 'TradeBorderType',
      'UsesDefaultPdftTheme', 'CreateSupplierCodeIfDuplicate', 'CreateSupplierNameIfEmptyOrNull',
      // Billing / VAT sub-fields — BilledNet/Vat are KashFlow-computed totals that duplicate
      // OutstandingBalance; DefaultVatRate and IsVatRateEnabled are supplier-level VAT overrides
      // that are only relevant when raising purchases in KashFlow, not when reviewing them here
      'ApplyWithholdingTax', 'BilledNetAmount', 'BilledVatAmount', 'DefaultVatRate',
      'DoesSupplierHasTransactionsInVATReturn', 'IsCISReverseCharge', 'IsVatRateEnabled', 'VatExempt',
      // Id — KashFlow DB primary key; Code is the user-facing supplier reference
      'Id',
      // CIS-specific fields shown on the subcontractor alias view instead;
      // showing them here would confuse non-CIS suppliers
      'Subcontractor', 'IsSubcontractor', 'CISRate', 'CISNumber'],
    fieldOrder: [
      'Name', 'Code', 'Note',
      'OutstandingBalance', 'TotalPaidAmount',
      'WithholdingTaxRate', 'IsArchived',
      'VatNumber', 'CreatedDate', 'FirstPurchaseDate', 'LastPurchaseDate', 'LastUpdatedDate',
      'DefaultNominalCode', 'IsRegisteredInEC', 'CreateSupplierCodeIfDuplicate', 'CreateSupplierNameIfEmptyOrNull', 'UniqueEntityNumber',
    ],
    labelOverrides: {
      OutstandingBalance: 'Outstanding',
      TotalPaidAmount: 'Total Paid',
      WithholdingTaxRate: 'WHT Rate',
      VatNumber: 'VAT No.',
      DefaultNominalCode: 'Nominal',
      FirstPurchaseDate: 'First Purchase',
      LastPurchaseDate: 'Last Purchase',
    },
    // The record page (recordPageService). Suppliers are synced from KashFlow,
    // so the cards have no Edit; a subcontractor's CIS details are changed on
    // /subcontractor/assign. The subcontractor list is an alias of this model,
    // so this page serves both.
    sections: [
      { key: 'balances', label: 'Balances', icon: 'bi-cash-coin', fields: ['OutstandingBalance', 'TotalPaidAmount', 'FirstPurchaseDate', 'LastPurchaseDate'] },
      { key: 'note', label: 'Note', icon: 'bi-card-text', fields: ['Note'], empty: { text: 'No note in KashFlow.' } },
    ],
    page: {
      title: 'Name',
      status: false,
      badges: (item) => [
        item.IsArchived ? { text: 'Archived', tone: 'gray' } : { text: 'Active', tone: 'green' },
        item.WithholdingTaxRate != null && Number(item.WithholdingTaxRate) >= 0 && { text: `CIS ${item.WithholdingTaxRate}%`, tone: 'green' },
      ].filter(Boolean),
      subtitle: (item) => [
        item.Code && { icon: 'bi-hash', text: item.Code },
        item.VatNumber && { text: `VAT ${item.VatNumber}` },
        item.DefaultNominalCode != null && { text: `Nominal ${item.DefaultNominalCode}` },
      ].filter(Boolean),
      actions: [
        {
          label: 'Attendance', icon: 'bi-calendar-week',
          show: (ctx) => ctx.item.WithholdingTaxRate != null && Number(ctx.item.WithholdingTaxRate) >= 0
            && typeof ctx.canRoute === 'function' && ctx.canRoute('/attendance/person'),
          href: (item) => `/attendance/person/subcontractor/${encodeURIComponent(item.uuid)}`,
        },
        {
          label: 'Edit CIS Details', icon: 'bi-pencil-square', primary: true,
          show: (ctx) => ctx.item.WithholdingTaxRate != null && Number(ctx.item.WithholdingTaxRate) >= 0,
          href: (item) => `/subcontractor/assign?supplier=${encodeURIComponent(item.uuid || '')}`,
        },
      ],
      cards: ['balances', 'note', { key: 'cis', label: 'CIS calendars', view: __path.join('tailwindcss', 'supplier', '_card-cis-calendars') }],
      other: false,
      related: [{
        key: 'purchases', label: 'Purchases', icon: 'bi-receipt text-green-500',
        rows: (item) => (Array.isArray(item.purchases) ? item.purchases : []),
        viewAll: (item) => linkToList('purchase', { f_supplier: item.Code }),
        empty: 'No purchases found for this supplier.',
        columns: [
          { label: 'Number', value: (p) => p.Number, href: (p) => `https://app.kashflow.com/#purchases/${encodeURIComponent(p.Number)}`, external: true },
          { label: 'Reference', value: (p) => p.SupplierReference || '—', href: (p) => linkTo('purchase', p) },
          { label: 'Issued', value: (p) => p.IssuedDate, format: 'date' },
          { label: 'Status', badge: (p) => p.Status },
          { label: 'Net', value: (p) => p.NetAmount, format: 'money', align: 'right' },
          { label: 'VAT', value: (p) => p.VATAmount, format: 'money', align: 'right' },
          { label: 'Gross', value: (p) => p.GrossAmount, format: 'money', align: 'right' },
        ],
      }],
    },
    sortField: 'Name',
    sortOrder: 1,
    department: ['finance', 'construction-industry-scheme'],
    deny: ['c', 'u', 'd'],
    // IsArchived is Boolean — controller casts 'true'/'false' strings to boolean for the query
    tabsby: 'IsArchived',
    tabsValues: [
      { value: 'all', label: 'All' },
      { value: 'false', label: 'Active' },
      { value: 'true', label: 'Archived' },
    ],
    filters: [
      { field: 'IsArchived', label: 'Status', type: 'boolean', falseLabel: 'Active', trueLabel: 'Archived' },
      { field: 'WithholdingTaxRate', label: 'WHT Rate', type: 'select', options: [
        { label: 'None', value: '' },
        { label: '0%', value: 0 },
        { label: '20%', value: 20 },
        { label: '30%', value: 30 },
      ]},
      { field: 'OutstandingBalance', label: 'Outstanding', type: 'numberrange' },
    ],
    description: {
      manage: 'Manage suppliers and subcontractors.',
    },
    // Also serves the subcontractor alias (basePath 'supplier').
  },
  task: {
    title: 'Tasks',
    layout: 'rows',
    linkField: 'title',
    hideFields: ['_id', 'createdAt', 'updatedAt', 'uuid', 'description', 'completedBy', 'nextSpawnedAt', 'systemKey', 'closesItself'],
    fieldOrder: ['title', 'userId', 'dueDate', 'priority', 'source', 'recurrence', 'completed', 'completedAt', 'autoResolved', 'siteId'],
    // Everything the task cards in listTable.ejs read, so they keep working
    // whichever columns the list shows (Overview settings can change those),
    // and for tasks completed before 6.58.0, which have no completedAt/autoResolved.
    rowFields: ['title', 'dueDate', 'priority', 'source', 'recurrence', 'completed', 'completedAt', 'autoResolved', 'closesItself'],
    sortField: 'dueDate',
    sortOrder: 1,
    department: ['human-resources'],
    // completed is Boolean — controller casts 'true'/'false' strings to boolean for the query
    tabsby: 'completed',
    tabsValues: [
      { value: 'all', label: 'All' },
      { value: 'false', label: 'Pending' },
      { value: 'true', label: 'Done' },
    ],
    filters: [
      { field: 'source', label: 'Origin', type: 'select', options: [
        { label: 'Manual', value: 'manual' },
        { label: 'System', value: 'system' },
      ]},
      { field: 'priority', label: 'Priority', type: 'select', options: [
        { label: 'High', value: 'high' },
        { label: 'Normal', value: 'normal' },
        { label: 'Low', value: 'low' },
      ]},
    ],
    labelOverrides: {
      userId: 'Assignee',
      siteId: 'Site',
      dueDate: 'Due Date',
      priority: 'Priority',
      source: 'Origin'
    },
    fieldTransforms: {
      userId: {
        fromModel: 'user',
        matchField: '_id',
        returnField: 'username',
        linkTo: (matched) => linkTo('user', matched.uuid)
      },
      siteId: {
        fromModel: 'site',
        matchField: '_id',
        returnField: 'title',
        linkTo: (matched) => linkTo('site', matched.uuid)
      }
    }
  },
  user: {
    title: 'Users',
    description: 'Who can sign in: add people, set their role and job roles, and manage their sign-in and 2FA.',
    linkField: 'username',
    hideFields: ['_id', 'createdAt', 'updatedAt', 'uuid',
      // Security-sensitive fields — must never appear in any list or table output
      'password',          // bcrypt hash
      'totpSecret',        // AES-256-CBC encrypted TOTP seed
      'totpEnabled',       // 2FA status — shown on the user detail view only
      'passkeys',          // WebAuthn credentials — managed via Sign-in security card
      'emailVerificationToken', 'emailVerificationExpires',  // short-lived tokens
      // customPermissions — complex per-user RBAC overrides; managed via the admin UI
      'customPermissions'],
    fieldOrder: ['username', 'email', 'emailVerified', 'role', 'employeeId', 'subcontractorId', 'clientId'],
    sortField: 'username',
    sortOrder: 1,
    // Admin, not HR. HR manages *employees*; this manages *login accounts* —
    // the same people, but a different noun and a different audience. Every
    // route behind it is already `ensureRole:admin`, and the landing page's
    // own admin overview is captioned "Users, roles & 2FA", so filing it under
    // HR was the only thing saying otherwise.
    department: ['admin'],
    // Filter by role — useful for quickly seeing all admins, employees, subcontractors etc.
    tabsby: 'role',
    tabsValues: [
      { value: 'all', label: 'All' },
      { value: 'admin', label: 'Admin' },
      { value: 'accountant', label: 'Accountant' },
      { value: 'employee', label: 'Employee' },
      { value: 'subcontractor', label: 'Subcontractor' },
      { value: 'client', label: 'Client' },
      { value: 'hmrc', label: 'HMRC' },
      // External read-only accountant. Without a tab here the role exists and
      // is assignable but its users are invisible on every tab except "All".
      { value: 'auditor', label: 'Auditor' },
      { value: 'none', label: 'None' },
    ],
    labelOverrides: {
      employeeId: 'Employee',
      subcontractorId: 'Subcontractor',
      clientId: 'Client'
    },
    fieldTransforms: {
      employeeId: {
        fromModel: 'employee',
        matchField: '_id',
        returnField: 'name',
        linkTo: (matched) => linkTo('employee', matched.uuid)
      },
      subcontractorId: {
        fromModel: 'supplier',
        matchField: '_id',
        returnField: 'Name',
        linkTo: (matched) => linkTo('supplier', matched)
      },
      clientId: {
        fromModel: 'customer',
        matchField: '_id',
        returnField: 'Name',
        linkTo: (matched) => linkTo('customer', matched)
      }
    }
  },
  employeeHoliday: {
    title: 'Employee Holiday',
    // Stated explicitly: `listPath` (tile) defaults to camelCase while the
    // route is lowercased, so these matched only because Express routing is
    // case-insensitive by default.
    listPath: '/employeeholidays',
    // Show periodStart as the clickable link into the record
    linkField: 'periodStart',
    hideFields: ['_id', 'createdAt', 'updatedAt', 'uuid'],
    fieldOrder: [
      'employeeId',
      'periodStart', 'periodEnd',
      'entitlementType', 'entitlementDays', 'entitlementHours',
      'carryOverDays', 'carryOverHours',
      'accrualMethod', 'accrualPercent',
      'accruedDays', 'accruedHours',
      'takenDays', 'takenHours',
      'bankHolidaysCounted',
      'notes'
    ],
    sortField: 'periodStart',
    sortOrder: -1,
    department: ['human-resources', 'payroll'],
    labelOverrides: {
      employeeId: 'Employee',
      entitlementDays: 'Entitlement (Days)',
      entitlementHours: 'Entitlement (Hours)',
      carryOverDays: 'Carry Over (Days)',
      carryOverHours: 'Carry Over (Hours)',
      accrualMethod: 'Accrual Method',
      accrualPercent: 'Accrual %',
      accruedDays: 'Accrued (Days)',
      accruedHours: 'Accrued (Hours)',
      takenDays: 'Taken (Days)',
      takenHours: 'Taken (Hours)',
      bankHolidaysCounted: 'Includes Bank Holidays'
    },
    fieldTransforms: {
      employeeId: {
        fromModel: 'employee',
        matchField: '_id',
        returnField: 'name',
        linkTo: (matched) => linkTo('employee', matched.uuid)
      }
    },
    description: {
      create: 'Create a new employee holiday entitlement/accrual record.',
      manage: 'Manage employee holiday entitlement and accrual records.',
    },
  },
  holidayRequest: {
    title: 'Holiday Requests',
    description: { manage: 'Review, approve and reject employee holiday requests.' },
    // Stated explicitly: `listPath` (tile) defaults to camelCase while the
    // route is lowercased, so these matched only because Express routing is
    // case-insensitive by default.
    listPath: '/holidayrequests',
    linkField: 'startDate',
    hideFields: ['_id', 'createdAt', 'updatedAt', 'uuid'],
    fieldOrder: [
      'employeeId', 'startDate', 'endDate', 'daysRequested',
      'leaveType', 'status', 'reason', 'reviewedBy', 'reviewedAt', 'reviewNotes',
    ],
    sortField: 'startDate',
    sortOrder: -1,
    // Both: HR administers holiday, management approves it. Two workflows over
    // one list, which is a reason to appear twice rather than a duplication.
    department: ['human-resources', 'management'],
    labelOverrides: {
      employeeId: 'Employee',
      startDate: 'From',
      endDate: 'To',
      daysRequested: 'Days',
      leaveType: 'Type',
      reviewedBy: 'Reviewed By',
      reviewedAt: 'Reviewed At',
      reviewNotes: 'Review Notes',
    },
    fieldTransforms: {
      employeeId: {
        fromModel: 'employee',
        matchField: '_id',
        returnField: 'name',
        linkTo: (matched) => linkTo('employee', matched.uuid)
      },
      reviewedBy: {
        fromModel: 'user',
        matchField: '_id',
        returnField: 'username',
      },
    },
    tabsby: 'status',
    tabsValues: [
      { value: 'all', label: 'All' },
      { value: 'pending', label: 'Pending' },
      { value: 'approved', label: 'Approved' },
      { value: 'rejected', label: 'Rejected' },
      { value: 'cancelled', label: 'Cancelled' },
    ],
    description: {
      create: 'Submit a holiday request for approval.',
      manage: 'Review, approve and reject employee holiday requests.',
    },
  },
  vehicle: {
    title: 'Vehicles',
    // Narrowed to one person from their leaver checklist (f_employeeId=<their uuid>).
    filters: [{ field: 'employeeId', model: 'employee', label: 'person', type: 'ref' }],
    layout: 'rows',
    description: {
      create: 'Register a new vehicle in the fleet.',
      manage: 'Manage company fleet vehicles, compliance dates and assignments.',
    },
    linkField: 'registrationNumber',
    hideFields: ['_id', 'createdAt', 'updatedAt', 'uuid', 'lastMileageUpdate'],
    // listOnlyHideFields: off the list only. hideFields also takes a field off
    // the create/edit form and drops it on save, so these could not be entered.
    listOnlyHideFields: [
      // Chassis / mechanical identifiers — important for records but too granular for
      // the fleet overview list; shown on the vehicle detail view
      'vin', 'engineNumber',
      // Certificate/policy numbers — reference data kept in the detail view
      'motCertificateNumber', 'insurancePolicyNumber',
      // Financial detail — cost fields are on the vehicle detail / finance reports
      'insuranceCost', 'purchasePrice', 'leaseMonthlyCost', 'leaseProvider',
      // Load specification — only relevant for HGV compliance, not the fleet summary
      'grossWeight', 'payload',
      // Service mileage thresholds — the vehicleComplianceService checks these
      // automatically; they are shown on the vehicle detail and service history
      'lastServiceMileage', 'nextServiceDueMileage',
      // notes — free-text field, shown on the detail view
      'notes'],
    fieldOrder: [
      'registrationNumber', 'make', 'model', 'year', 'color',
      'fuelType', 'bodyType', 'transmission', 'engineSize',
      'currentMileage', 'availabilityStatus', 'vehicleUsage',
      'employeeId', 'subcontractorId', 'projectId', 'assignedDepartment',
      'ownershipStatus', 'purchaseDate', 'leaseExpiryDate',
      'insuranceProvider', 'insuranceExpiryDate',
      'motExpiryDate', 'roadTaxExpiryDate', 'roadTaxAmount',
      'lastServiceDate', 'nextServiceDueDate'
    ],
    sortField: 'registrationNumber',
    sortOrder: 1,
    department: ['maintenance'],
    tabsby: 'availabilityStatus',
    tabsValues: [
      { value: 'all', label: 'All' },
      { value: 'Available', label: 'Available' },
      { value: 'In Use', label: 'In Use' },
      { value: 'Under Maintenance', label: 'Maintenance' },
      { value: 'Out of Service', label: 'Out of Service' },
      { value: 'Disposed', label: 'Disposed' }
    ],
    labelOverrides: {
      registrationNumber: 'Reg',
      employeeId: 'Assigned Employee',
      subcontractorId: 'Assigned Subcontractor',
      projectId: 'Project',
      currentMileage: 'Mileage',
      availabilityStatus: 'Status',
      vehicleUsage: 'Usage',
      ownershipStatus: 'Ownership',
      motExpiryDate: 'MOT Expiry',
      insuranceExpiryDate: 'Insurance Expiry',
      roadTaxExpiryDate: 'Tax Expiry',
      roadTaxAmount: 'Tax Cost',
      insuranceCost: 'Insurance Cost',
      lastServiceDate: 'Last Service',
      nextServiceDueDate: 'Next Service Due',
      assignedDepartment: 'Department'
    },
    fieldTransforms: {
      employeeId: {
        fromModel: 'employee',
        matchField: '_id',
        returnField: 'name',
        linkTo: (matched) => linkTo('employee', matched.uuid)
      },
      subcontractorId: {
        fromModel: 'supplier',
        matchField: '_id',
        returnField: 'Name',
        linkTo: (matched) => linkTo('supplier', matched)
      },
      projectId: {
        fromModel: 'project',
        matchField: ['_id', 'Id'],
        returnField: 'Name',
        linkTo: (matched) => linkTo('project', matched)
      }
    },
    // The record page (recordPageService); the cards are the sections in
    // CRUDControllerConfig, the logs are related tables.
    page: {
      title: 'registrationNumber',
      status: 'availabilityStatus',
      badges: (item) => (item.vehicleUsage ? [{ text: item.vehicleUsage, tone: 'blue' }] : []),
      subtitle: (item) => [
        { text: [item.make, item.model, item.year].filter(Boolean).join(' ') },
        item.color && { text: item.color },
        { text: [item.fuelType, item.bodyType, item.transmission, item.engineSize].filter(Boolean).join(' · ') },
      ].filter((x) => x && x.text),
      actions: [
        { label: 'Log Fuel', icon: 'bi-fuel-pump', primary: true, href: (item) => linkTo('vehicleFuelLog', null, 'create', { query: { vehicleId: item._id } }) },
        { label: 'Log Trip', icon: 'bi-car-front', href: (item) => linkTo('vehicleMileageLog', null, 'create', { query: { vehicleId: item._id } }) },
        { label: 'Log Service', icon: 'bi-wrench-adjustable', href: (item) => linkTo('vehicleService', null, 'create', { query: { vehicleId: item._id } }) },
      ],
      other: false,
      related: [
        { key: 'services', label: 'Service History', icon: 'bi-wrench-adjustable text-violet-500',
          rows: (item) => item.serviceHistory, empty: 'No service records yet.',
          columns: [
            { label: 'Date', value: (r) => r.date, format: 'date', href: (r) => linkTo('vehicleService', r.uuid) },
            { label: 'Type', value: (r) => r.serviceType },
            { label: 'Provider', value: (r) => r.provider },
            { label: 'Status', badge: (r) => r.status },
            { label: 'Mileage', value: (r) => r.mileageAtService, format: 'number', align: 'right' },
            { label: 'Cost', value: (r) => (Number(r.totalCost) > 0 ? r.totalCost : null), format: 'money', align: 'right' },
            { label: 'Result', pill: (r) => (r.serviceType === 'MOT' && r.passed != null ? { text: r.passed ? 'PASS' : 'FAIL', tone: r.passed ? 'green' : 'red' } : null) },
          ] },
        { key: 'fuel', label: 'Fuel Logs', icon: 'bi-fuel-pump text-green-500',
          rows: (item) => item.fuelLogs, empty: 'No fuel logs yet.',
          columns: [
            { label: 'Date', value: (r) => r.date, format: 'date', href: (r) => linkTo('vehicleFuelLog', r.uuid) },
            { label: 'Fuel', value: (r) => r.fuelType },
            { label: 'Litres', value: (r) => (r.litres == null ? null : Number(String(r.litres?.$numberDecimal ?? r.litres)).toFixed(2)), align: 'right' },
            { label: 'Cost', value: (r) => (Number(r.totalCost) > 0 ? r.totalCost : null), format: 'money', align: 'right' },
            { label: 'Mileage', value: (r) => r.mileageAtFillUp, format: 'number', align: 'right' },
            { label: 'Station', value: (r) => r.station },
            { label: 'Payment', value: (r) => r.paymentMethod },
          ] },
        { key: 'mileage', label: 'Mileage / Trip Logs', icon: 'bi-speedometer2 text-blue-500',
          rows: (item) => item.mileageLogs, empty: 'No mileage logs yet.',
          columns: [
            { label: 'Date', value: (r) => r.date, format: 'date', href: (r) => linkTo('vehicleMileageLog', r.uuid) },
            { label: 'Purpose', value: (r) => r.tripPurpose },
            { label: 'Start', value: (r) => r.startMileage, format: 'number', align: 'right' },
            { label: 'End', value: (r) => r.endMileage, format: 'number', align: 'right' },
            { label: 'Distance', value: (r) => (r.distance == null ? null : `${Number(r.distance).toLocaleString('en-GB')} mi`), align: 'right' },
            { label: 'Route', value: (r) => [r.startLocation, r.endLocation].filter(Boolean).join(' → ') },
            { label: 'Claim', value: (r) => (r.claimable && Number(String(r.claimAmount?.$numberDecimal ?? r.claimAmount)) > 0 ? Number(String(r.claimAmount?.$numberDecimal ?? r.claimAmount)) : null), format: 'money', align: 'right' },
          ] },
      ],
    },
    readLocals: async (item) => {
      const [relatedEmployee, relatedSubcontractor, relatedProject] = await Promise.all([
        item.employeeId && mdb.INTERNAL?.employee
          ? mdb.INTERNAL.employee.findOne({ _id: item.employeeId }).select('uuid name').lean()
          : null,
        item.subcontractorId && mdb.REST?.supplier
          ? mdb.REST.supplier.findOne({ _id: item.subcontractorId }).select('uuid Name').lean()
          : null,
        // projectId may hold a Mongo ObjectId or a KashFlow numeric Id
        item.projectId && mdb.REST?.project
          ? (/^[0-9a-fA-F]{24}$/.test(String(item.projectId))
              ? mdb.REST.project.findOne({ _id: item.projectId }).select('uuid Name Number').lean()
              : mdb.REST.project.findOne({ Id: Number(item.projectId) }).select('uuid Name Number').lean())
          : null,
      ]);
      return { relatedEmployee, relatedSubcontractor, relatedProject };
    },
  },
  holidayDismissal: {
    title: 'Dismissed Holidays',
    // Stated explicitly: `listPath` (tile) defaults to camelCase while the
    // route is lowercased, so these matched only because Express routing is
    // case-insensitive by default.
    listPath: '/holidaydismissals',
    description: {
      manage: 'Manage company holidays'
    },
    linkField: 'uuid',
    hideFields: ['_id', 'createdAt', 'updatedAt', 'uuid'],
    fieldOrder: ['userId', 'holidayId', 'dismissedAt'],
    sortField: 'dismissedAt',
    sortOrder: -1,
    department: ['human-resources'],
    deny: ['c', 'u'],
    labelOverrides: {
      userId: 'User',
      holidayId: 'Holiday',
      dismissedAt: 'Dismissed'
    },
    fieldTransforms: {
      userId: {
        fromModel: 'user',
        matchField: '_id',
        returnField: 'username',
        linkTo: (matched) => linkTo('user', matched.uuid)
      },
      holidayId: {
        fromModel: 'holiday',
        matchField: '_id',
        returnField: 'title',
        linkTo: (matched) => linkTo('holiday', matched.uuid)
      }
    }
  },
  holidayCustom: {
    title: 'Company Holidays',
    // Stated explicitly: `listPath` (tile) defaults to camelCase while the
    // route is lowercased, so these matched only because Express routing is
    // case-insensitive by default.
    listPath: '/holidaycustoms',
    description: {
      create: 'Create a company holiday',
      manage: 'Manage company holidays'
    },
    hideFields: ['_id', 'createdAt', 'updatedAt', 'uuid'],
    linkField: 'title',
    // One record per day, so newest day first (title order mixed a shutdown's days)
    sortField: 'date',
    sortOrder: -1,
    department: ['human-resources'],
    // New opens the From–To form (companyHolidayRoutes); the calendar ticks days
    headerActions: [
      { label: 'Calendar', href: '/holidaycustoms/calendar', icon: 'bi bi-calendar3' },
    ],
  },
  OcrDocument: {
    title: 'OCR Documents',
    // No `department`, so no model-generated tile: this list's route
    // (`/paperless`, pathOverride below) is shadowed by the legacy redirect to
    // `/documents` in indexRoutes, so its tile looped back to the page it sat
    // on. The documents dashboard tile is the `OcrDocument` entry in
    // dashboardTilesConfig.js, which links to the bespoke /paperless/ocr list.
    description: {
      manage: 'Manage OCR documents imported from Paperless-ngx.'
    },
    pathOverride: '/paperless',
    linkField: 'title',
    hideFields: ['_id', 'createdAt', 'updatedAt', 'uuid', 'contentHash', 'fetchedAt', 'error', 'paperlessId', 'archivedFileName', 'originalFileName','ocrText'],
    fieldOrder: ['title', 'documentType','modified', 'fetchedAt', 'error'],
    sortField: 'modified',
    sortOrder: -1,
    deny: ['c', 'u', 'd'],
  },
  OcrDocumentIngest: {
    title: 'OCR Ingest Log',
    // Stated explicitly: `listPath` (tile) defaults to camelCase while the
    // route is lowercased, so these matched only because Express routing is
    // case-insensitive by default.
    listPath: '/ocrdocumentingests',
    description: {
      manage: 'Paperless-ngx document ingest status and sync tracking.'
    },
    linkField: 'paperlessId',
    hideFields: ['_id', 'createdAt', 'updatedAt', 'lastContentHash'],
    fieldOrder: ['paperlessId', 'status', 'lastModified', 'lastFetchedAt', 'error'],
    sortField: 'lastFetchedAt',
    sortOrder: -1,
    department: ['documents'],
    deny: ['c', 'u', 'd'],
  },
  nominal: {
    title: 'Nominal Accounts',
    description: {
      manage: 'Manage nominal accounts (chart of accounts).'
    },
    linkField: 'Name',
    hideFields: ['_id', 'createdAt', 'updatedAt', 'uuid',
      // Sync bookkeeping and KashFlow's internal key, not meaningful to read
      'Id', '_kfHash', 'syncedAt', 'createdByRunId', 'deletedAt', 'DeletedAt', 'lastSeenRun',
      // KashFlow product / stock fields — nominals double as product catalogue entries
      // in KashFlow's inventory module, which is not used here
      'DefaultProduct', 'AutoFillLineItem', 'IsProduct',
      'WholeSalePrice', 'StockWarningQuantity', 'ManageStockLevel', 'QuantityInStock',
      // IRIS / accounting software mapping fields — only relevant if exporting to IRIS
      'IRISCoAName', 'IsIRISCoA',
      // KashFlow internal classification codes used for P&L / balance sheet layout;
      // PlOption and BsOption are enum integers that map to KashFlow report sections
      'PlOption', 'BsOption', 'NomType',
      // Sa103Code — HMRC Self Assessment (SA103) nominal mapping, not used in this workflow
      // Special — KashFlow internal flag marking system-reserved nominal accounts
      // AllowDelete — KashFlow guard flag, not meaningful outside KashFlow
      'Sa103Code', 'Special', 'AllowDelete',
      // DigitalService — EC digital services VAT flag, not relevant for construction
      // ComplianceCode — HMRC Making Tax Digital classification code
      // ControlAccountClassification — KashFlow debtors/creditors control account type
      'DigitalService', 'ComplianceCode', 'ControlAccountClassification'],
    fieldOrder: ['Code', 'Name', 'Type', 'Description', 'Classification', 'VATRate', 'VATExempt', 'Price', 'Disallowed', 'Archived'],
    labelOverrides: {
      VATRate: 'VAT Rate',
      VATExempt: 'VAT Exempt',
    },
    sortField: 'Code',
    sortOrder: 1,
    department: ['finance'],
    deny: ['c', 'u', 'd'],
    tabsby: 'Type',
    tabsDynamic: true,
    filters: [
      { field: 'Archived', label: 'Status', type: 'boolean', falseLabel: 'Active', trueLabel: 'Archived' },
      { field: 'Disallowed', label: 'Disallowed', type: 'boolean', falseLabel: 'Allowed', trueLabel: 'Disallowed' },
    ],
  },
  note: {
    title: 'Notes',
    // ObjectNumber is the KashFlow reference of the entity the note is attached to
    // (e.g. an invoice number, project number). Used as the link target because notes
    // don't have their own meaningful primary display field — Text is the content itself.
    linkField: 'ObjectNumber',
    hideFields: ['_id', 'createdAt', 'updatedAt', 'uuid',
      // Permalink — KashFlow-hosted URL to the parent entity; not useful in the app
      'Permalink'],
    fieldOrder: ['ObjectType', 'ObjectNumber', 'Number', 'Author', 'Date', 'Text', 'LastModifiedBy', 'CreatedDate', 'LastUpdatedDate'],
    labelOverrides: {
      ObjectType: 'Type',
      ObjectNumber: 'Object Ref',
      LastModifiedBy: 'Modified By',
      CreatedDate: 'Created',
      LastUpdatedDate: 'Last Updated',
    },
    sortField: 'CreatedDate',
    sortOrder: -1,
    department: ['management'],
    deny: ['c', 'u', 'd'],
    tabsby: 'ObjectType',
    tabsDynamic: true,
    filters: [
      { field: 'ObjectType', label: 'Type', type: 'select', options: [
        { label: 'Customer', value: 'Customer' },
        { label: 'Supplier', value: 'Supplier' },
        { label: 'Invoice', value: 'Invoice' },
        { label: 'Purchase', value: 'Purchase' },
        { label: 'Project', value: 'Project' },
      ]},
      { field: 'Date', label: 'Date', type: 'daterange' },
    ],
  },
  vatrate: {
    title: 'VAT Rates',
    description: {
      manage: 'KashFlow VAT rate definitions synced from the API.'
    },
    linkField: 'VATText',
    hideFields: ['_id', 'createdAt', 'updatedAt', 'uuid', '_kfHash', 'syncedAt', 'createdByRunId', 'deletedAt', 'DeletedAt', 'lastSeenRun'],
    fieldOrder: ['VATId', 'VATRate', 'VATText', 'Rate', 'CountryCode'],
    labelOverrides: { VATId: 'VAT ID', VATRate: 'VAT Rate', VATText: 'VAT Text' },
    sortField: 'VATId',
    sortOrder: 1,
    department: ['finance'],
    deny: ['c', 'u', 'd'],
  },

  // ── KashFlow reference collections synced by hcs-sync ─────────────────
  //
  // These are mirrored on every hourly run and, until now, read by nothing:
  // no config meant no title, no field order, no department — so no dashboard
  // tile, and the generic list route rendered every raw sync field to admins
  // at an URL nothing linked to. All are read-only here; KashFlow owns them.
  //
  // Three files have to agree to surface one of these, and they use different
  // keys for the same idea:
  //   1. here          — `pathOverride` sets the ROUTE (listRoutes.js)
  //   2. here          — `listPath` sets the TILE LINK (indexController.js)
  //   3. CRUDControllerConfig — middleware.read, or the route stays admin-only
  //   4. rolePermissionsConfig — roleModelAccess, or the tile is filtered out
  // `pathOverride` and `listPath` are read by different modules and neither
  // falls back to the other, so an irregular plural needs BOTH or the tile
  // links to a 404 (`/countrys`). Keys must be the exact camelCase modelName:
  // listRoutes looks up `__listControllerConfig[originalModel]` and a
  // lowercased key silently misses (see `vatrate`, which only works because
  // its default plural happens to be correct).
  //
  // `product` and `purchaseOrder` are deliberately NOT configured: both return
  // 0 rows from KashFlow on every run (checked across 12 consecutive runs —
  // this business uses neither the product catalogue nor purchase orders), so
  // a tile would advertise a permanently empty page. Add config here if that
  // ever changes; the models and routes already exist.
  // The email outbox's raw list. Its default address, /notifications, is the
  // bell's own page (inAppNotificationRoutes); listRoutes mounts first, so the
  // list took it: admins saw the outbox, everyone else a 403.
  notification: {
    pathOverride: '/admin/notifications',
    listPath: '/admin/notifications',
  },
  journal: {
    title: 'Journals',
    description: {
      manage: 'KashFlow journal entries — manual double-entry adjustments.'
    },
    linkField: 'JournalName',
    // NOTE: the hcs-schemas `journal` entity does not describe this payload.
    // It declares Id / Date / Description / Lines; KashFlow's list endpoint
    // returns none of those. The real fields are below. The model is
    // `strict: false`, which is the only reason the data survived at all.
    // `Lines` (the nominal debit/credit pairs) is NOT synced — it exists only
    // on the per-journal detail endpoint, which hcs-sync never calls.
    hideFields: ['_id', 'createdAt', 'updatedAt', 'uuid',
      // hcs-sync bookkeeping, meaningless to a reader
      '_kfHash', 'syncedAt', 'createdByRunId', 'deletedAt', 'DeletedAt',
      // Category is KashFlow's integer enum; CategoryDescription is the label
      'Category',
      // Journal templates are not used here — both fields are empty on all rows
      'IsTemplate', 'TemplateName'],
    fieldOrder: ['Number', 'JournalName', 'JournalDate', 'Comment', 'TotalAmount',
      'CategoryDescription', 'TradeBorderType', 'ExcludedFromProfitAndLoss',
      'VATReturnId', 'LockedBankLines'],
    strictOrder: true,
    labelOverrides: {
      JournalName: 'Reference',
      JournalDate: 'Date',
      Comment: 'Description',
      TotalAmount: 'Total',
      CategoryDescription: 'Category',
      ExcludedFromProfitAndLoss: 'Excluded from P&L',
      VATReturnId: 'VAT Return',
      LockedBankLines: 'Locked Bank Lines',
    },
    // JournalDate is stored as a "YYYY-MM-DDTHH:mm:ss" STRING, not a Date —
    // hcs-sync upserts through the native driver with $literal and never hits
    // Mongoose casting (the same fault as banktransactions.Date before its
    // migration). Sorting still works because that format is lexicographically
    // chronological. A date-RANGE filter would not, which is why there is none.
    sortField: 'JournalDate',
    sortOrder: -1,
    department: ['finance'],
    deny: ['c', 'u', 'd'],
    tabsby: 'CategoryDescription',
    tabsDynamic: true,
  },
  vatReturn: {
    title: 'VAT Returns',
    description: {
      manage: 'VAT returns as filed in KashFlow, with box figures and payment status.'
    },
    linkField: 'PeriodId',
    // Stated explicitly rather than relying on the default plural: the tile
    // link would otherwise be camelCase (`/vatReturns`) and the route lowercase,
    // matching only because Express routing is case-insensitive by default.
    pathOverride: '/vatreturns',
    listPath: '/vatreturns',
    hideFields: ['_id', 'createdAt', 'updatedAt', 'uuid',
      '_kfHash', 'syncedAt', 'createdByRunId', 'deletedAt', 'DeletedAt',
      // EC Sales List — not applicable to a domestic construction business
      'ECSLStatus', 'ECSLSubmissionErrorMessage', 'ECSLSubmissionResponseTimeStamp',
      // KashFlow internals with no meaning outside it
      'SubmittedBy', 'VatReturnBatchItemId', 'RegisteredIn', 'HasCSV',
      'SubmissionResponseTimeStamp', 'PVABoxTextChangeFrom',
      // Flat-rate scheme is not in use; both are null on every row
      'IsFRS', 'FRSRate'],
    // LIST columns only. fieldOrder does not restrict columns by itself —
    // anything not hidden is appended after it — so `strictOrder` below makes
    // this the definitive set. All 21 fields, including the other eight boxes,
    // are on the detail page: CRUDControllerConfig wins in getMergedConfig.
    // Box 5 is the headline figure (net VAT payable), so it is the one box
    // worth a column; nine box columns make the table unreadable.
    fieldOrder: ['PeriodId', 'StartDate', 'EndDate', 'DueDate', 'Status', 'PaidStatus',
      'Box5', 'TransactionsCount'],
    strictOrder: true,
    labelOverrides: {
      PeriodId: 'Period',
      DueDate: 'Due',
      PaidStatus: 'Payment',
      Box1: 'Box 1 — VAT due on sales',
      Box2: 'Box 2 — VAT due on EC acquisitions',
      Box3: 'Box 3 — Total VAT due',
      Box4: 'Box 4 — VAT reclaimed',
      Box5: 'Box 5 — Net VAT to pay',
      Box6: 'Box 6 — Total sales ex VAT',
      Box7: 'Box 7 — Total purchases ex VAT',
      Box8: 'Box 8 — EC supplies',
      Box9: 'Box 9 — EC acquisitions',
      TransactionsCount: 'Transactions',
      FileDate: 'Filed',
      IsSourceMTD: 'MTD',
      IsCashAccounting: 'Cash Accounting',
      AreVatNumbersValid: 'VAT Numbers Valid',
      SubmissionErrorMessage: 'Submission Error',
    },
    // Same string-date caveat as `journal` above; ISO strings sort correctly.
    // FileDate carries the .NET "never" sentinel 0001-01-01T00:00:00 on
    // returns that were never filed — it is not a real date, do not parse it
    // into a "filed 2000 years ago" figure.
    sortField: 'EndDate',
    sortOrder: -1,
    department: ['finance'],
    deny: ['c', 'u', 'd'],
    tabsby: 'Status',
    tabsDynamic: true,
    filters: [
      // Only 'boolean', 'select', 'daterange' and 'numberrange' are implemented
      // in applyFilterParams — an unrecognised type renders a control that
      // silently filters nothing. '-' is KashFlow's own value for a return
      // with no payment status, not a placeholder for missing data.
      { field: 'PaidStatus', label: 'Payment', type: 'select', options: [
        { value: 'Paid', label: 'Paid' },
        { value: 'Unpaid', label: 'Unpaid' },
        { value: '-', label: 'Not applicable' },
      ] },
    ],
    // Deliberately no 'daterange' filter on StartDate/EndDate/DueDate: those
    // are stored as strings, and the daterange branch builds `new Date(...)`
    // bounds, which match no string value at all — a filter that quietly
    // returns nothing is worse than no filter.
  },
  accountingPeriod: {
    title: 'Accounting Periods',
    description: {
      manage: 'KashFlow accounting periods and which one is currently open.'
    },
    linkField: 'StartDate',
    // Stated explicitly rather than relying on the default plural: the tile
    // link would otherwise be camelCase (`/accountingPeriods`) and the route lowercase,
    // matching only because Express routing is case-insensitive by default.
    pathOverride: '/accountingperiods',
    listPath: '/accountingperiods',
    hideFields: ['_id', 'createdAt', 'updatedAt', 'uuid',
      '_kfHash', 'syncedAt', 'createdByRunId', 'deletedAt', 'DeletedAt'],
    // NOTE: hcs-schemas declares `IsLocked` on this entity. KashFlow does not
    // return it — 0 of 8 rows have the field. `IsCurrentPeriod` is what
    // actually distinguishes the open period, and it is the only boolean here.
    // Anything asking "is this period closed?" must derive it from the dates
    // and IsCurrentPeriod, not from IsLocked.
    fieldOrder: ['Id', 'StartDate', 'EndDate', 'IsCurrentPeriod', 'JournalRef', 'YearEndJournalId'],
    strictOrder: true,
    labelOverrides: {
      IsCurrentPeriod: 'Current',
      JournalRef: 'Journal Ref',
      YearEndJournalId: 'Year-End Journal',
    },
    sortField: 'StartDate',
    sortOrder: -1,
    department: ['finance'],
    deny: ['c', 'u', 'd'],
  },
  country: {
    title: 'Countries',
    description: {
      manage: 'KashFlow country list used for supplier and customer addresses.'
    },
    linkField: 'Name',
    // Irregular plural: both keys required, and they must match. See the
    // block comment at the head of this group.
    pathOverride: '/countries',
    listPath: '/countries',
    hideFields: ['_id', 'createdAt', 'updatedAt', 'uuid',
      '_kfHash', 'syncedAt', 'createdByRunId', 'deletedAt', 'DeletedAt'],
    fieldOrder: ['Code', 'Name', 'IsEU'],
    strictOrder: true,
    labelOverrides: { IsEU: 'EU' },
    sortField: 'Name',
    sortOrder: 1,
    department: ['finance'],
    deny: ['c', 'u', 'd'],
    filters: [
      { field: 'IsEU', label: 'EU', type: 'boolean', falseLabel: 'Non-EU', trueLabel: 'EU' },
    ],
  },
  currency: {
    title: 'Currencies',
    description: {
      manage: 'KashFlow currencies and exchange rates.'
    },
    linkField: 'Code',
    pathOverride: '/currencies',
    listPath: '/currencies',
    hideFields: ['_id', 'createdAt', 'updatedAt', 'uuid',
      '_kfHash', 'syncedAt', 'createdByRunId', 'deletedAt', 'DeletedAt'],
    fieldOrder: ['Code', 'Name', 'Symbol', 'ExchangeRate', 'AutoUpdate', 'DisplaySymbolOnRight'],
    strictOrder: true,
    labelOverrides: {
      ExchangeRate: 'Exchange Rate',
      AutoUpdate: 'Auto Update',
      DisplaySymbolOnRight: 'Symbol on Right',
    },
    sortField: 'Code',
    sortOrder: 1,
    department: ['finance'],
    deny: ['c', 'u', 'd'],
  },
  quoteCategory: {
    title: 'Quote Categories',
    description: {
      manage: 'Categories used to group KashFlow quotes.'
    },
    linkField: 'Name',
    pathOverride: '/quotecategories',
    listPath: '/quotecategories',
    hideFields: ['_id', 'createdAt', 'updatedAt', 'uuid',
      '_kfHash', 'syncedAt', 'createdByRunId', 'deletedAt', 'DeletedAt',
      // KashFlow UI icon styling — no meaning in this app
      'IconColor', 'IconId', 'IconType'],
    fieldOrder: ['Number', 'Name'],
    strictOrder: true,
    sortField: 'Number',
    sortOrder: 1,
    department: ['finance'],
    deny: ['c', 'u', 'd'],
  },
  paymentMethod: {
    title: 'Payment Methods',
    description: {
      manage: 'How invoices are paid and purchases are paid out, as named in KashFlow. Payment lines store only the Id.'
    },
    linkField: 'Name',
    pathOverride: '/paymentmethods',
    listPath: '/paymentmethods',
    hideFields: ['_id', 'createdAt', 'updatedAt', 'uuid',
      '_kfHash', 'syncedAt', 'createdByRunId', 'deletedAt', 'DeletedAt'],
    fieldOrder: ['Type', 'Name', 'IsDefault', 'Id'],
    labelOverrides: { Type: 'Used for', IsDefault: 'Default' },
    strictOrder: true,
    sortField: 'Type',
    sortOrder: 1,
    department: ['finance'],
    deny: ['c', 'u', 'd'],
  },
  purchaseOrderCategory: {
    title: 'Purchase Order Categories',
    description: {
      manage: 'Categories used to group KashFlow purchase orders.'
    },
    linkField: 'Name',
    pathOverride: '/purchaseordercategories',
    listPath: '/purchaseordercategories',
    hideFields: ['_id', 'createdAt', 'updatedAt', 'uuid',
      '_kfHash', 'syncedAt', 'createdByRunId', 'deletedAt', 'DeletedAt',
      'IconColor', 'IconId', 'IconType'],
    fieldOrder: ['Number', 'Name'],
    strictOrder: true,
    sortField: 'Number',
    sortOrder: 1,
    department: ['finance'],
    deny: ['c', 'u', 'd'],
  },
  vehicleFuelLog: {
    title: 'Fuel Logs',
    // Stated explicitly: `listPath` (tile) defaults to camelCase while the
    // route is lowercased, so these matched only because Express routing is
    // case-insensitive by default.
    listPath: '/vehiclefuellogs',
    description: {
      create: 'Record a fuel fill-up for a vehicle.',
      manage: 'Track fuel receipts, costs and consumption across the fleet.',
    },
    linkField: 'date',
    hideFields: ['_id', 'createdAt', 'updatedAt', 'uuid'],
    // listOnlyHideFields: off the list only. hideFields also takes a field off
    // the create/edit form and drops it on save, so these could not be entered.
    listOnlyHideFields: ['notes'],
    fieldOrder: [
      'date', 'vehicleId', 'fuelType', 'litres', 'costPerLitre', 'totalCost',
      'fullTank', 'mileageAtFillUp', 'station', 'location',
      'employeeId', 'subcontractorId', 'paymentMethod', 'receiptReference'
    ],
    sortField: 'date',
    sortOrder: -1,
    department: ['maintenance'],
    labelOverrides: {
      vehicleId: 'Vehicle',
      employeeId: 'Driver (Employee)',
      subcontractorId: 'Driver (Subcontractor)',
      litres: 'Litres',
      costPerLitre: 'Cost/Litre',
      totalCost: 'Total Cost',
      fullTank: 'Full Tank?',
      mileageAtFillUp: 'Mileage',
      paymentMethod: 'Payment',
      receiptReference: 'Receipt Ref'
    },
    fieldTransforms: {
      vehicleId: {
        fromModel: 'vehicle',
        matchField: '_id',
        returnField: 'registrationNumber',
        linkTo: (matched) => linkTo('vehicle', matched.uuid)
      },
      employeeId: {
        fromModel: 'employee',
        matchField: '_id',
        returnField: 'name',
        linkTo: (matched) => linkTo('employee', matched.uuid)
      },
      subcontractorId: {
        fromModel: 'supplier',
        matchField: '_id',
        returnField: 'Name',
        linkTo: (matched) => linkTo('supplier', matched)
      }
    },
    tabsby: 'fuelType',
    tabsValues: [
      { value: 'all', label: 'All' },
      { value: 'Petrol', label: 'Petrol' },
      { value: 'Diesel', label: 'Diesel' },
      { value: 'Electric', label: 'Electric' },
      { value: 'AdBlue', label: 'AdBlue' }
    ],
  },
  vehicleMileageLog: {
    title: 'Mileage Logs',
    // Stated explicitly: `listPath` (tile) defaults to camelCase while the
    // route is lowercased, so these matched only because Express routing is
    // case-insensitive by default.
    listPath: '/vehiclemileagelogs',
    description: {
      create: 'Record a trip / odometer reading for a vehicle.',
      manage: 'Track mileage, trips and HMRC mileage claims.',
    },
    linkField: 'date',
    hideFields: ['_id', 'createdAt', 'updatedAt', 'uuid', 'hmrcRate'],
    // listOnlyHideFields: off the list only. hideFields also takes a field off
    // the create/edit form and drops it on save, so these could not be entered.
    listOnlyHideFields: ['notes'],
    fieldOrder: [
      'date', 'vehicleId', 'employeeId', 'subcontractorId',
      'startLocation', 'endLocation', 'startMileage', 'endMileage', 'distance',
      'tripPurpose', 'description', 'projectId',
      'claimable', 'claimAmount'
    ],
    sortField: 'date',
    sortOrder: -1,
    department: ['maintenance'],
    labelOverrides: {
      vehicleId: 'Vehicle',
      employeeId: 'Driver (Employee)',
      subcontractorId: 'Driver (Subcontractor)',
      projectId: 'Project',
      startMileage: 'Start Miles',
      endMileage: 'End Miles',
      startLocation: 'From',
      endLocation: 'To',
      tripPurpose: 'Purpose',
      claimable: 'Claimable?',
      claimAmount: 'Claim (£)'
    },
    fieldTransforms: {
      vehicleId: {
        fromModel: 'vehicle',
        matchField: '_id',
        returnField: 'registrationNumber',
        linkTo: (matched) => linkTo('vehicle', matched.uuid)
      },
      employeeId: {
        fromModel: 'employee',
        matchField: '_id',
        returnField: 'name',
        linkTo: (matched) => linkTo('employee', matched.uuid)
      },
      subcontractorId: {
        fromModel: 'supplier',
        matchField: '_id',
        returnField: 'Name',
        linkTo: (matched) => linkTo('supplier', matched)
      },
      projectId: {
        fromModel: 'project',
        matchField: ['_id', 'Id'],
        returnField: 'Name',
        linkTo: (matched) => linkTo('project', matched)
      }
    },
    tabsby: 'tripPurpose',
    tabsValues: [
      { value: 'all', label: 'All' },
      { value: 'Business', label: 'Business' },
      { value: 'Site Visit', label: 'Site Visit' },
      { value: 'Delivery', label: 'Delivery' },
      { value: 'Client Meeting', label: 'Client Meeting' },
      { value: 'Commute', label: 'Commute' }
    ],
  },
  rams: {
    title: 'RAMS',
    pathOverride: '/rams',
    filters: [{ field: 'siteId', model: 'site', label: 'site', type: 'ref' }],
    listPath: '/rams',
    description: {
      create: 'Write a risk assessment and method statement for work on a site.',
      manage: 'RAMS for each site: status, version and review dates.',
    },
    linkField: 'title',
    hideFields: ['_id', 'createdAt', 'updatedAt', 'uuid', 'scope', 'hazards', 'controls', 'ppe', 'notes', 'documentUrl', 'preparedBy',
      // builder parts (shown on the read page)
      'builder', 'tasks', 'hazardRows', 'checklist', 'sequence', 'plant', 'plantOther', 'linkedAssessments', 'rescuePlan', 'selfApprovalReason',
      'reviewFlags', 'reviewedAt', 'reviewedBy', 'reviewNote', 'supersedes'],
    // The record page (recordPageService), for built and hand-written RAMS
    // alike; approval and review of a built one are cards on it. A built RAMS
    // is changed in the builder (or by a new version), never by a section save
    // (the model refuses a generic update of one), so its sections have no Edit.
    sections: [
      { key: 'details', label: 'About this RAMS', icon: 'bi-info-circle',
        fields: ['title', 'reference', 'siteId', 'reviewDate', 'scope', 'notes'],
        canEdit: (req, item) => !item.builder },
      { key: 'handwritten', label: 'Hazards, controls and PPE', icon: 'bi-cone-striped',
        fields: ['hazards', 'controls', 'ppe', 'documentUrl'],
        canEdit: (req, item) => !item.builder,
        card: __path.join('tailwindcss', 'healthSafety', 'rams', '_section-handwritten') },
    ],
    page: {
      title: 'title',
      status: 'status',
      badges: (item) => [
        { text: `version ${item.version || 1}`, tone: 'gray' },
        item.reference && { text: item.reference, tone: 'gray' },
      ].filter(Boolean),
      subtitle: (item, locals) => (locals.site ? [
        { icon: 'bi-geo-alt', text: locals.site.title, href: linkTo('site', locals.site.uuid) },
        locals.site.location && { text: locals.site.location },
        { icon: 'bi-calendar3', text: `${ramsView.fmt(locals.site.startDate)} – ${ramsView.fmt(locals.site.endDate)}` },
      ].filter(Boolean) : []),
      actions: [
        { label: 'Open in the builder', icon: 'bi-pencil', primary: true, id: 'rams-open-builder',
          show: (ctx) => ctx.locals.built && ctx.locals.canEditRams && ctx.item.status === 'Draft',
          href: (item) => `/rams/build/${encodeURIComponent(item.uuid)}` },
        { label: 'Print', icon: 'bi-printer', id: 'rams-print', href: (item) => `/rams/${encodeURIComponent(item.uuid)}/print` },
        { label: 'Record a briefing', icon: 'bi-clipboard2-check', id: 'rams-brief',
          show: (ctx) => ctx.item.status === 'Approved' && ctx.locals.canEditRams,
          href: (item) => `/rams/brief?rams=${encodeURIComponent(item.uuid)}` },
      ],
      // Written by hand: the edit form. Built: the builder.
      fullEdit: (ctx) => !ctx.item.builder,
      // Once a built RAMS leaves draft it is part of the site's record.
      archive: (ctx) => !!ctx.item.archivedAt || !ctx.item.builder || ctx.item.status === 'Draft',
      cards: [
        { key: 'summary', label: 'Summary', view: __path.join('tailwindcss', 'healthSafety', 'rams', '_card-summary') },
        { key: 'versions', label: 'Versions', view: __path.join('tailwindcss', 'healthSafety', 'rams', '_card-versions') },
        { key: 'review', label: 'Review', view: __path.join('tailwindcss', 'healthSafety', 'rams', '_card-review') },
        { key: 'approve', label: 'Approve', view: __path.join('tailwindcss', 'healthSafety', 'rams', '_card-approve') },
        'details',
        { key: 'tasks', label: 'Tasks', view: __path.join('tailwindcss', 'healthSafety', 'rams', '_card-tasks') },
        { key: 'checklist', label: 'Site checklist', view: __path.join('tailwindcss', 'healthSafety', 'rams', '_card-checklist') },
        { key: 'hazards', label: 'Hazards', view: __path.join('tailwindcss', 'healthSafety', 'rams', '_card-hazards') },
        { key: 'method', label: 'Method', view: __path.join('tailwindcss', 'healthSafety', 'rams', '_card-method') },
        'handwritten',
      ],
      other: false,
    },
    readLocals: async (item, req) => ({ ...(await ramsReadLocals(item, req)), ramsView }),
    fieldOrder: ['title', 'reference', 'version', 'siteId', 'status', 'approvedBy', 'approvedDate', 'reviewDate'],
    sortField: 'reviewDate',
    sortOrder: 1,
    labelOverrides: {
      siteId: 'Site',
      approvedBy: 'Approved by',
      approvedDate: 'Approved',
      reviewDate: 'Review due',
    },
    fieldTransforms: {
      siteId: {
        fromModel: 'site',
        matchField: '_id',
        returnField: 'title',
        linkTo: (matched) => linkTo('site', matched.uuid)
      },
      approvedBy: {
        fromModel: 'user',
        matchField: '_id',
        returnField: 'username',
      },
    },
    tabsby: 'status',
    tabsValues: [
      { value: 'all', label: 'All' },
      { value: 'Approved', label: 'Approved' },
      { value: 'Draft', label: 'Draft' },
      { value: 'Superseded', label: 'Superseded' },
    ],
  },
  ramsTask: {
    title: 'RAMS task library',
    pathOverride: '/ramstasks',
    listPath: '/ramstasks',
    description: {
      create: 'Write a generic risk assessment and method statement for one kind of work, to reuse on site RAMS.',
      manage: 'The task library: each task, its version, status and review date.',
    },
    linkField: 'title',
    hideFields: ['_id', 'createdAt', 'updatedAt', 'uuid', 'family', 'scope', 'hazards', 'steps', 'ppe', 'requiredTraining',
      'linkedAssessments', 'plant', 'substances', 'notes', 'preparedBy', 'selfApprovalReason', 'reviewedAt', 'reviewedBy'],
    fieldOrder: ['title', 'category', 'version', 'status', 'approvedBy', 'approvedDate', 'reviewDate'],
    sortField: 'title',
    sortOrder: 1,
    labelOverrides: {
      approvedBy: 'Approved by',
      approvedDate: 'Approved',
      reviewDate: 'Review due',
    },
    fieldTransforms: {
      approvedBy: {
        fromModel: 'user',
        matchField: '_id',
        returnField: 'username',
      },
    },
    tabsby: 'status',
    tabsValues: [
      { value: 'Approved', label: 'Approved' },
      { value: 'Draft', label: 'Draft' },
      { value: 'all', label: 'All' },
      { value: 'Superseded', label: 'Superseded' },
      { value: 'Retired', label: 'Retired' },
    ],
    // The record page (recordPageService). Create, update, approval, versions
    // and retiring are ramsTaskController's (mounted before CRUDRoutes): the
    // one section opens the task editor, and only on a draft.
    sections: [
      { key: 'details', label: 'About this task', icon: 'bi-info-circle',
        fields: ['title', 'category', 'reviewDate', 'scope', 'notes'],
        editor: (item) => linkTo('ramstask', item.uuid, 'update'),
        canEdit: (req, item) => item.status === 'Draft' && canEditTasks(req?.user),
        card: __path.join('tailwindcss', 'healthSafety', 'rams', '_task-card-summary') },
    ],
    page: {
      title: 'title',
      status: 'status',
      badges: (item) => [{ text: `version ${item.version || 1}`, tone: 'gray' }],
      subtitle: (item) => (item.category ? [{ icon: 'bi-tag', text: item.category }] : []),
      actions: [
        { label: 'Edit draft', icon: 'bi-pencil', primary: true, id: 'task-edit',
          show: (ctx) => ctx.locals.canEditTask && ctx.item.status === 'Draft',
          href: (item) => linkTo('ramstask', item.uuid, 'update') },
        { label: 'Delete draft', icon: 'bi-trash', post: true, id: 'task-delete',
          show: (ctx) => ctx.locals.canEditTask && ctx.item.status === 'Draft',
          href: (item) => `/ramstask/${encodeURIComponent(item.uuid)}/delete` },
        { label: 'Make a new version', icon: 'bi-files', primary: true, post: true, id: 'task-new-version',
          show: (ctx) => ctx.locals.canEditTask && ctx.item.status === 'Approved',
          href: (item) => `/ramstask/${encodeURIComponent(item.uuid)}/new-version` },
        { label: 'Retire', icon: 'bi-archive', post: true, id: 'task-retire',
          show: (ctx) => ctx.locals.canApproveTask && ctx.item.status === 'Approved',
          href: (item) => `/ramstask/${encodeURIComponent(item.uuid)}/retire` },
      ],
      // The task editor and its own delete stand in for the generic ones.
      fullEdit: false,
      archive: false,
      cards: [
        'details',
        { key: 'approve', label: 'Approve', view: __path.join('tailwindcss', 'healthSafety', 'rams', '_task-card-approve') },
        { key: 'review', label: 'Review', view: __path.join('tailwindcss', 'healthSafety', 'rams', '_task-card-review') },
        { key: 'hazards', label: 'Hazards', view: __path.join('tailwindcss', 'healthSafety', 'rams', '_task-card-hazards') },
        { key: 'method', label: 'Method', view: __path.join('tailwindcss', 'healthSafety', 'rams', '_task-card-method') },
        { key: 'versions', label: 'Versions', view: __path.join('tailwindcss', 'healthSafety', 'rams', '_task-card-versions') },
      ],
      other: false,
    },
    readLocals: async (item, req) => ({ ...(await ramsTaskReadLocals(item, req)), ramsView }),
  },
  ramsBriefing: {
    title: 'RAMS Briefings',
    listPath: '/ramsbriefings',
    filters: [{ field: 'siteId', model: 'site', label: 'site', type: 'ref' }],
    description: {
      create: 'Record that someone was briefed on a RAMS.',
      manage: 'Who has been briefed on which RAMS.',
    },
    linkField: 'date',
    hideFields: ['_id', 'createdAt', 'updatedAt', 'uuid', 'notes', 'confirmedVia', 'confirmedBy', 'confirmedName', 'signTokenHash', 'signTokenExpires'],
    fieldOrder: ['date', 'ramsId', 'ramsVersion', 'siteId', 'employeeId', 'subcontractorId', 'personName', 'briefedBy', 'confirmedAt'],
    sortField: 'date',
    sortOrder: -1,
    labelOverrides: {
      ramsId: 'RAMS',
      ramsVersion: 'Version',
      siteId: 'Site',
      employeeId: 'Employee',
      subcontractorId: 'Subcontractor',
      personName: 'Operative',
      briefedBy: 'Briefed by',
      confirmedAt: 'Confirmed on phone',
    },
    fieldTransforms: {
      ramsId: {
        fromModel: 'rams',
        matchField: '_id',
        returnField: 'title',
        linkTo: (matched) => linkTo('rams', matched.uuid)
      },
      siteId: {
        fromModel: 'site',
        matchField: '_id',
        returnField: 'title',
        linkTo: (matched) => linkTo('site', matched.uuid)
      },
      employeeId: {
        fromModel: 'employee',
        matchField: '_id',
        returnField: 'name',
        linkTo: (matched) => linkTo('employee', matched.uuid)
      },
      subcontractorId: {
        fromModel: 'supplier',
        matchField: '_id',
        returnField: 'Name',
      },
      briefedBy: {
        fromModel: 'user',
        matchField: '_id',
        returnField: 'username',
      },
    },
  },
  induction: {
    title: 'Inductions',
    listPath: '/inductions',
    filters: [{ field: 'siteId', model: 'site', label: 'site', type: 'ref' }],
    description: {
      create: 'Record a company induction (once per person) or a site induction.',
      manage: 'Who has had their company induction, who has been inducted onto which site, and when a re-induction is due.',
    },
    linkField: 'date',
    hideFields: ['_id', 'createdAt', 'updatedAt', 'uuid', 'notes', 'topics', 'acknowledgedAt', 'acknowledgedVia', 'acknowledgedBy'],
    fieldOrder: [
      'date', 'kind', 'siteId', 'employeeId', 'subcontractorId', 'personName',
      'acknowledged', 'expiryDate', 'inductedBy',
    ],
    sortField: 'date',
    sortOrder: -1,
    labelOverrides: {
      kind: 'Induction',
      siteId: 'Site',
      employeeId: 'Employee',
      subcontractorId: 'Subcontractor',
      personName: 'Operative',
      acknowledged: 'Signed?',
      expiryDate: 'Due again',
      inductedBy: 'Inducted by',
    },
    fieldTransforms: {
      // Records from before company inductions have no kind: they're site inductions.
      kind: { emptyLabel: () => 'site' },
      siteId: {
        fromModel: 'site',
        matchField: '_id',
        returnField: 'title',
        linkTo: (matched) => linkTo('site', matched.uuid)
      },
      employeeId: {
        fromModel: 'employee',
        matchField: '_id',
        returnField: 'name',
        linkTo: (matched) => linkTo('employee', matched.uuid)
      },
      subcontractorId: {
        fromModel: 'supplier',
        matchField: '_id',
        returnField: 'Name',
      },
      inductedBy: {
        fromModel: 'user',
        matchField: '_id',
        returnField: 'username',
      },
    },
  },
  // ── HR records (see CRUDControllerConfig for access) ────────────────
  absenceRecord: {
    title: 'Sickness Absence',
    ...hrRecordPage('absenceRecord', (item) => `Sickness from ${hrPerson.dayText(item.startDate)}`,
      ['absence', 'fit-note', 'back', 'return-to-work'], { badges: (item) => hrStages.absenceBadges(item) }),
    // Narrowed to one person from their page (f_employeeId=<their uuid>).
    filters: [{ field: 'employeeId', model: 'employee', label: 'person', type: 'ref' }],
    createTitle: 'Record sickness',
    listPath: '/absencerecords',
    description: {
      create: 'Record a spell of sickness, its fit note and the return-to-work conversation.',
      manage: 'Sickness absence: dates, fit notes and return-to-work conversations.',
    },
    linkField: 'startDate',
    // System fields only: hideFields also hides a field on the form. The
    // overview node's list.columns decides the list's columns.
    hideFields: ['_id', 'createdAt', 'updatedAt', 'uuid'],
    fieldOrder: ['employeeId', 'startDate', 'endDate', 'reason', 'selfCertified', 'workRelated'],
    sortField: 'startDate',
    sortOrder: -1,
    department: ['human-resources'],
    labelOverrides: {
      employeeId: 'Employee', startDate: 'From', endDate: 'Back', selfCertified: 'Self-certified',
      workRelated: 'Work-related', 'fitNote.receivedDate': 'Fit note received', 'fitNote.status': 'Fit note says',
      'fitNote.validUntil': 'Fit note until', 'fitNote.adjustments': 'Adjustments advised',
      'returnToWork.date': 'Return-to-work conversation', 'returnToWork.heldBy': 'Held by', 'returnToWork.notes': 'Return-to-work notes',
    },
    fieldTransforms: {
      employeeId: {
        fromModel: 'employee',
        matchField: '_id',
        returnField: 'name',
        linkTo: (matched) => linkTo('employee', matched.uuid)
      },
    },
  },
  familyLeave: {
    title: 'Family Leave',
    ...hrRecordPage('familyLeave', (item) => `${item.type} leave`, ['leave', 'pay', 'notice', 'keeping-in-touch', 'back']),
    // Statutory pay written in full.
    optionLabels: { statutoryPay: { ...hrStages.PAY_LABELS } },
    // Narrowed to one person from their page (f_employeeId=<their uuid>).
    filters: [{ field: 'employeeId', model: 'employee', label: 'person', type: 'ref' }],
    createTitle: 'Record family leave',
    listPath: '/familyleaves',
    description: {
      create: 'Record maternity, paternity, adoption, shared parental, neonatal, carer\'s or bereavement leave.',
      manage: 'Family and statutory leave: notice, dates, keeping-in-touch days and statutory pay.',
    },
    linkField: 'type',
    // System fields only: hideFields also hides a field on the form. The
    // overview node's list.columns decides the list's columns.
    hideFields: ['_id', 'createdAt', 'updatedAt', 'uuid'],
    fieldOrder: ['employeeId', 'type', 'dueDate', 'startDate', 'endDate', 'expectedReturnDate', 'statutoryPay', 'kitDaysUsed'],
    sortField: 'startDate',
    sortOrder: -1,
    department: ['human-resources'],
    labelOverrides: {
      employeeId: 'Employee', dueDate: 'Due / placement', noticeReceivedDate: 'Notice received',
      startDate: 'From', endDate: 'To', expectedReturnDate: 'Expected back', statutoryPay: 'Statutory pay',
      kitDaysUsed: 'KIT days used',
    },
    fieldTransforms: {
      employeeId: {
        fromModel: 'employee',
        matchField: '_id',
        returnField: 'name',
        linkTo: (matched) => linkTo('employee', matched.uuid)
      },
    },
    tabsby: 'type',
    tabsValues: [
      { value: 'all', label: 'All' },
      { value: 'Maternity', label: 'Maternity' },
      { value: 'Paternity', label: 'Paternity' },
      { value: 'Adoption', label: 'Adoption' },
      { value: 'Shared parental', label: 'Shared parental' },
    ],
  },
  hrCase: {
    title: 'Disciplinary & Grievance',
    ...hrRecordPage('hrCase', (item) => `${item.type} case`, ['case', 'investigation', 'hearing', 'outcome', 'appeal', 'close']),
    // Narrowed to one person from their page (f_employeeId=<their uuid>).
    filters: [{ field: 'employeeId', model: 'employee', label: 'person', type: 'ref' }],
    createTitle: 'Open a case',
    listPath: '/hrcases',
    description: {
      create: 'Open a disciplinary, grievance or capability case.',
      manage: 'Disciplinary, grievance and capability cases, following the Acas Code of Practice.',
    },
    linkField: 'type',
    // System fields only: hideFields also hides a field on the form. The
    // overview node's list.columns decides the list's columns.
    hideFields: ['_id', 'createdAt', 'updatedAt', 'uuid'],
    fieldOrder: ['employeeId', 'type', 'status', 'raisedDate', 'hearingDate', 'outcome', 'warningExpiryDate'],
    sortField: 'raisedDate',
    sortOrder: -1,
    department: ['human-resources'],
    labelOverrides: {
      employeeId: 'Employee', raisedDate: 'Raised', hearingDate: 'Hearing', hearingChair: 'Chaired by',
      companion: 'Accompanied by', investigationFindings: 'Investigation findings', outcomeDate: 'Outcome given',
      outcomeReasons: 'Reasons', warningExpiryDate: 'Warning expires', appealDate: 'Appeal heard', appealOutcome: 'Appeal outcome',
      closedDate: 'Closed',
    },
    fieldTransforms: {
      employeeId: {
        fromModel: 'employee',
        matchField: '_id',
        returnField: 'name',
        linkTo: (matched) => linkTo('employee', matched.uuid)
      },
    },
    tabsby: 'status',
    tabsValues: [
      { value: 'all', label: 'All' },
      { value: 'Raised', label: 'Raised' },
      { value: 'Investigating', label: 'Investigating' },
      { value: 'Hearing arranged', label: 'Hearing arranged' },
      { value: 'Outcome given', label: 'Outcome given' },
      { value: 'Appeal', label: 'Appeal' },
      { value: 'Closed', label: 'Closed' },
    ],
  },
  employeeReview: {
    title: 'Reviews',
    ...hrRecordPage('employeeReview', (item) => (/review|appraisal/i.test(item.type) ? item.type : `${item.type} review`), ['review', 'next']),
    // Narrowed to one person from their page (f_employeeId=<their uuid>).
    filters: [{ field: 'employeeId', model: 'employee', label: 'person', type: 'ref' }],
    createTitle: 'Record a review',
    listPath: '/employeereviews',
    description: {
      create: 'Record a probation review, appraisal or one-to-one.',
      manage: 'Probation reviews, appraisals and one-to-ones, and when the next is due.',
    },
    linkField: 'type',
    // System fields only: hideFields also hides a field on the form. The
    // overview node's list.columns decides the list's columns.
    hideFields: ['_id', 'createdAt', 'updatedAt', 'uuid'],
    fieldOrder: ['employeeId', 'type', 'reviewDate', 'reviewer', 'outcome', 'nextReviewDate'],
    sortField: 'reviewDate',
    sortOrder: -1,
    department: ['human-resources'],
    labelOverrides: { employeeId: 'Employee', reviewDate: 'Date', nextReviewDate: 'Next review' },
    fieldTransforms: {
      employeeId: {
        fromModel: 'employee',
        matchField: '_id',
        returnField: 'name',
        linkTo: (matched) => linkTo('employee', matched.uuid)
      },
    },
    tabsby: 'type',
    tabsValues: [
      { value: 'all', label: 'All' },
      { value: 'Probation', label: 'Probation' },
      { value: 'Annual appraisal', label: 'Annual appraisal' },
      { value: 'One-to-one', label: 'One-to-one' },
    ],
  },
  employeeChecklist: {
    title: 'Starter & Leaver Checklists',
    createPage: false, // started from the person's page, not the Create page
    // Narrowed to one person from their page (f_employeeId=<their uuid>).
    filters: [{ field: 'employeeId', model: 'employee', label: 'person', type: 'ref' }],
    createTitle: 'Start a checklist',
    listPath: '/employeechecklists',
    description: {
      create: 'Start a checklist for someone joining or leaving.',
      manage: 'Starter and leaver checklists: what is done and what is still open.',
    },
    linkField: 'type',
    // System fields only: hideFields also hides a field on the form. The
    // overview node's list.columns decides the list's columns.
    hideFields: ['_id', 'createdAt', 'updatedAt', 'uuid', ...TICK_PATHS], // ticks: set on the checklist page only
    fieldOrder: ['employeeId', 'type', 'dueDate', 'completedDate'],
    sortField: 'dueDate',
    sortOrder: -1,
    department: ['human-resources'],
    labelOverrides: { employeeId: 'Employee', dueDate: 'Start / last day', completedDate: 'Completed' },
    // The steps card works each step out from the records (checklistService).
    page: {
      cards: [{ key: 'checklist-steps', label: 'Steps', view: __path.join('tailwindcss', 'employeeChecklist', '_card-steps') }, 'details'],
    },
    readLocals: async (item) => {
      const { steps, progress, facts } = await checklists.describe(item);
      const e = facts.employee;
      return { checklist: { steps, progress, person: e ? { name: e.name, href: linkTo('employee', e.uuid) } : null } };
    },
    fieldTransforms: {
      employeeId: {
        fromModel: 'employee',
        matchField: '_id',
        returnField: 'name',
        linkTo: (matched) => linkTo('employee', matched.uuid)
      },
    },
    tabsby: 'type',
    tabsValues: [
      { value: 'all', label: 'All' },
      { value: 'Starter', label: 'Starter' },
      { value: 'Leaver', label: 'Leaver' },
    ],
  },
  healthSurveillance: {
    title: 'Health Surveillance',
    ...hrRecordPage('healthSurveillance', (item) => `${item.type} check`, ['check', 'next']),
    // Narrowed to one person from their page (f_employeeId=<their uuid>).
    filters: [{ field: 'employeeId', model: 'employee', label: 'person', type: 'ref' }],
    createTitle: 'Record a health check',
    listPath: '/healthsurveillances',
    description: {
      create: 'Record a HAVS, skin, hearing or lung function check.',
      manage: 'Health surveillance checks for people exposed to vibration, noise, dust or chemicals.',
    },
    linkField: 'type',
    // System fields only: hideFields also hides a field on the form. The
    // overview node's list.columns decides the list's columns.
    hideFields: ['_id', 'createdAt', 'updatedAt', 'uuid'],
    fieldOrder: ['employeeId', 'type', 'checkDate', 'outcome', 'provider', 'nextDueDate'],
    sortField: 'nextDueDate',
    sortOrder: 1,
    department: ['health-safety'],
    labelOverrides: { employeeId: 'Employee', checkDate: 'Checked', nextDueDate: 'Next due' },
    fieldTransforms: {
      employeeId: {
        fromModel: 'employee',
        matchField: '_id',
        returnField: 'name',
        linkTo: (matched) => linkTo('employee', matched.uuid)
      },
    },
  },
  trainingRecord: {
    title: 'Training & Cards',
    // Narrowed to one person from their page (f_employeeId=<their uuid>).
    filters: [{ field: 'employeeId', model: 'employee', label: 'person', type: 'ref' }],
    listPath: '/trainingrecords',
    description: {
      create: 'Record a site card, plant ticket, first aid certificate or course.',
      manage: 'Training and cards held by employees and subcontractors, with expiry dates.',
    },
    linkField: 'type',
    hideFields: ['_id', 'createdAt', 'updatedAt', 'uuid', 'notes', 'provider', 'issuedDate'],
    fieldOrder: [
      'type', 'title', 'employeeId', 'subcontractorId', 'personName',
      'cardNumber', 'expiryDate', 'checkedDate',
    ],
    sortField: 'expiryDate',
    sortOrder: 1,
    labelOverrides: {
      title: 'Detail',
      employeeId: 'Employee',
      subcontractorId: 'Subcontractor',
      personName: 'Operative',
      cardNumber: 'Card no.',
      issuedDate: 'Issued',
      expiryDate: 'Expires',
      checkedDate: 'Checked',
    },
    fieldTransforms: {
      employeeId: {
        fromModel: 'employee',
        matchField: '_id',
        returnField: 'name',
        linkTo: (matched) => linkTo('employee', matched.uuid)
      },
      subcontractorId: {
        fromModel: 'supplier',
        matchField: '_id',
        returnField: 'Name',
      },
    },
  },
  vehicleService: {
    title: 'Service History',
    // Stated explicitly: `listPath` (tile) defaults to camelCase while the
    // route is lowercased, so these matched only because Express routing is
    // case-insensitive by default.
    listPath: '/vehicleservices',
    description: {
      create: 'Record a service, MOT or repair for a vehicle.',
      manage: 'View and manage vehicle service history and costs.',
    },
    linkField: 'date',
    hideFields: ['_id', 'createdAt', 'updatedAt', 'uuid'],
    // listOnlyHideFields: off the list only. hideFields also takes a field off
    // the create/edit form and drops it on save, so these could not be entered.
    listOnlyHideFields: ['notes', 'description',
      'providerContact', 'providerReference', 'invoiceReference',
      'partsReplaced', 'advisories'],
    fieldOrder: [
      'date', 'vehicleId', 'serviceType', 'status', 'provider',
      'mileageAtService', 'labourCost', 'partsCost', 'vatAmount', 'totalCost',
      'passed', 'paymentMethod',
      'nextServiceDueDate', 'nextServiceDueMileage'
    ],
    sortField: 'date',
    sortOrder: -1,
    department: ['maintenance'],
    labelOverrides: {
      vehicleId: 'Vehicle',
      serviceType: 'Type',
      mileageAtService: 'Mileage',
      labourCost: 'Labour',
      partsCost: 'Parts',
      vatAmount: 'VAT',
      totalCost: 'Total',
      passed: 'Passed?',
      paymentMethod: 'Payment',
      nextServiceDueDate: 'Next Due',
      nextServiceDueMileage: 'Next Due Miles'
    },
    fieldTransforms: {
      vehicleId: {
        fromModel: 'vehicle',
        matchField: '_id',
        returnField: 'registrationNumber',
        linkTo: (matched) => linkTo('vehicle', matched.uuid)
      }
    },
    tabsby: 'serviceType',
    tabsValues: [
      { value: 'all', label: 'All' },
      { value: 'Full Service', label: 'Full Service' },
      { value: 'MOT', label: 'MOT' },
      { value: 'Tyre Replacement', label: 'Tyres' },
      { value: 'Brake Service', label: 'Brakes' },
      { value: 'Oil Change', label: 'Oil Change' },
      { value: 'Other', label: 'Other' }
    ],
  },

  // Records the app writes about itself. The generic forms let an admin create,
  // edit or delete them, which meant inventing or erasing audit and security
  // history (and a hand-made workbook import broke its review page). They stay
  // listable and readable; only the app writes them.
  // Append-only logs: each row opens that one entry, read-only (logEntries).
  ...logEntries('auditLog', 'Audit Log', 'at', {
    page: {
      // The record the entry is about, while it still has one to open.
      actions: [{
        label: 'Open the record', icon: 'bi-box-arrow-up-right', primary: true,
        href: (item) => (item?.docUuid && item.collectionName && item.op !== 'delete'
          ? linkTo(String(item.collectionName).toLowerCase(), item.docUuid) : null),
      }],
    },
  }),
  ...logEntries('securityEvent', 'Security Events', 'createdAt'),
  ...logEntries('kashflowApiLog', 'KashFlow API Log', 'createdAt'),
  ...logEntries('paperlessApiLog', 'Paperless API Log', 'createdAt'),
  ...logEntries('staffologyApiLog', 'Staffology API Log', 'createdAt'),
  workbookImport: {
    title: 'Workbook Imports',
    deny: ['c', 'u'],
  },
  // Settings are changed at Admin → Configuration, which validates each value
  // and keeps secrets write-only. The generic pages listed secret ciphertext
  // and let a key (SESSION_SECRET included) be overwritten or deleted directly.
  appConfig: {
    title: 'App Config',
    deny: ['c', 'r', 'u', 'd', 'l'],
  },

  // Settings models with no uuid. Each is saved only by its own page, which
  // validates what it stores (overrides, job-role grants, uploaded images,
  // one document per person or singleton). The generic forms skipped that,
  // and a record they made had no uuid, so it could never be opened, edited
  // or deleted again. Their lists stay for admins; each row opens the page
  // that edits it. NO_UUID_SETTINGS_MODELS below is checked by a test.
  ...settingsOnly('alertDestination', 'Alert destinations', settingsPageHref('/admin/alerts'), { linkField: 'name', hideFields: ['target', 'secret'] }),
  ...settingsOnly('alertRoute', 'Alert routes', settingsPageHref('/admin/alerts'), { linkField: 'typeKey' }),
  ...settingsOnly('alert', 'Alerts', settingsPageHref('/admin/alerts/history'), { linkField: 'createdAt' }),
  ...settingsOnly('appIcon', 'App Icon', settingsPageHref('/admin/branding'), { linkField: 'mime', hideFields: ['data', 'singleton'] }),
  ...settingsOnly('emailBranding', 'Email Branding', settingsPageHref('/admin/emails/branding'), {
    linkField: 'headerEnabled',
    hideFields: ['headerHtml', 'footerHtml', 'singleton'],
  }),
  ...settingsOnly('letterhead', 'Letterheads', '/company-docs/letterhead', {
    linkField: 'companyName',
    hideFields: ['logoData'],
  }),
  ...settingsOnly('homeLayout', 'Home Layouts', settingsPageHref('/admin/overviews'), {
    linkField: 'key',
    // A role's starting layout has its own page; a person's own layout is
    // changed by them at Home → Customise, so it has no admin page to open.
    rowHref: (row) => (row.scope === 'role' ? settingsPageHref('/admin/overviews/home/:role', { role: row.key }) : null),
  }),
  ...settingsOnly('jobRoleConfig', 'Job Role Changes', settingsPageHref('/admin/job-roles'), {
    linkField: 'slug',
    rowHref: (row) => settingsPageHref('/admin/job-roles/:slug', { slug: row.slug }),
  }),
  ...settingsOnly('overviewConfig', 'Overview Changes', settingsPageHref('/admin/overviews'), {
    linkField: 'key',
    rowHref: (row) => (['area', 'node'].includes(row.kind)
      ? settingsPageHref(`/admin/overviews/${row.kind}/:key`, { key: row.key }) : null),
  }),
  // Append-only versions of the company's Customise changes, written only by
  // companyConfigService; going back to one is done on the Customise page.
  ...settingsOnly('companyConfigVersion', 'Customise Versions', '/settings/customise', { linkField: 'number' }),
  // One per person, changed by that person on their account page.
  ...settingsOnly('navPreference', 'Navigation Preferences', '/user/account/navigation', { rowHref: () => null }),
  ...settingsOnly('layoutPreference', 'Layout Preferences', '/user/account/layout', { rowHref: () => null }),
  ...settingsOnly('learningPreference', 'Learning Preferences', '/learning', { rowHref: () => null }),
};

export default listControllerConfig;

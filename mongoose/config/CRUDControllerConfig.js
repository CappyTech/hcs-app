import __listControllerConfig from './listControllerConfig.js';
const { OcrDocument } = __listControllerConfig;
import path from 'path';
import __attendanceService from '../services/attendanceService.js';
import auditLog from '../../services/auditLogService.js';
import crypto from 'crypto';
import { onlyPages } from '../../services/routeInventoryService.js';
import rbac from './rolePermissionsConfig.js';
import accessGroups from './accessGroupsConfig.js';
import mdb from '../services/mongooseDatabaseService.js';
import { stripSubcontractorPay } from '../models/mongoose/INTERNAL/attendance.js';
import { cisSupplierQuery } from '../../services/cisService.js';
import __taskService from '../services/taskService.js';
import __holidayRequestService from '../services/holidayRequestService.js';
import staffologyRates from '../services/staffologyRateSyncService.js';
import attendanceRates from '../services/attendanceRateService.js';
import { linkTo } from '../../services/linkService.js';
import hrPerson from '../services/hrPersonService.js';
import checklists from '../services/checklistService.js';
import hrStages from '../services/hrStageService.js';
import permissionWords from '../../services/permissionWordsService.js';
import { viewerOpens } from '../services/tileAccessService.js';
import learningPrefs from '../services/learningPreferenceService.js';

/**
 * Copy the latest probation review's outcome onto the employee
 * (probation.outcome); an extension also moves probation.endDate to the next
 * review. Latest by review date, not the one just saved: entering an older
 * review afterwards used to overwrite a later "Passed". Other review types
 * leave the employee alone.
 */
const PROBATION_OUTCOMES = { Passed: 'passed', Extended: 'extended', Failed: 'failed' };
export async function syncProbationFromReview(doc) {
  if (!doc || doc.type !== 'Probation' || !doc.employeeId) return;
  const Review = mdb.INTERNAL?.employeeReview;
  const latest = Review
    ? await Review.findOne({ employeeId: doc.employeeId, type: 'Probation', outcome: { $in: Object.keys(PROBATION_OUTCOMES) } })
      .sort({ reviewDate: -1, createdAt: -1 }).lean()
    : doc;
  const outcome = PROBATION_OUTCOMES[latest?.outcome];
  if (!outcome) return;
  const set = { 'probation.outcome': outcome };
  if (outcome === 'extended' && latest.nextReviewDate) set['probation.endDate'] = latest.nextReviewDate;
  await mdb.INTERNAL?.employee?.updateOne({ _id: doc.employeeId }, { $set: set });
}

// Vehicles have no name/title field, so reference dropdowns fell back to the
// raw ObjectId. Label them by registration, then make and model.
const vehicleLabel = (vehicle) => {
  const makeModel = [vehicle.make, vehicle.model].filter(Boolean).join(' ');
  const reg = vehicle.registrationNumber || 'No registration';
  return makeModel ? `${reg} – ${makeModel}` : reg;
};

/**
 * Generic POST /attendance for a non-admin: the record is the caller's own.
 *
 * The self-service form (attendanceController.submitAttendance) forces the
 * owner to the logged-in user's linked employee or subcontractor and leaves
 * approval to an admin. The generic CRUD create route reaches the same
 * collection, so it applies the same rules: the owner field is the caller's
 * linked record (a different one is refused) and the status is pending.
 * Employees may give hoursWorked or dayRate, as on the self-service form;
 * a subcontractor's record holds neither (they're paid via CIS invoices).
 * Admins are untouched.
 *
 * Throws an error with `statusCode` 403 so the generic error handler renders
 * a Forbidden page rather than a 500.
 */
const ATTENDANCE_OWNER_FIELD = { employee: 'employeeId', subcontractor: 'subcontractorId' };
// An employee raising their own holiday request: no job role gives them HR
// edit, which would let them raise requests for anyone.
export const holidaySelfServiceOnly = (req) =>
  req.user?.role === 'employee' && !rbac.hasGroup(req.user, 'hr', 'edit');

// Set only by the approval routes (attendanceApprovalService), never a form.
const ATTENDANCE_APPROVAL_FIELDS = [
  'siteApprovedBy', 'siteApprovedAt', 'approvedBy', 'approvedAt',
  'rejectedBy', 'rejectedAt', 'rejectionReason',
];

// The hourly rate saved on a day (attendance.savedRate): never from a form.
const ATTENDANCE_RATE_FIELDS = ['savedRate.hourly', 'savedRate.source', 'savedRate.at', 'savedRate.estimated'];

const forbidden = (message) => Object.assign(new Error(message), { statusCode: 403, name: 'ForbiddenError' });

export function scopeAttendanceCreateToCaller(cleanedData, req) {
  const role = req?.user?.role;
  if (role === 'admin') return cleanedData;

  const ownerField = ATTENDANCE_OWNER_FIELD[role];
  if (!ownerField) throw forbidden('You do not have permission to create attendance records.');

  const ownerId = req.user[ownerField];
  if (!ownerId) {
    throw forbidden(`Your account is not linked to ${role === 'employee' ? 'an employee' : 'a subcontractor'} record.`);
  }

  const submitted = cleanedData[ownerField];
  if (submitted !== undefined && submitted !== null && String(submitted) !== String(ownerId)) {
    throw forbidden('You can only create attendance records for yourself.');
  }
  for (const field of Object.values(ATTENDANCE_OWNER_FIELD)) {
    if (field !== ownerField && cleanedData[field] !== undefined && cleanedData[field] !== null) {
      throw forbidden('You can only create attendance records for yourself.');
    }
    delete cleanedData[field];
  }
  cleanedData[ownerField] = ownerId;

  cleanedData.status = 'pending';
  stripSubcontractorPay(cleanedData);

  return cleanedData;
}

// People to suggest as a site's managers: those holding a site job role who are
// on the site's attendance this week (Monday to Sunday).
export async function siteManagerSuggestions(item) {
  const Attendance = mdb.INTERNAL?.attendance;
  const User = mdb.INTERNAL?.user;
  if (!item?._id || !Attendance || !User) return [];
  const start = new Date();
  start.setHours(0, 0, 0, 0);
  start.setDate(start.getDate() - ((start.getDay() + 6) % 7));
  const end = new Date(start);
  end.setDate(end.getDate() + 7);
  const employeeIds = (await Attendance.distinct('employeeId', { siteId: item._id, date: { $gte: start, $lt: end } })).filter(Boolean);
  if (!employeeIds.length) return [];
  return User.distinct('_id', { employeeId: { $in: employeeIds }, roles: { $in: ['siteManager', 'supervisor'] } });
}

// Staged HR records: the start form asks only for hrStages.START_FIELDS; the
// rest is filled in later, one section at a time, from the record's own page.
const SYSTEM_PATHS = ['_id', '__v', 'uuid', 'createdAt', 'updatedAt'];
const hrStartOnly = (model) => () => {
  const paths = Object.keys(mdb.INTERNAL?.[model]?.schema?.paths || {}).map((k) => k.split('.')[0]);
  return hrStages.laterFields(model, [...new Set(paths)].filter((k) => !SYSTEM_PATHS.includes(k)));
};

export default {
  purchase: {
    middleware: {
      read: ['ensureRoles:admin,accountant,subcontractor'],
    },
    ownershipFields: {
      subcontractor: 'SupplierId',
    },
    // listControllerConfig sets strictOrder:true to limit list columns, but the read
    // view needs all fields (including LineItems and PaymentLines for the sidebar).
    strictOrder: false,
  },
  default: {
    middleware: {
      read: ['ensureRole:admin'],
      create: ['ensureRole:admin'],
      update: ['ensureRole:admin'],
      delete: ['ensureRole:admin'],
    }
  },
  attendance: {
    title: 'Attendance',
    // jobRegisterId is set by the weekly sheet (and its import), never typed in.
    // The saved rate is set only by attendanceRateService, so an admin
    // correcting a day (even in a closed week) keeps the rate it was paid at.
    readOnly: ['uuid', 'createdAt', 'jobRegisterId', ...ATTENDANCE_APPROVAL_FIELDS, ...ATTENDANCE_RATE_FIELDS],
    hideFields: ['_id', '__v'],
    // Non-admins: own record only, pending; and no records inside a
    // locked/submitted payroll run. Site Ops edit (a job role) records for
    // anyone; the payroll lock still applies. Only admin creates a record
    // already past pending: everyone else goes through the approval routes.
    // Nobody gives a subcontractor's record hours or a day rate (the model's
    // pre-validate drops them too; useSave below runs it on update).
    beforeCreate: async (cleanedData, req) => {
      stripSubcontractorPay(cleanedData);
      if (req.user?.role === 'admin') return;
      for (const field of ATTENDANCE_APPROVAL_FIELDS) delete cleanedData[field];
      if (rbac.hasGroup(req.user, 'siteOps', 'edit')) {
        cleanedData.status = 'pending';
      } else {
        scopeAttendanceCreateToCaller(cleanedData, req);
      }
      const { getLockedRunForDate } = __attendanceService;
      const lockedRun = await getLockedRunForDate(cleanedData.date);
      if (lockedRun) {
        throw new Error(`This date falls in a ${lockedRun.status} payroll period and can no longer be edited.`);
      }
    },
    fieldOrder: [
      'date', 'type', 'status',
      'employeeId', 'subcontractorId',
      'projectId', 'locationId', 'siteAssignmentId',
      'hoursWorked', 'dayRate',
      'notes',
      'uuid', 'createdAt', 'updatedAt'
    ],
    labelOverrides: {
      employeeId: 'Employee',
      subcontractorId: 'Subcontractor',
      projectId: 'Project',
      locationId: 'Location',
      jobRegisterId: 'Job',
      siteAssignmentId: 'Site Assignment',
      hoursWorked: 'Hours Worked',
      dayRate: 'Day Rate'
    },
    validators: {
      date: value => !isNaN(Date.parse(value)),
      type: value => ['off', 'holiday', 'sick', 'work', 'training', 'leave'].includes(value),
      status: value => ['planned', 'pending', 'site-approved', 'approved', 'rejected'].includes(value),
      hoursWorked: value => typeof value === 'number' && value >= 0,
      dayRate: value => typeof value === 'number' && value >= 0,
    },
    // An admin can create a day already approved, or set a day's status to
    // approved here: save its rate as the approval routes do.
    afterCreate: async (doc) => {
      if (doc?.status === 'approved') await attendanceRates.stampApproved([doc]);
    },
    afterUpdate: async (doc, req, { previous } = {}) => {
      if (doc?.status === 'approved' && previous?.status !== 'approved') await attendanceRates.stampApproved([doc]);
    },
    useSave: true, // findOne+save so pre-validate drops a subcontractor's hours/day rate on update
    middleware: {
      read: ['ensureRoles:admin,employee,subcontractor'],
      create: ['ensureRoles:admin,employee,subcontractor'],
      update: ['ensureRole:admin'],
      delete: ['ensureRole:admin'],
    },
    ownershipFields: {
      employee: 'employeeId',
      subcontractor: 'subcontractorId',
    },
    xorGroups: [
      ['employeeId', 'subcontractorId'],
      ['hoursWorked', 'dayRate']
    ],
    referenceFilters: {
      // Subcontractor pickers list CIS subcontractors only (cisService.cisSupplierQuery)
      subcontractorId: cisSupplierQuery(),
      employeeId: { status: 'active' },
      projectId: { Status: { $nin: ['Archived', 'Completed'] } }
    },
    referenceLabelFormat: {
      // Projects: Show number, name, and status label
      projectId: (project) => {
        const statusLabel = project.Status || 'Unknown';
        const projectReference = project.Number ?? '';
        const projectName = project.Name ?? 'Unnamed Project';
        const prefix = projectReference ? `#${projectReference} – ` : '';
        return `${prefix}${projectName} (${statusLabel})`;
      },

      // Subcontractors: Show name
      subcontractorId: (supplier) => {
        return supplier.Name || supplier.name || 'Unnamed Subcontractor';
      },

      // Employees: Show name
      employeeId: (employee) => {
        return employee.name || employee.Name || 'Unnamed Employee';
      },

      // Locations: Show name or address
      locationId: (location) => {
        return location.name || location.Name || [location.address, location.city, location.postalCode].filter(Boolean).join(', ') || 'Unnamed Location';
      },

      // Site Assignments: Show title or reference
      siteAssignmentId: (assignment) => {
        return assignment.title || assignment.Name || assignment.name || 'Assignment';
      }
    },
    fieldTransforms: {
      projectId: {
        linkTo: (matched) => linkTo('project', matched)
      },
      employeeId: {
        linkTo: (matched) => linkTo('employee', matched.uuid)
      },
      subcontractorId: {
        linkTo: (matched) => linkTo('supplier', matched)
      },
      locationId: {
        linkTo: (matched) => linkTo('location', matched.uuid)
      },
      siteAssignmentId: {
        // The field's ref is 'assignment'; there is no siteAssignment model or route.
        linkTo: (matched) => linkTo('assignment', matched.uuid)
      }
    }
  },
  site: {
    title: 'Site',
    readOnly: ['uuid', 'createdAt'],
    // The list hides quoteId; the form needs it, and hideFields also locks a field.
    // cdm and emergency are edited only on /site/:uuid/cdm and /emergency.
    hideFields: ['_id', 'createdAt', 'updatedAt', 'uuid', 'cdm', 'emergency'],
    fieldOrder: ['title', 'status', 'startDate', 'endDate', 'location', 'locationId', 'projectId', 'quoteId', 'siteManagers', 'notes'],
    labelOverrides: {
      location: 'Address',
      locationId: 'Saved location',
      projectId: 'Project',
      quoteId: 'Quote',
      siteManagers: 'Site managers / supervisors',
    },
    // The picker offers only people holding a site role.
    referenceFilters: {
      siteManagers: { roles: { $in: ['siteManager', 'supervisor'] } },
    },
    referenceLabelFormat: {
      quoteId: (q) => [`Quote ${q.Number}`, q.CustomerName].filter(Boolean).join(' — '),
    },
    // Job roles can't be set on the create-user form, so + wouldn't help here.
    refNoCreate: ['siteManagers'],
    // The site page's parts, each edited on its own (sectionService). Emergency
    // and CDM keep their own editors and routes.
    sections: [
      { key: 'details', label: 'Details', icon: 'bi-info-circle',
        fields: ['title', 'status', 'startDate', 'endDate', 'location', 'notes'],
        // Completing a site changes what the managers card says.
        refresh: ['managers'],
        card: path.join('tailwindcss', 'site', '_section-details') },
      { key: 'links', label: 'Linked records', icon: 'bi-link-45deg',
        fields: ['locationId', 'projectId', 'quoteId'],
        card: path.join('tailwindcss', 'site', '_section-links') },
      { key: 'managers', label: 'Site managers / supervisors', icon: 'bi-person-badge',
        description: 'Site managers and supervisors see this site and its records while they are named here and it is not completed.',
        fields: ['siteManagers'],
        suggest: { siteManagers: siteManagerSuggestions },
        card: path.join('tailwindcss', 'site', '_section-managers') },
      { key: 'emergency', label: 'Emergency and welfare', icon: 'bi-hospital',
        card: path.join('tailwindcss', 'site', '_section-emergency'),
        editor: (item) => `/site/${item.uuid}/emergency`,
        canEdit: async (req, item) => (await import('../controllers/cdmController.js')).canEditCdm(req, item) },
      { key: 'cdm', label: 'CDM 2015', icon: 'bi-clipboard-check', module: 'cdm',
        card: path.join('tailwindcss', 'site', '_section-cdm'),
        editor: (item) => `/site/${item.uuid}/cdm`,
        canEdit: async (req, item) => (await import('../controllers/cdmController.js')).canEditCdm(req, item) },
    ],
    referenceEmpty: {
      siteManagers: {
        text: 'Nobody holds the Site Manager or Supervisor job role yet.',
        href: '/users',
        link: 'Give someone the job role on their user record.',
      },
    },
    clearWhenBlank: {
      siteManagers: [], locationId: null, projectId: null, quoteId: null,
      startDate: null, endDate: null, notes: '',
    },
    multilineFields: ['notes'],
    crossValidate: (body) => (
      body.startDate && body.endDate && new Date(body.endDate) < new Date(body.startDate)
        ? ['The end date is before the start date.'] : []
    ),
    validators: {
      title: value => typeof value === 'string' && value.length >= 3,
      status: value => ['Planned', 'In Progress', 'Completed'].includes(value),
    },
    middleware: {
      read: ['ensureRole:admin'],
      create: ['ensureRole:admin'],
      update: ['ensureRole:admin'],
      delete: ['ensureRole:admin'],
    }
  },
  siteAssignment: {
    readOnly: ['uuid', 'createdAt'],
    validators: {
      startDate: value => !isNaN(Date.parse(value)),
      endDate: value => !isNaN(Date.parse(value)) || value === null,
      employeeId: value => typeof value === 'string' && value.length > 0,
      siteId: value => typeof value === 'string' && value.length > 0,
    },
    middleware: {
      read: ['ensureRole:admin'],
      create: ['ensureRole:admin'],
      update: ['ensureRole:admin'],
      delete: ['ensureRole:admin'],
    }
  },
  employee: {
    // Rate provenance is written only by staffologyRateSyncService.
    readOnly: ['uuid', 'createdAt', 'payroll.rateSource', 'payroll.ratesSyncedAt'],
    // The record page's cards, each edited on its own (sectionService).
    sections: [
      { key: 'details', label: 'Details', icon: 'bi-person',
        fields: ['name', 'status', 'type', 'position', 'department', 'email', 'phoneNumber', 'hireDate',
          'managerId', 'subcontractorSupplierId', 'overhead', 'ir35'] },
      { key: 'personal', label: 'Personal', icon: 'bi-house',
        fields: ['dateOfBirth', 'address', 'contactName', 'contactNumber'] }, // contact*: the emergency contact
      { key: 'contract', label: 'Contract', icon: 'bi-file-earmark-text',
        fields: ['contract', 'probation', 'writtenStatement'] },
      // Its own card so "Start leaving" asks for these three things only.
      { key: 'leaving', label: 'Leaving', icon: 'bi-box-arrow-right', fields: ['leaving'] },
      { key: 'rates', label: 'Rates', icon: 'bi-cash',
        fields: ['hourlyRate', 'dailyRate', 'weeklyRate', 'monthlyRate', 'yearlyRate', 'definedRate'],
        note: (item) => (item.payroll?.rateSource === 'staffology' ? 'From Staffology' : '') },
      { key: 'holiday-policy', label: 'Holiday policy', icon: 'bi-calendar-check', fields: ['holidayPolicy'] },
      { key: 'right-to-work', label: 'Right to work', icon: 'bi-passport', fields: ['rightToWork'] },
      // Payroll details stay out of sight for anyone who can't change them.
      { key: 'payroll', label: 'Payroll', icon: 'bi-bank', fields: ['payroll'], visible: 'editors' },
    ],
    useSave: true, // use findOne+save so pre-validate rate computation hooks fire on update
    validators: {
      email: value => /\S+@\S+\.\S+/.test(value),
      startDate: value => !isNaN(Date.parse(value))
    },
    labelOverrides: {
      ir35: 'IR35',
      subcontractorSupplierId: 'Linked Supplier',
      overhead: 'Overhead (work not costed to a job)',
      dateOfBirth: 'Date of birth',
      'address.line1': 'Address line 1',
      'address.line2': 'Address line 2',
      'rightToWork.documentType': 'Document type',
      'rightToWork.checkedDate': 'Date checked',
      'rightToWork.expiryDate': 'Right to work expires (leave blank if unlimited)',
      'probation.endDate': 'Probation ends',
      'probation.outcome': 'Probation outcome',
      'writtenStatement.issuedDate': 'Written statement of terms issued',
      'writtenStatement.signedDate': 'Written statement signed',
      // This list replaces the list config's on forms, so the emergency contact is named here too.
      contactName: 'Emergency contact name',
      contactNumber: 'Emergency contact phone',
      'leaving.noticeGivenDate': 'Notice given',
      'leaving.lastWorkingDate': 'Last working day',
      'leaving.reason': 'Reason for leaving',
    },
    middleware: {
      read: ['ensureRoles:admin,employee'],
      create: ['ensureRole:admin'],
      update: ['ensureRole:admin'],
      delete: ['ensureRole:admin'],
    },
    ownershipFields: {
      employee: '_id',
    },
    // Staffology mode: a linked employee's rates come from Staffology
    // (staffologyRateSyncService), so the form shows them read-only and never
    // writes them; a hand edit would be overwritten on the next sync anyway.
    recordLocks: async (item) => (await staffologyRates.ratesLocked(item)
      ? { fields: staffologyRates.RATE_FIELDS, note: staffologyRates.LOCK_NOTE }
      : { fields: [] }),
    // A Payroll ID set or changed here is a (re-)link: take the rates now.
    afterCreate: async (doc) => {
      if (doc?.payroll?.payrollId) await staffologyRates.syncRates({ employeeUuid: doc.uuid });
      // Someone added on the form gets a starter checklist. People brought in
      // by an import are existing staff and do not.
      await checklists.startStarterChecklist(doc, mdb.INTERNAL?.employeeChecklist);
    },
    afterUpdate: async (doc, req, { previous } = {}) => {
      const code = doc?.payroll?.payrollId || null;
      if (code && code !== (previous?.payroll?.payrollId || null)) {
        await staffologyRates.syncRates({ employeeUuid: doc.uuid });
      }
      // A last working day recorded for the first time starts the leaver checklist.
      if (hrPerson.leaverChecklistNeeded(previous, doc)) {
        await hrPerson.startLeaverChecklist(doc, mdb.INTERNAL?.employeeChecklist);
      }
    },
  },
  customer: {
    readOnly: ['uuid', 'createdAt'],
    middleware: {
      read: ['ensureRoles:admin,accountant,client'],
      create: ['ensureRole:admin'],
      update: ['ensureRole:admin'],
      delete: ['ensureRole:admin'],
    },
    ownershipFields: {
      client: '_id',
    },
  },
  holiday: {
    readOnly: ['uuid', 'createdAt'],
    validators: {
      date: value => !isNaN(Date.parse(value)),
      description: value => typeof value === 'string' && value.length > 0,
    },
    middleware: {
      read: ['ensureRole:admin'],
      create: ['ensureRole:admin'],
      update: ['ensureRole:admin'],
      delete: ['ensureRole:admin'],
    }
  },
  invoice: {
    readOnly: ['uuid', 'createdAt'],
    validators: {
      invoiceNumber: value => typeof value === 'string' && value.length > 0,
      amount: value => typeof value === 'number' && value >= 0,
      dueDate: value => !isNaN(Date.parse(value)),
    },
    middleware: {
      read: ['ensureRoles:admin,accountant,client'],
      create: ['ensureRole:admin'],
      update: ['ensureRole:admin'],
      delete: ['ensureRole:admin'],
    },
    ownershipFields: {
      client: 'CustomerId',
    },
  },
  location: {
    readOnly: ['uuid', 'createdAt'],
    validators: {
      name: value => typeof value === 'string' && value.length > 0,
      address: value => typeof value === 'string' && value.length > 0,
    },
    middleware: {
      read: ['ensureRole:admin'],
      create: ['ensureRole:admin'],
      update: ['ensureRole:admin'],
      delete: ['ensureRole:admin'],
    }
  },
  meta: {
    // Sync bookkeeping, written only by the sync run
    deny: ['c', 'u'],
    readOnly: ['uuid', 'createdAt', 'model', 'createdCount', 'updatedCount', 'checkedCount', 'lastFetchedAt'],
    validators: {
      key: value => typeof value === 'string' && value.length > 0,
      value: value => typeof value === 'string' && value.length > 0,
    },
    middleware: {
      read: ['ensureRole:admin'],
      create: ['ensureRole:admin'],
      update: ['ensureRole:admin'],
      delete: ['ensureRole:admin'],
    }
  },
  project: {
    readOnly: ['uuid', 'createdAt'],
    validators: {
      name: value => typeof value === 'string' && value.length > 0,
      description: value => typeof value === 'string' && value.length > 0,
      startDate: value => !isNaN(Date.parse(value)),
      endDate: value => !isNaN(Date.parse(value)) || value === null,
    },
    middleware: {
      read: ['ensureRoles:admin,accountant,client'],
      create: ['ensureRole:admin'],
      update: ['ensureRole:admin'],
      delete: ['ensureRole:admin'],
    },
    ownershipFields: {
      client: 'CustomerCode',
    },
  },
  quote: {
    readOnly: ['uuid', 'createdAt'],
    validators: {
      text: value => typeof value === 'string' && value.length > 0,
      author: value => typeof value === 'string' && value.length > 0,
      date: value => !isNaN(Date.parse(value)),
    },
    middleware: {
      read: ['ensureRoles:admin,accountant,client'],
      create: ['ensureRole:admin'],
      update: ['ensureRole:admin'],
      delete: ['ensureRole:admin'],
    },
    ownershipFields: {
      client: 'CustomerId',
    },
  },
  session: {
    // Written only by login and the session store. No generic page at all: the
    // record's _id is the session id itself (a signed-in cookie's secret) and
    // its payload holds the CSRF token and sign-in state, so a read address
    // would put both on screen and in browser history. People sign out
    // everywhere from their own account page.
    deny: ['c', 'r', 'u', 'd', 'l'],
    readOnly: ['id', 'createdAt'],
    validators: {
      userId: value => typeof value === 'string' && value.length > 0,
      expiresAt: value => !isNaN(Date.parse(value)),
    },
    middleware: {
      read: ['ensureRole:admin'],
      create: ['ensureRole:admin'],
      update: ['ensureRole:admin'],
      delete: ['ensureRole:admin'],
    }
  },
  supplier: {
    readOnly: ['uuid', 'Created', 'Updated'],
    validators: {
      Name: value => typeof value === 'string' && value.length > 0,
      Email: value => /\S+@\S+\.\S+/.test(value),
      Mobile: value => typeof value === 'string' && value.length > 0,
      Address1: value => typeof value === 'string' && value.length > 0,
      PostCode: value => typeof value === 'string' && value.length > 0,
      Telephone: value => typeof value === 'string' && value.length > 0,
      Website: value => typeof value === 'string' && (value.length === 0 || /^https?:\/\/.+/.test(value)),
    },
    middleware: {
      read: ['ensureRoles:admin,accountant,subcontractor,hmrc'],
      create: ['ensureRole:admin'],
      update: ['ensureRole:admin'],
      delete: ['ensureRole:admin'],
    },
    ownershipFields: {
      subcontractor: '_id',
    },
  },
  task: {
    // Singular so the create/edit heading reads "Create Task", not "Create Tasks".
    title: 'Task',
    description: 'Assign an actionable task to a team member. Set who owns it, when it is due, and how important it is.',
    readOnly: ['uuid', 'createdAt'],
    // Hide internal fields so the form only shows what a person actually fills in
    // (_id/__v previously leaked as a raw "Id" field with the ObjectId default fn).
    // source is set programmatically (manual vs system) — never via the form, so
    // it is stripped from the POST body too (a manual create can't spoof 'system').
    // The completion/recurrence/system bookkeeping fields are likewise code-only.
    hideFields: ['_id', '__v', 'uuid', 'completed', 'source', 'completedAt', 'completedBy', 'autoResolved', 'nextSpawnedAt', 'systemKey'],
    // Lead with the task itself and its owner, then the scheduling/importance
    // fields, then optional detail. strictOrder keeps stray schema fields out.
    fieldOrder: ['title', 'userId', 'dueDate', 'priority', 'recurrence', 'description', 'siteId'],
    strictOrder: true,
    labelOverrides: {
      userId: 'Assignee',
      siteId: 'Related site',
      dueDate: 'Due date',
      priority: 'Priority',
    },
    validators: {
      title: value => typeof value === 'string' && value.length > 0,
      description: value => !value || typeof value === 'string',
      dueDate: value => !value || !isNaN(Date.parse(value)),
      priority: value => !value || ['low', 'normal', 'high'].includes(value),
    },
    // Email the assignee, as quick add does (taskService.createTask). No email
    // when an admin assigns a task to themselves.
    afterCreate: async (doc, req) => {
      const task = typeof doc.toObject === 'function' ? doc.toObject() : doc;
      await __taskService.notifyTaskAssigned(task, { assignedBy: req.user?._id });
    },
    middleware: {
      read: ['ensureRole:admin'],
      create: ['ensureRole:admin'],
      update: ['ensureRole:admin'],
      delete: ['ensureRole:admin'],
    }
  },
  user: {
    title: 'User',
    // Lockout counters are written by login only; a lockout expires on its own.
    readOnly: ['uuid', 'createdAt', 'loginAttempts', 'lockedUntil'],
    // Security audit: record role/email changes made through the admin CRUD
    afterUpdate: async (updated, req, { previous }) => {
      if (previous && previous.role !== updated.role) {
        auditLog.record('role_changed', req, {
          userId: updated._id, username: updated.username,
          meta: { from: previous.role, to: updated.role },
        });
      }
      if (previous && previous.email !== updated.email) {
        auditLog.record('email_changed', req, {
          userId: updated._id, username: updated.username,
          meta: { from: previous.email, to: updated.email },
        });
      }
    },
    hideFields: ['_id', '__v', 'uuid', 'emailVerified', 'password', 'totpSecret', 'totpEnabled', 'totpBackupCodes', 'passkeys', 'emailVerificationToken', 'emailVerificationExpires', 'passwordResetToken', 'passwordResetExpires', 'smsResetOtp', 'smsResetExpires', 'customPermissions.departments', 'customPermissions.models', 'customPermissions.models.$*', 'customPermissions.routes',
      // Opaque unsubscribe token: authorises notification changes, so never shown
      'notificationToken',
      // Job roles change only through POST /admin/users/:uuid/roles (userRolesController)
      'roles', 'canSeeValues'],
    // …and the generic update must not write them either (create already
    // strips hideFields). customPermissions is edited on its own admin screen;
    // a stray value posted here would overwrite (or fail to cast) the whole set.
    bodyDeny: ['roles', 'canSeeValues', 'customPermissions'],
    fieldOrder: [
      'username', 'email', 'phoneNumber', 'role',
      'employeeId', 'subcontractorId', 'clientId',
      'createdAt', 'updatedAt',
    ],
    labelOverrides: {
      employeeId: 'Employee',
      subcontractorId: 'Subcontractor',
      clientId: 'Client',
      emailVerified: 'Email Verified',
    },
    validators: {
      email: value => /\S+@\S+\.\S+/.test(value),
      password: value => typeof value === 'string' && value.length >= 6,
      name: value => typeof value === 'string' && value.length > 0,
    },
    xorGroups: [
      ['employeeId', 'subcontractorId', 'clientId'],
    ],
    middleware: {
      read: ['ensureRole:admin'],
      create: ['ensureRole:admin'],
      update: ['ensureRole:admin'],
      delete: ['ensureRole:admin'],
    },
    beforeCreate: async (data) => {
      // Auto-generate a secure random password when admin creates a user without one
      if (!data.password) {
        data.password = crypto.randomBytes(24).toString('base64url');
      }
    },
    updateView: path.join('tailwindcss', 'user', 'update'),
    updateLocals: async (item, req) => {
      const allRoles = ['none', 'employee', 'subcontractor', 'client', 'accountant', 'hmrc', 'admin'];

      // Build a summary of what each role grants for the permissions preview
      const roleDetails = {};
      for (const r of allRoles) {
        const departments = rbac.getDepartmentsForRole(r);
        const modelAccess = rbac.roleModelAccess[r] || {};
        const models = Object.entries(modelAccess).map(([model, perms]) => {
          const ops = perms.split(',').map(e => e.trim());
          return {
            model: model.charAt(0).toUpperCase() + model.slice(1),
            operations: ops.map(op => {
              const [code, scope] = op.split(':');
              const labels = { c: 'Create', r: 'Read', u: 'Update', d: 'Delete', l: 'List' };
              return { label: labels[code] || code, ownOnly: scope === 'own', sitesOnly: scope === 'project' };
            }),
          };
        });
        const customRoutes = Object.entries(rbac.routeAccess)
          .filter(([, roles]) => roles === '*' || (Array.isArray(roles) && roles.includes(r)))
          .map(([route]) => route);
        roleDetails[r] = { departments, models, customRoutes };
      }

      // Job roles: the checkboxes under the form. Only available roles are
      // offered; one waiting on project scoping is listed but disabled.
      const held = new Set(item?.roles || []);
      const jobRoleOptions = Object.entries(accessGroups.jobRoles).map(([slug, def]) => ({
        slug,
        label: def.label,
        description: def.description,
        available: rbac.JOB_ROLES.has(slug),
        checked: held.has(slug),
        values: def.values,
        groups: def.grants.map((g) => `${accessGroups.groups[g.group]?.label || g.group} (${g.level}${g.scope && g.scope !== 'all' ? `, ${g.scope}` : ''})`),
      }));

      const canSeeValues = item?.canSeeValues === true;
      // Who the flag applies to, for the label: the 'flag' roles by name.
      const valuesFlagRoles = Object.values(accessGroups.jobRoles)
        .filter((d) => d.values === 'flag').map((d) => d.label);

      // Sign-in security card (admins only): which second factors are set up,
      // so they can be cleared (userSignInSecurityController). No secrets.
      const signInSecurity = req?.session?.user?.role === 'admin' ? {
        totpEnabled: !!item?.totpEnabled,
        backupCodesLeft: Array.isArray(item?.totpBackupCodes) ? item.totpBackupCodes.length : 0,
        passkeys: (Array.isArray(item?.passkeys) ? item.passkeys : []).map((p) => ({
          name: p.name || 'Passkey', createdAt: p.createdAt || null, lastUsedAt: p.lastUsedAt || null,
        })),
      } : null;

      return { roleDetails, allRoles, jobRoleOptions, canSeeValues, valuesFlagRoles, signInSecurity };
    },
    // The record page (recordPageService): the sign-in details are a section
    // with its own Edit; role, job roles and linked records are changed on the
    // full edit page (Update), which previews what a role grants.
    sections: [
      { key: 'account', label: 'Sign-in details', icon: 'bi-person-badge', fields: ['username', 'email', 'phoneNumber'] },
    ],
    page: {
      title: 'username',
      status: false,
      badges: (item, locals) => {
        const p = locals.permissions || {};
        return [
          p.role === 'none' || !p.role
            ? { text: 'Pending Role', tone: 'amber' }
            : { text: p.role.charAt(0).toUpperCase() + p.role.slice(1), tone: 'green' },
          ...(p.jobRoles || []).map((label) => ({ text: label, tone: 'blue' })),
          item.totpEnabled ? { text: '2FA', tone: 'green' } : { text: 'No 2FA', tone: 'amber' },
          item.emailVerified ? { text: 'Verified', tone: 'green' } : { text: 'Unverified', tone: 'amber' },
        ];
      },
      subtitle: (item, locals) => [
        item.email && { icon: 'bi-envelope', text: item.email },
        item.createdAt && { icon: 'bi-calendar-plus', text: `Created ${new Date(item.createdAt).toLocaleString('en-GB', { dateStyle: 'short', timeStyle: 'short', timeZone: 'Europe/London' })}` },
        { icon: 'bi-clock-history', text: `Last login ${locals.lastLoginTime ? new Date(locals.lastLoginTime).toLocaleString('en-GB', { dateStyle: 'short', timeStyle: 'short', timeZone: 'Europe/London' }) : 'never'}` },
      ].filter(Boolean),
      cards: [
        'account',
        { key: 'linked', label: 'Linked record', view: path.join('tailwindcss', 'user', '_card-linked') },
        { key: 'permissions', label: 'Permissions', view: path.join('tailwindcss', 'user', '_card-permissions') },
        { key: 'learning', label: 'Learning', view: path.join('tailwindcss', 'user', '_card-learning') },
      ],
      other: false,
    },
    readLocals: async (item, req) => {

      const employee = item.employeeId ? await mdb.INTERNAL.employee.findById(item.employeeId).lean() : null;
      const subcontractor = item.subcontractorId ? await mdb.REST.supplier.findById(item.subcontractorId).lean() : null;
      const client = item.clientId ? await mdb.REST.customer.findById(item.clientId).lean() : null;

      const role = item.role || 'none';
      // Primary role plus job roles: the summary shows the union.
      const heldRoles = rbac.rolesOf(item);
      const departments = rbac.getDepartmentsForRole(heldRoles);
      const modelAccess = rbac.mergedModelAccess(heldRoles);
      const jobRoleLabels = rbac.jobRolesOf(item).map((r) => accessGroups.jobRoles[accessGroups.baseRole(r)]?.label || r);

      const permissions = {
        role,
        jobRoles: jobRoleLabels,
        departments,
        // Access codes ('crudl', 'r:own') as words: one pill per operation.
        models: Object.entries(modelAccess).map(([model, perms]) => ({
          model: permissionWords.modelWords(model),
          operations: permissionWords.operationsOf(perms),
        })),
        customRoutes: onlyPages(Object.entries(rbac.routeAccess)
          .filter(([, roles]) => roles === '*' || (Array.isArray(roles) && heldRoles.some((r) => roles.includes(r))))
          .map(([route]) => route)
          .filter((route) => !route.includes(':')), req?.app),
      };
      // The pages are the ones THIS user can open; link only those the viewer
      // can open too, so an admin isn't sent to an employee-only page (403).
      permissions.linkRoutes = viewerOpens(req?.user, permissions.customRoutes);

      let lastLoginTime = null;
      try {
        const lastSession = await mdb.INTERNAL.session.findOne({ userId: item._id.toString() }).sort({ loginTime: -1 }).lean();
        if (lastSession && lastSession.loginTime) {
          lastLoginTime = lastSession.loginTime;
        } else if (lastSession) {
          let payload = lastSession.session;
          if (typeof payload === 'string') { try { payload = JSON.parse(payload); } catch (_) { payload = {}; } }
          if (payload?.user?.loginTime) lastLoginTime = new Date(payload.user.loginTime);
        }
      } catch (_) { /* ignore */ }

      // Learning mode (learningPreferenceService never throws); only an admin
      // may switch it for someone else (POST /learning/mode/:userUuid).
      const learning = await learningPrefs.get(item._id);
      const canSwitchLearning = req?.user?.role === 'admin';

      return { user: item, employee, subcontractor, client, permissions, lastLoginTime, isAdminView: true, learning, canSwitchLearning };
    },
  },
  employeeHoliday: {
    // Accrued/taken totals are recalculated from attendance and holiday
    // requests (holidayAccrualService); carry-over stamps by holidayCarryOverService
    readOnly: ['uuid', 'createdAt', 'accruedDays', 'accruedHours', 'takenDays', 'takenHours', 'bankHolidaysCounted', 'carryOverAppliedAt'],
    validators: {
      employeeId: v => typeof v === 'string' && v.length > 0,
      periodStart: v => !isNaN(Date.parse(v)),
      periodEnd: v => !isNaN(Date.parse(v)),
      entitlementDays: v => v == null || (typeof v === 'number' && v >= 0),
      entitlementHours: v => v == null || (typeof v === 'number' && v >= 0),
      accrualPercent: v => v == null || (typeof v === 'number' && v >= 0 && v <= 100)
    },
    middleware: {
      read: ['ensureRoles:admin,employee'],
      create: ['ensureRole:admin'],
      update: ['ensureRole:admin'],
      delete: ['ensureRole:admin'],
    },
    ownershipFields: {
      employee: 'employeeId',
    },
    referenceFilters: {
      employeeId: { status: 'active' }
    }
  },
  holidayRequest: {
    readOnly: ['uuid', 'createdAt', 'reviewedBy', 'reviewedAt'],
    useSave: true, // run document middleware (date-order validation)
    validators: {
      employeeId: v => typeof v === 'string' && v.length > 0,
      startDate: v => !isNaN(Date.parse(v)),
      endDate: v => !isNaN(Date.parse(v)),
      daysRequested: v => !isNaN(parseFloat(v)) && parseFloat(v) >= 0.5,
    },
    middleware: {
      read: ['ensureRoles:admin,employee'],
      create: ['ensureRoles:admin,employee'],
      update: ['ensureRole:admin'],
      delete: ['ensureRole:admin'],
    },
    ownershipFields: {
      employee: 'employeeId',
    },
    referenceFilters: {
      employeeId: { status: 'active' }
    },
    // Employees may only submit for themselves, always starting as pending —
    // unless a job role gives them HR edit, which raises requests for anyone
    beforeCreate: async (cleanedData, req) => {
      if (holidaySelfServiceOnly(req)) {
        cleanedData.employeeId = req.user.employeeId;
        cleanedData.status = 'pending';
        // Review notes are the approver's; the request's own words go in Reason
        delete cleanedData.reviewNotes;
      }
    },
    // The same employee doesn't see the fields the server sets or the approver
    // fills in, nor a picker listing every active colleague
    formHideFields: (req) =>
      holidaySelfServiceOnly(req) ? ['employeeId', 'status', 'reviewNotes'] : [],
    afterCreate: (doc) =>
      __holidayRequestService.notifyNewRequest(doc),
    afterUpdate: (updated, req, { previous }) =>
      __holidayRequestService.handleStatusChange(updated, previous, req),
  },
  vehicle: {
    // Stamped when a mileage or fuel log moves currentMileage on
    readOnly: ['uuid', 'createdAt', 'lastMileageUpdate'],
    // The record page's cards, each edited on its own (sectionService).
    sections: [
      { key: 'details', label: 'Vehicle', icon: 'bi-truck',
        fields: ['registrationNumber', 'make', 'model', 'year', 'color', 'fuelType', 'bodyType', 'transmission',
          'engineSize', 'grossWeight', 'payload', 'vehicleUsage', 'availabilityStatus'] },
      { key: 'use', label: 'Who has it', icon: 'bi-person-badge',
        fields: ['employeeId', 'subcontractorId', 'projectId', 'assignedDepartment', 'currentMileage'],
        card: path.join('tailwindcss', 'vehicle', '_section-use') },
      { key: 'compliance', label: 'Compliance', icon: 'bi-shield-check',
        fields: ['motExpiryDate', 'motCertificateNumber', 'insuranceProvider', 'insurancePolicyNumber',
          'insuranceExpiryDate', 'insuranceCost', 'roadTaxExpiryDate', 'roadTaxAmount', 'breakdownProvider', 'breakdownExpiryDate'] },
      { key: 'service', label: 'Servicing', icon: 'bi-wrench-adjustable',
        fields: ['lastServiceDate', 'lastServiceMileage', 'nextServiceDueDate', 'nextServiceDueMileage'] },
      { key: 'ownership', label: 'Ownership and costs', icon: 'bi-wallet2',
        fields: ['ownershipStatus', 'purchaseDate', 'purchasePrice', 'leaseProvider', 'leaseExpiryDate', 'leaseMonthlyCost'] },
      { key: 'identifiers', label: 'Identifiers', icon: 'bi-upc-scan', fields: ['vin', 'engineNumber'] },
      { key: 'notes', label: 'Notes', icon: 'bi-card-text', fields: ['notes'],
        empty: { text: 'No notes.', action: 'Add a note' } },
    ],
    validators: {
      registrationNumber: value => typeof value === 'string' && value.trim().length > 0,
      make: value => typeof value === 'string' && value.trim().length > 0,
      model: value => typeof value === 'string' && value.trim().length > 0,
      year: value => !isNaN(value) && value >= 1900 && value <= new Date().getFullYear() + 1,
      vin: value => !value || (typeof value === 'string' && value.trim().length === 17),
      engineSize: value => value == null || (typeof value === 'number' && value >= 0),
      currentMileage: value => value == null || (typeof value === 'number' && value >= 0),
      grossWeight: value => value == null || (typeof value === 'number' && value >= 0),
      payload: value => value == null || (typeof value === 'number' && value >= 0),
      insuranceExpiryDate: value => !value || !isNaN(Date.parse(value)),
      motExpiryDate: value => !value || !isNaN(Date.parse(value)),
      roadTaxExpiryDate: value => !value || !isNaN(Date.parse(value)),
      purchaseDate: value => !value || !isNaN(Date.parse(value)),
      leaseExpiryDate: value => !value || !isNaN(Date.parse(value)),
      lastServiceDate: value => !value || !isNaN(Date.parse(value)),
      nextServiceDueDate: value => !value || !isNaN(Date.parse(value)),
    },
    xorGroups: [
      ['employeeId', 'subcontractorId']
    ],
    referenceFilters: {
      employeeId: { status: 'active' },
      // Subcontractor pickers list CIS subcontractors only (cisService.cisSupplierQuery)
      subcontractorId: cisSupplierQuery(),
      projectId: { Status: { $nin: ['Archived', 'Completed'] } }
    },
    middleware: {
      read: ['ensureRoles:admin,employee,subcontractor'],
      create: ['ensureRole:admin'],
      update: ['ensureRole:admin'],
      delete: ['ensureRole:admin'],
    },
    ownershipFields: {
      employee: 'employeeId',
      subcontractor: 'subcontractorId',
    },
  },
  OcrDocument: {
    readOnly: ['uuid', 'createdAt', 'paperlessId', 'ocrText', 'fetchedAt', 'error'],
    middleware: {
      read: ['ensureRole:admin'],
    }
  },
  nominal: {
    readOnly: ['uuid', 'createdAt'],
    middleware: {
      read: ['ensureRoles:admin,accountant'],
    }
  },
  // KashFlow reference collections mirrored by hcs-sync. Read-only for the
  // same reason as `nominal` above: KashFlow owns them, the generic write
  // routes are denied in listControllerConfig, and only the read middleware
  // is widened. Without an entry here the list route defaults to
  // `ensureRole:admin` and an accountant gets a 403 on a tile they can see.
  journal: {
    readOnly: ['uuid', 'createdAt'],
    middleware: {
      read: ['ensureRoles:admin,accountant'],
    }
  },
  vatReturn: {
    readOnly: ['uuid', 'createdAt'],
    // The detail page shows the whole return; the list shows eight columns.
    // getMergedConfig spreads CRUDControllerConfig over listControllerConfig,
    // so this fieldOrder overrides the narrow one there rather than merging.
    fieldOrder: ['PeriodId', 'StartDate', 'EndDate', 'DueDate', 'Status', 'PaidStatus',
      'Box1', 'Box2', 'Box3', 'Box4', 'Box5', 'Box6', 'Box7', 'Box8', 'Box9',
      'TransactionsCount', 'FileDate', 'SubmissionErrorMessage',
      'IsSourceMTD', 'IsCashAccounting', 'AreVatNumbersValid'],
    middleware: {
      read: ['ensureRoles:admin,accountant'],
    }
  },
  accountingPeriod: {
    readOnly: ['uuid', 'createdAt'],
    middleware: {
      read: ['ensureRoles:admin,accountant'],
    }
  },
  country: {
    readOnly: ['uuid', 'createdAt'],
    middleware: {
      read: ['ensureRoles:admin,accountant'],
    }
  },
  currency: {
    readOnly: ['uuid', 'createdAt'],
    middleware: {
      read: ['ensureRoles:admin,accountant'],
    }
  },
  paymentMethod: {
    readOnly: ['uuid', 'createdAt'],
    middleware: {
      read: ['ensureRoles:admin,accountant'],
    }
  },
  quoteCategory: {
    readOnly: ['uuid', 'createdAt'],
    middleware: {
      read: ['ensureRoles:admin,accountant'],
    }
  },
  purchaseOrderCategory: {
    readOnly: ['uuid', 'createdAt'],
    middleware: {
      read: ['ensureRoles:admin,accountant'],
    }
  },
  note: { 
    readOnly: ['uuid', 'createdAt'],
    middleware: {
      read: ['ensureRoles:admin,accountant'],
    }
  },
  vehicleFuelLog: {
    readOnly: ['uuid', 'createdAt'],
    validators: {
      date: value => !isNaN(Date.parse(value)),
      litres: value => !isNaN(value) && Number(value) > 0,
      totalCost: value => !isNaN(value) && Number(value) >= 0,
      costPerLitre: value => value == null || (!isNaN(value) && Number(value) >= 0),
      mileageAtFillUp: value => value == null || (!isNaN(value) && Number(value) >= 0),
    },
    xorGroups: [
      ['employeeId', 'subcontractorId']
    ],
    referenceFilters: {
      employeeId: { status: 'active' },
      // Subcontractor pickers list CIS subcontractors only (cisService.cisSupplierQuery)
      subcontractorId: cisSupplierQuery()
    },
    referenceLabelFormat: {
      vehicleId: vehicleLabel,
    },
    middleware: {
      read: ['ensureRoles:admin,employee,subcontractor'],
      create: ['ensureRole:admin'],
      update: ['ensureRole:admin'],
      delete: ['ensureRole:admin'],
    },
    ownershipFields: {
      employee: 'employeeId',
      subcontractor: 'subcontractorId',
    },
  },
  rams: {
    readOnly: ['uuid', 'createdAt'],
    validators: {
      approvedDate: value => !value || !isNaN(Date.parse(value)),
      reviewDate: value => !value || !isNaN(Date.parse(value)),
      version: value => value == null || value === '' || (Number.isInteger(Number(value)) && Number(value) >= 1),
    },
    // No middleware: the RBAC matrix decides. Health & Safety writes and
    // approves; Site Managers and Supervisors read their sites' RAMS.
    // The generic form is for RAMS written by hand; builder parts are made
    // and approved on /rams/build (the model refuses a generic update of a
    // built RAMS).
    hideFields: ['builder', 'tasks', 'hazardRows', 'checklist', 'sequence', 'plant', 'plantOther', 'linkedAssessments', 'rescuePlan', 'selfApprovalReason', 'reviewFlags', 'reviewedAt', 'reviewedBy', 'reviewNote', 'supersedes'],
  },
  ramsTask: {
    title: 'RAMS task',
    // Written only through ramsTaskController (approval, versions, hazard
    // rows); the generic create/update pages are taken over by its routes.
    readOnly: ['uuid', 'createdAt', 'family', 'version', 'status', 'preparedBy', 'approvedBy', 'approvedDate', 'selfApprovalReason', 'reviewedAt', 'reviewedBy'],
    // ramsTaskRoutes handles these: hazard rows need their own editor, and
    // only drafts may be deleted. Read stays generic (the RBAC matrix
    // decides: Health & Safety at view reads the library).
    customRoutes: ['create', 'update', 'delete'],
  },
  holidayCustom: {
    // companyHolidayRoutes handles create: a From–To form that saves one record
    // per day (opened as /holidaycustoms/new), beside the calendar. Read, edit
    // and archive of one day stay generic.
    customRoutes: ['create'],
  },
  ramsBriefing: {
    // The worker's own confirmation (ramsSignService) is theirs to give.
    readOnly: ['uuid', 'createdAt', 'confirmedAt', 'confirmedVia', 'confirmedBy', 'confirmedName'],
    validators: {
      date: value => !isNaN(Date.parse(value)),
    },
    xorGroups: [
      ['employeeId', 'subcontractorId']
    ],
    referenceFilters: {
      employeeId: { status: 'active' },
      subcontractorId: cisSupplierQuery()
    },
    // The generic list route defaults to admin + job-role grants, so a plain
    // employee or subcontractor account needs naming here to list its own
    // (the list and read handlers scope them to their own records).
    middleware: {
      read: ['ensureRoles:admin,employee,subcontractor'],
    },
    ownershipFields: {
      employee: 'employeeId',
      subcontractor: 'subcontractorId',
    },
  },
  induction: {
    readOnly: ['uuid', 'createdAt'],
    validators: {
      date: value => !isNaN(Date.parse(value)),
      expiryDate: value => !value || !isNaN(Date.parse(value)),
    },
    xorGroups: [
      ['employeeId', 'subcontractorId']
    ],
    referenceFilters: {
      employeeId: { status: 'active' },
      subcontractorId: cisSupplierQuery()
    },
    // Create, update and delete: the RBAC matrix decides. Site Managers and
    // Supervisors (project scope) read their sites' inductions here and
    // record them on /inductions/record, which checks the site.
    // The generic list route defaults to admin + job-role grants, so a plain
    // employee or subcontractor account needs naming here to list its own
    // (the list and read handlers scope them to their own records).
    middleware: {
      read: ['ensureRoles:admin,employee,subcontractor'],
    },
    ownershipFields: {
      employee: 'employeeId',
      subcontractor: 'subcontractorId',
    },
  },
  // ── HR records ──────────────────────────────────────────────────────
  // No middleware: the RBAC matrix decides. absenceRecord, familyLeave and
  // hrCase are HR approveModels (approve and up); reviews and checklists are
  // ordinary HR models. Employees read their own absence, leave and reviews.
  absenceRecord: {
    readOnly: ['uuid', 'createdAt', 'selfCertified'], // selfCertified: worked out by the model
    formHideFields: hrStartOnly('absenceRecord'),
    sections: [
      { key: 'absence', label: 'Absence', icon: 'bi-thermometer-half', fields: ['employeeId', 'startDate', 'reason', 'details', 'workRelated'] },
      { key: 'fit-note', label: 'Fit note', icon: 'bi-file-medical', fields: ['fitNote'], empty: { text: 'No fit note recorded.', action: 'Add fit note' } },
      { key: 'back', label: 'Back at work', icon: 'bi-box-arrow-in-right', fields: ['endDate'], empty: { text: 'Still off.', action: 'Mark as back' } },
      { key: 'return-to-work', label: 'Return-to-work conversation', icon: 'bi-chat-dots', fields: ['returnToWork'], empty: { text: 'Not held yet.', action: 'Record it' } },
    ],
    useSave: true, // findOne+save: the model's own checks (dates in order, limits, completion) run on edit too
    // Employees list their own (the list is scoped to them); without this the
    // list route was admin-only and the HR Records card's links answered 403.
    middleware: { read: ['ensureRoles:admin,employee'] },
    validators: {
      'startDate': value => !value || !isNaN(Date.parse(value)),
      'endDate': value => !value || !isNaN(Date.parse(value)),
      'fitNote.receivedDate': value => !value || !isNaN(Date.parse(value)),
      'fitNote.validUntil': value => !value || !isNaN(Date.parse(value)),
      'returnToWork.date': value => !value || !isNaN(Date.parse(value)),
    },
    referenceFilters: { employeeId: { status: 'active' } },
    ownershipFields: { employee: 'employeeId' },
  },
  familyLeave: {
    readOnly: ['uuid', 'createdAt'],
    formHideFields: hrStartOnly('familyLeave'),
    // Only the statutory pay that fits the leave's type.
    choicesFor: { statutoryPay: (item) => (item?.type ? hrStages.payFor(item.type) : null) },
    sections: [
      { key: 'leave', label: 'Leave', icon: 'bi-calendar-heart', fields: ['employeeId', 'type', 'startDate', 'expectedReturnDate', 'dueDate', 'notes'] },
      { key: 'pay', label: 'Statutory pay', icon: 'bi-cash-coin', fields: ['statutoryPay'] },
      { key: 'notice', label: 'Notice', icon: 'bi-envelope-check', fields: ['noticeReceivedDate'], empty: { text: 'No notice recorded.', action: 'Record notice received' } },
      { key: 'keeping-in-touch', label: 'Keeping-in-touch days', icon: 'bi-calendar-plus', fields: ['kitDaysUsed'] },
      { key: 'back', label: 'Back at work', icon: 'bi-box-arrow-in-right', fields: ['endDate'], empty: { text: 'Still on leave.', action: 'Mark as back' } },
    ],
    useSave: true, // findOne+save: the model's own checks (dates in order, limits, completion) run on edit too
    // Employees list their own (the list is scoped to them); without this the
    // list route was admin-only and the HR Records card's links answered 403.
    middleware: { read: ['ensureRoles:admin,employee'] },
    validators: {
      'dueDate': value => !value || !isNaN(Date.parse(value)),
      'noticeReceivedDate': value => !value || !isNaN(Date.parse(value)),
      'startDate': value => !value || !isNaN(Date.parse(value)),
      'endDate': value => !value || !isNaN(Date.parse(value)),
      'expectedReturnDate': value => !value || !isNaN(Date.parse(value)),
    },
    referenceFilters: { employeeId: { status: 'active' } },
    ownershipFields: { employee: 'employeeId' },
  },
  hrCase: {
    readOnly: ['uuid', 'createdAt', 'status'], // status: worked out by the model from the stages recorded
    formHideFields: hrStartOnly('hrCase'),
    // A disciplinary offers warnings and dismissal; a grievance upheld / not upheld.
    choicesFor: { outcome: (item) => (item?.type ? hrStages.outcomesFor(item.type) : null) },
    sections: [
      { key: 'case', label: 'Case', icon: 'bi-shield-exclamation', fields: ['employeeId', 'type', 'raisedDate', 'summary'] },
      { key: 'investigation', label: 'Investigation', icon: 'bi-search', fields: ['investigator', 'investigationFindings'], empty: { text: 'No investigation recorded.', action: 'Record investigation' } },
      { key: 'hearing', label: 'Hearing', icon: 'bi-calendar-event', fields: ['hearingDate', 'hearingChair', 'companion'], empty: { text: 'No hearing arranged.', action: 'Arrange hearing' } },
      { key: 'outcome', label: 'Outcome', icon: 'bi-clipboard-check', fields: ['outcome', 'outcomeDate', 'outcomeReasons', 'warningExpiryDate'], empty: { text: 'No outcome yet.', action: 'Record outcome' } },
      { key: 'appeal', label: 'Appeal', icon: 'bi-arrow-repeat', fields: ['appealDate', 'appealOutcome'], empty: { text: 'No appeal.', action: 'Record appeal' } },
      { key: 'close', label: 'Closed', icon: 'bi-check2-circle', fields: ['closedDate'], empty: { text: 'Still open.', action: 'Close' } },
    ],
    useSave: true, // findOne+save: the model's own checks (dates in order, limits, completion) run on edit too
    validators: {
      'raisedDate': value => !value || !isNaN(Date.parse(value)),
      'hearingDate': value => !value || !isNaN(Date.parse(value)),
      'outcomeDate': value => !value || !isNaN(Date.parse(value)),
      'warningExpiryDate': value => !value || !isNaN(Date.parse(value)),
      'appealDate': value => !value || !isNaN(Date.parse(value)),
    },
    referenceFilters: { employeeId: { status: 'active' } },
  },
  employeeReview: {
    readOnly: ['uuid', 'createdAt'],
    formHideFields: hrStartOnly('employeeReview'),
    // Passed, extended and failed are for a probation review only.
    choicesFor: { outcome: (item) => hrStages.reviewOutcomesFor(item?.type) },
    sections: [
      { key: 'review', label: 'Review', icon: 'bi-clipboard-check', fields: ['employeeId', 'type', 'reviewDate', 'reviewer', 'outcome', 'objectives', 'notes'] },
      { key: 'next', label: 'Next review', icon: 'bi-calendar-plus', fields: ['nextReviewDate'], empty: { text: 'No next review set.', action: 'Set next review' } },
    ],
    useSave: true, // findOne+save: the model's own checks (dates in order, limits, completion) run on edit too
    // Employees list their own (the list is scoped to them); without this the
    // list route was admin-only and the HR Records card's links answered 403.
    middleware: { read: ['ensureRoles:admin,employee'] },
    validators: {
      'reviewDate': value => !value || !isNaN(Date.parse(value)),
      'nextReviewDate': value => !value || !isNaN(Date.parse(value)),
    },
    referenceFilters: { employeeId: { status: 'active' } },
    ownershipFields: { employee: 'employeeId' },
    // A probation review's outcome goes onto the employee record, and an
    // extension moves the probation end date to the next review.
    afterCreate: async (doc) => syncProbationFromReview(doc),
    afterUpdate: async (doc) => syncProbationFromReview(doc),
  },
  employeeChecklist: {
    readOnly: ['uuid', 'createdAt', 'completedDate'],
    sections: [{ key: 'details', label: 'Details', icon: 'bi-list-check', fields: ['employeeId', 'type', 'dueDate', 'completedDate', 'notes'] }],
    useSave: true,
    validators: {
      dueDate: value => !value || !isNaN(Date.parse(value)),
    },
    referenceFilters: { employeeId: {} },
  },
  healthSurveillance: {
    readOnly: ['uuid', 'createdAt'],
    formHideFields: hrStartOnly('healthSurveillance'),
    sections: [
      { key: 'check', label: 'Check', icon: 'bi-heart-pulse', fields: ['employeeId', 'type', 'checkDate', 'provider', 'outcome', 'restrictions', 'notes'] },
      { key: 'next', label: 'Next check', icon: 'bi-calendar-plus', fields: ['nextDueDate'], empty: { text: 'No next check set.', action: 'Set next due date' } },
    ],
    useSave: true, // findOne+save: the model's own checks (dates in order, limits, completion) run on edit too
    // Employees list their own (the list is scoped to them); without this the
    // list route was admin-only and the HR Records card's links answered 403.
    middleware: { read: ['ensureRoles:admin,employee'] },
    validators: {
      'checkDate': value => !value || !isNaN(Date.parse(value)),
      'nextDueDate': value => !value || !isNaN(Date.parse(value)),
    },
    referenceFilters: { employeeId: { status: 'active' } },
    ownershipFields: { employee: 'employeeId' },
  },
  // The scene photo and quick-report fields are shown on /accidents/:uuid only.
  accidentReport: {
    hideFields: ['photo', 'hasPhoto', 'source', 'riddorPrompts'],
  },
  trainingRecord: {
    readOnly: ['uuid', 'createdAt'],
    // An uploaded card's photo and link are shown and checked on /cards/check.
    hideFields: ['photo', 'hasPhoto', 'uploadLinkId', 'checkedBy'],
    validators: {
      issuedDate: value => !value || !isNaN(Date.parse(value)),
      expiryDate: value => !value || !isNaN(Date.parse(value)),
      checkedDate: value => !value || !isNaN(Date.parse(value)),
    },
    xorGroups: [
      ['employeeId', 'subcontractorId']
    ],
    referenceFilters: {
      employeeId: { status: 'active' },
      subcontractorId: cisSupplierQuery()
    },
    // Create, update and delete: the RBAC matrix decides (Health & Safety at
    // edit writes).
    // The generic list route defaults to admin + job-role grants, so a plain
    // employee or subcontractor account needs naming here to list its own
    // (the list and read handlers scope them to their own records).
    middleware: {
      read: ['ensureRoles:admin,employee,subcontractor'],
    },
    ownershipFields: {
      employee: 'employeeId',
      subcontractor: 'subcontractorId',
    },
  },
  vehicleMileageLog: {
    readOnly: ['uuid', 'createdAt', 'distance', 'claimAmount'],
    validators: {
      date: value => !isNaN(Date.parse(value)),
      startMileage: value => !isNaN(value) && Number(value) >= 0,
      endMileage: value => !isNaN(value) && Number(value) >= 0,
      hmrcRate: value => value == null || (!isNaN(value) && Number(value) >= 0),
    },
    xorGroups: [
      ['employeeId', 'subcontractorId']
    ],
    referenceFilters: {
      employeeId: { status: 'active' },
      // Subcontractor pickers list CIS subcontractors only (cisService.cisSupplierQuery)
      subcontractorId: cisSupplierQuery(),
      projectId: { Status: { $nin: ['Archived', 'Completed'] } }
    },
    referenceLabelFormat: {
      vehicleId: vehicleLabel,
    },
    middleware: {
      read: ['ensureRoles:admin,employee,subcontractor'],
      create: ['ensureRole:admin'],
      update: ['ensureRole:admin'],
      delete: ['ensureRole:admin'],
    },
    ownershipFields: {
      employee: 'employeeId',
      subcontractor: 'subcontractorId',
    },
  },
  vehicleDeployment: {
    referenceLabelFormat: {
      vehicleId: vehicleLabel,
    },
  },
  vehicleService: {
    readOnly: ['uuid', 'createdAt'],
    referenceLabelFormat: {
      vehicleId: vehicleLabel,
    },
    validators: {
      date: value => !isNaN(Date.parse(value)),
      totalCost: value => value == null || (!isNaN(value) && Number(value) >= 0),
      labourCost: value => value == null || (!isNaN(value) && Number(value) >= 0),
      partsCost: value => value == null || (!isNaN(value) && Number(value) >= 0),
      vatAmount: value => value == null || (!isNaN(value) && Number(value) >= 0),
      mileageAtService: value => value == null || (!isNaN(value) && Number(value) >= 0),
      nextServiceDueDate: value => !value || !isNaN(Date.parse(value)),
      nextServiceDueMileage: value => value == null || (!isNaN(value) && Number(value) >= 0),
    },
    middleware: {
      read: ['ensureRole:admin'],
      create: ['ensureRole:admin'],
      update: ['ensureRole:admin'],
      delete: ['ensureRole:admin'],
    }
  },
  // Format hints shown under fields whose schema checks a pattern; without
  // them a wrong value only got "<Field> is invalid".
  weeklySheetPeople: {
    formatHints: { monday: 'The Monday of the week as YYYY-MM-DD, e.g. 2026-12-07.' },
  },
}

import express from 'express';
const router = express.Router();
import authService from '../../services/authService.js';
import ctrl from '../controllers/attendanceController.js';
import flow from '../controllers/weeklyFlowController.js';
import sheet from '../controllers/weeklySheetController.js';
import importCtrl from '../controllers/workbookImportController.js';
import person from '../controllers/personAttendanceController.js';
import signIn from '../controllers/siteSignInController.js';
import rateLimit from 'express-rate-limit';
import { getClientIp } from '../../services/ipService.js';

// Each pull is a whole Staffology sync, run by hcs-sync.
const staffologyPullLimiter = rateLimit({
  windowMs: 5 * 60 * 1000,
  max: 5,
  message: 'Too many pulls from Staffology — please wait a few minutes before pulling again.',
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: (req) => getClientIp(req),
});

// Permission groups (accessGroupsConfig): Site Ops view reads the daily and
// weekly views, edit records attendance and assignments, approve signs them
// off. Each guard also names the legacy roles that had the route before.

// Daily / weekly views — admin and accountant see all; employee/subcontractor
// see their own (scoped in controller). The accountant is here because payroll
// is a periodic run over the period's attendance, and Payroll is an
// admin+accountant department that previously linked to a page its own users
// could not open.
const SITE_VIEW_ROLES = ["admin", "accountant", "employee", "subcontractor"];
// /daily filters each record by the viewer's scope, so a project-scoped
// Site Ops grant (Site Manager, Supervisor) reaches it and sees its sites.
router.get(
  "/daily/:date?",
  authService.ensureGroup([{ group: "siteOps", level: "view", project: true }], null, ...SITE_VIEW_ROLES),
  ctrl.getDailyAttendance,
);
// Record a day from /daily. A Supervisor or Site Manager may pick only
// sites that name them (checked in ctrl.recordDay).
const SITE_EDIT = [{ group: "siteOps", level: "edit", project: true }];
router.post(
  "/daily/:date/record",
  authService.ensureGroup(SITE_EDIT, null, "admin", "accountant"),
  ctrl.recordDay,
);
// Attendance by person: one employee's or subcontractor's days across weeks.
// Same guard as /daily; the service scopes each query per record, so a
// Site Manager sees days on their sites and a person sees their own.
router.get(
  "/attendance/person",
  authService.ensureGroup([{ group: "siteOps", level: "view", project: true }], null, ...SITE_VIEW_ROLES),
  person.getPeople,
);
router.get(
  "/attendance/person/:kind(employee|subcontractor)/:uuid",
  authService.ensureGroup([{ group: "siteOps", level: "view", project: true }], null, ...SITE_VIEW_ROLES),
  person.getPerson,
);
router.get(
  "/weekly/:year?/:week?",
  authService.ensureGroup("siteOps", "view", ...SITE_VIEW_ROLES),
  ctrl.getWeeklyAttendance,
);
// The old management view (the same grid with pay hidden) was removed in
// 6.179.1; old links land on /weekly for the same week, behind /weekly's guard.
router.get(
  "/weekly-management/:year?/:week?",
  authService.ensureGroup("siteOps", "view", ...SITE_VIEW_ROLES),
  (req, res) => {
    const { year, week } = req.params;
    const same = /^\d{4}$/.test(year || "") && /^\d{1,2}$/.test(week || "");
    res.redirect(301, same ? `/weekly/${year}/${week}` : "/weekly");
  },
);

// Weekly attendance flow: sites → assignments → attendance → approve.
// Payroll view reads it (it feeds the pay run); Site Ops edit works it. The
// approve step on the page needs Site Ops approve (weeklyFlowController).
router.get(
  "/weekly-flow/:year?/:week?",
  authService.ensureGroup(
    [{ group: "siteOps", level: "edit" }, { group: "payroll", level: "view" }],
    null, "admin", "accountant",
  ),
  flow.getWeekFlow,
);
router.post(
  "/weekly-flow/:year/:week/assignments",
  authService.ensureGroup("siteOps", "edit", "admin", "accountant"),
  flow.postAssignment,
);
router.post(
  "/weekly-flow/:year/:week/copy-previous",
  authService.ensureGroup("siteOps", "edit", "admin", "accountant"),
  flow.postCopyPrevious,
);
router.post(
  "/weekly-flow/:year/:week/record",
  authService.ensureGroup("siteOps", "edit", "admin", "accountant"),
  flow.postRecord,
);
// "Pull from Staffology" on step 5: hcs-sync runs its Staffology sync now.
// Payroll edit, since it is the payroll run being checked.
router.post(
  "/weekly-flow/:year/:week/staffology-pull",
  authService.ensureGroup("payroll", "edit", "admin", "accountant"),
  staffologyPullLimiter,
  flow.postStaffologyPull,
);

// Weekly sheet: the WEEKLY ATTENDANCE spreadsheet as one page (people by
// days, a site in each cell). Same access as the weekly flow it feeds.
// Import the WEEKLY ATTENDANCE workbook: upload, match names and sites,
// import. Admin only (a bulk write). Before /weekly-sheet/:monday?, which
// would otherwise take "import" as a week.
router.get("/weekly-sheet/import", authService.ensureRole("admin"), importCtrl.getWeeklySheetUpload);
router.post("/weekly-sheet/import", authService.ensureRole("admin"), importCtrl.postWeeklySheetUpload);
router.get("/weekly-sheet/import/:uuid", authService.ensureRole("admin"), importCtrl.getWeeklySheetMapping);
router.post("/weekly-sheet/import/:uuid", authService.ensureRole("admin"), importCtrl.postWeeklySheetImport);
router.post("/weekly-sheet/import/:uuid/save", authService.ensureRole("admin"), importCtrl.postWeeklySheetSave);
router.post("/weekly-sheet/import/:uuid/delete", authService.ensureRole("admin"), importCtrl.postWeeklySheetDelete);
router.get(
  "/weekly-sheet/:monday?",
  authService.ensureGroup(
    [{ group: "siteOps", level: "edit" }, { group: "payroll", level: "view" }],
    null, "admin", "accountant",
  ),
  sheet.getSheet,
);
router.post(
  "/weekly-sheet/:monday",
  authService.ensureGroup("siteOps", "edit", "admin", "accountant"),
  sheet.postSheet,
);
// "Copy from yesterday" on one person's day: fills the form, saves nothing
router.post(
  "/weekly-sheet/:monday/copy-day",
  authService.ensureGroup("siteOps", "edit", "admin", "accountant"),
  sheet.postCopyDay,
);
// Who's on the sheet: add someone, or remove them, from this week onwards
router.post(
  "/weekly-sheet/:monday/people/add",
  authService.ensureGroup("siteOps", "edit", "admin", "accountant"),
  sheet.postAddPerson,
);
router.post(
  "/weekly-sheet/:monday/people/remove",
  authService.ensureGroup("siteOps", "edit", "admin", "accountant"),
  sheet.postRemovePerson,
);

// Self-service attendance submission (employee / subcontractor)
router.get(
  "/attendance/submit",
  authService.ensureRoles("employee", "subcontractor"),
  ctrl.renderSubmitAttendance,
);
router.post(
  "/attendance/submit",
  authService.ensureRoles("employee", "subcontractor"),
  ctrl.submitAttendance,
);

// Inline editing API — admin/accountant + Site Ops edit (must come before
// /:uuid wildcard routes). Project scope counts: the controller holds a
// Supervisor or Site Manager to their sites' records.
router.post(
  "/attendance/inline",
  authService.ensureGroup(SITE_EDIT, null, "admin", "accountant"),
  ctrl.inlineCreateAttendance,
);
router.patch(
  "/attendance/:uuid",
  authService.ensureGroup(SITE_EDIT, null, "admin", "accountant"),
  ctrl.updateAttendance,
);

// Two-stage week approval (attendanceApprovalService): Site Manager approves
// for their sites, then a Contracts Manager gives the final approval; admin
// in one step. Project scope counts: the service checks every record.
const SITE_APPROVE = [{ group: "siteOps", level: "approve", project: true }];
router.post(
  "/attendance/bulk-approve",
  authService.ensureGroup(SITE_APPROVE),
  ctrl.bulkApproveAttendance,
);
// "Approve selected" on the /attendances list (the service checks each record).
router.post(
  "/attendance/approve-selected",
  authService.ensureGroup(SITE_APPROVE),
  ctrl.approveSelectedAttendance,
);
// "Approve all" on the /attendances list: every record waiting, any date.
router.post(
  "/attendance/approve-all",
  authService.ensureGroup(SITE_APPROVE),
  ctrl.approveAllAttendance,
);
router.post(
  "/attendance/:uuid/approve",
  authService.ensureGroup(SITE_APPROVE),
  ctrl.approveAttendance,
);
router.post(
  "/attendance/:uuid/reject",
  authService.ensureGroup(SITE_APPROVE),
  ctrl.rejectAttendance,
);
// A planned or pending work day that didn't happen becomes Off, pending
// (same approvers as the site step; the service checks the site).
router.post(
  "/attendance/:uuid/not-attended",
  authService.ensureGroup(SITE_APPROVE),
  ctrl.notAttendedAttendance,
);
// The person confirms their own planned day once it has come (the service
// checks it's theirs: linked employee or subcontractor).
router.post(
  "/attendance/:uuid/confirm",
  authService.ensureAuthenticated,
  ctrl.confirmAttendance,
);
// Sign-in on confirm: what the person hasn't signed for the day's site
// (inductions, RAMS), signed in the same step as confirming the day. The
// controller checks the day is theirs.
router.get(
  "/attendance/:uuid/sign-in",
  authService.ensureAuthenticated,
  signIn.getSignIn,
);
router.post(
  "/attendance/:uuid/sign-in",
  authService.ensureAuthenticated,
  signIn.postSignIn,
);

// Statement purchase management — admin only
router.post(
  "/statement/:paperlessId/add-purchase",
  authService.ensureRole("admin"),
  ctrl.addStatementPurchase,
);
router.post(
  "/statement/:paperlessId/remove-purchase",
  authService.ensureRole("admin"),
  ctrl.removeStatementPurchase,
);

// Inline assignment editing — admin/accountant + Site Ops edit
router.post(
  "/assignment/inline",
  authService.ensureGroup("siteOps", "edit", "admin", "accountant"),
  ctrl.inlineCreateAssignment,
);
router.patch(
  "/assignment/:uuid",
  authService.ensureGroup("siteOps", "edit", "admin", "accountant"),
  ctrl.updateAssignment,
);

// Inline vehicle deployment editing — admin/accountant + Site Ops edit
router.post(
  "/vehicle-deployment/inline",
  authService.ensureGroup("siteOps", "edit", "admin", "accountant"),
  ctrl.inlineCreateVehicleDeployment,
);
router.patch(
  "/vehicle-deployment/:uuid",
  authService.ensureGroup("siteOps", "edit", "admin", "accountant"),
  ctrl.updateVehicleDeployment,
);

export default router;

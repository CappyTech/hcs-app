import path from 'path';
import mdb from '../services/mongooseDatabaseService.js';
import ropa from '../config/ropaConfig.js';
import jobScheduler from '../services/jobSchedulerService.js';
import jobsPage from '../services/jobsPageService.js';
import systemTaskPreview from '../services/systemTaskPreviewService.js';
import configService from '../../services/configService.js';
import configStore from '../../services/configStoreService.js';
import maintenanceService from '../../services/maintenanceService.js';

const MODEL_LABEL = {
  purchase: (doc) =>
    `Purchase #${doc.Number}${doc.SupplierName ? " — " + doc.SupplierName : ""}`,
  invoice: (doc) =>
    `Invoice #${doc.Number}${doc.CustomerName ? " — " + doc.CustomerName : ""}`,
  customer: (doc) => doc.Name || doc.Code || String(doc.Id || ""),
  supplier: (doc) => doc.Name || doc.Code || String(doc.Id || ""),
  project: (doc) =>
    doc.Name ||
    doc.Reference ||
    (doc.Number ? `#${doc.Number}` : String(doc._id)),
  quote: (doc) =>
    `Quote #${doc.Number}${doc.CustomerName ? " — " + doc.CustomerName : ""}`,
  nominal: (doc) => `${doc.Code || ""} ${doc.Name || ""}`.trim(),
  note: (doc) =>
    `${doc.ObjectType || ""} #${doc.ObjectNumber || ""}: ${(doc.Text || "").slice(0, 60)}`,
};

const PAGE_SIZE = 50;

// Matches both lowercase `deletedAt` and PascalCase `DeletedAt` stored as BSON Date
const DELETED_FILTER = {
  $or: [
    { deletedAt: { $type: "date" } },
    { DeletedAt: { $type: "date" } },
  ],
};

export const getDeletedItems = async (req, res, next) => {
  try {
    const filterModel = req.query.model || null;
    const page = Math.max(1, parseInt(req.query.page) || 1);
    const skip = (page - 1) * PAGE_SIZE;

    // --- Per-model summary (counts + date range) via aggregation, no full doc loads ---
    const modelNames = Object.keys(MODEL_LABEL);
    const summaryPromises = modelNames.map(async (modelName) => {
      const model = mdb.REST[modelName];
      if (!model) return null;
      const [lc, pc] = await Promise.all([
        model.aggregate([
          { $match: { deletedAt: { $type: "date" } } },
          { $group: { _id: null, count: { $sum: 1 }, minDate: { $min: "$deletedAt" }, maxDate: { $max: "$deletedAt" } } },
        ]),
        model.aggregate([
          { $match: { DeletedAt: { $type: "date" } } },
          { $group: { _id: null, count: { $sum: 1 }, minDate: { $min: "$DeletedAt" }, maxDate: { $max: "$DeletedAt" } } },
        ]),
      ]);
      const lcCount = lc[0]?.count || 0;
      const pcCount = pc[0]?.count || 0;
      const total = lcCount + pcCount;
      if (total === 0) return null;
      const minDate = [lc[0]?.minDate, pc[0]?.minDate].filter(Boolean).sort()[0] || null;
      const maxDate = [lc[0]?.maxDate, pc[0]?.maxDate].filter(Boolean).sort().reverse()[0] || null;
      return { modelName, total, lcCount, pcCount, minDate, maxDate };
    });
    const summaryRaw = await Promise.all(summaryPromises);
    const summary = summaryRaw.filter(Boolean);
    const grandTotal = summary.reduce((s, r) => s + r.total, 0);

    // --- Monthly distribution across all models (for chart) ---
    const distPromises = modelNames.map(async (modelName) => {
      const model = mdb.REST[modelName];
      if (!model) return [];
      const [lc, pc] = await Promise.all([
        model.aggregate([
          { $match: { deletedAt: { $type: "date" } } },
          { $group: { _id: { y: { $year: "$deletedAt" }, m: { $month: "$deletedAt" } }, count: { $sum: 1 } } },
        ]),
        model.aggregate([
          { $match: { DeletedAt: { $type: "date" } } },
          { $group: { _id: { y: { $year: "$DeletedAt" }, m: { $month: "$DeletedAt" } }, count: { $sum: 1 } } },
        ]),
      ]);
      return [...lc, ...pc];
    });
    const distRaw = (await Promise.all(distPromises)).flat();
    // Merge counts by year-month key
    const distMap = new Map();
    for (const entry of distRaw) {
      const key = `${entry._id.y}-${String(entry._id.m).padStart(2, "0")}`;
      distMap.set(key, (distMap.get(key) || 0) + entry.count);
    }
    const distribution = [...distMap.entries()]
      .sort(([a], [b]) => (a < b ? -1 : 1))
      .map(([month, count]) => ({ month, count }));

    // --- Paginated rows for selected (or all) model ---
    const matchModel = filterModel || null;
    const modelsToPage = matchModel ? [matchModel] : modelNames;

    // Count total for pagination
    let totalRows = 0;
    if (matchModel) {
      const s = summary.find((r) => r.modelName === matchModel);
      totalRows = s ? s.total : 0;
    } else {
      totalRows = grandTotal;
    }
    const totalPages = Math.max(1, Math.ceil(totalRows / PAGE_SIZE));
    const safePage = Math.min(page, totalPages);
    const safeSkip = (safePage - 1) * PAGE_SIZE;

    // Fetch only the page's worth of records, spread across models
    const rows = [];
    let remaining = PAGE_SIZE;
    let toSkip = safeSkip;
    for (const modelName of modelsToPage) {
      if (remaining <= 0) break;
      const model = mdb.REST[modelName];
      if (!model) continue;
      const labelFn = MODEL_LABEL[modelName];

      // Count in this model
      const modelCount = (summary.find((r) => r.modelName === modelName) || {}).total || 0;
      if (modelCount === 0) continue;

      if (toSkip >= modelCount) {
        toSkip -= modelCount;
        continue;
      }

      const docs = await model
        .find(DELETED_FILTER)
        .sort({ deletedAt: -1, DeletedAt: -1 })
        .skip(toSkip)
        .limit(remaining)
        .lean();

      toSkip = 0;
      for (const doc of docs) {
        rows.push({
          model: modelName,
          label: labelFn(doc),
          deletedAt: doc.deletedAt || doc.DeletedAt,
          casing: doc.deletedAt ? "deletedAt" : "DeletedAt",
          uuid: doc.uuid || null,
        });
      }
      remaining -= docs.length;
    }

    res.render(path.join("tailwindcss", "admin", "deletedItems"), {
      title: "Deleted Items",
      summary,
      grandTotal,
      distribution,
      rows,
      page: safePage,
      totalPages,
      totalRows,
      filterModel,
      modelNames,
      pageSize: PAGE_SIZE,
    });
  } catch (err) {
    next(err);
  }
};

/** GET /admin/ui-guidelines — living component board */
export const getUiGuidelines = (req, res) => {
  res.render(path.join('tailwindcss', 'admin', 'uiGuidelines'), {
    title: 'UI Component Board',
  });
};

export const getGdprOverview = (_req, res) => {
  res.render(path.join("tailwindcss", "admin", "gdpr"), {
    title: "GDPR Compliance",
    ropaVersion: ropa.version,
    ropaLastUpdated: ropa.lastUpdated,
    activityCount: ropa.activities.length,
    processorCount: ropa.processors.length,
  });
};

export const downloadRopa = (_req, res) => {
  res.render(path.join('tailwindcss', 'admin', 'gdprRopa'), {
    title: 'Records of Processing Activities',
    ropa,
  });
};

export const viewIncidentResponse = (_req, res) => {
  res.render(path.join("tailwindcss", "admin", "gdprIncidentResponse"), {
    title: "Incident Response Playbook",
  });
};

export const viewDpiaTemplate = (_req, res) => {
  res.render(path.join("tailwindcss", "admin", "gdprDpiaTemplate"), {
    title: "DPIA Template",
  });
};

/** GET /admin/jobs — background job status dashboard */
export const getJobs = async (req, res, next) => {
  try {
    // Recent notification outbox summary alongside the jobs that feed it
    const Notification = mdb.INTERNAL.notification;
    const outbox = {
      pending: await Notification.countDocuments({ status: "pending" }),
      sent24h: await Notification.countDocuments({ status: "sent", sentAt: { $gte: new Date(Date.now() - 24 * 60 * 60 * 1000) } }),
      failed: await Notification.countDocuments({ status: "failed" }),
    };
    res.render(path.join("tailwindcss", "admin", "jobs"), {
      title: "Background Jobs",
      ...jobsPage.buildJobsPage(jobScheduler.getStatus(), new Date()),
      outbox,
    });
  } catch (err) {
    next(err);
  }
};

/** Look-ahead choices on the upcoming tasks page, in days. */
const UPCOMING_CHOICES = [0, 7, 30, 90];

/**
 * GET /tasks/upcoming — what the compliance jobs would create, reword or close,
 * as of today or a date ahead. Read-only: runs each job's collect step only.
 */
export const getUpcomingSystemTasks = async (req, res, next) => {
  try {
    const days = UPCOMING_CHOICES.includes(Number(req.query.days)) ? Number(req.query.days) : 30;
    const now = new Date();
    const result = await systemTaskPreview.preview({ asOf: systemTaskPreview.asOfDate(days, now), now });
    res.render(path.join("tailwindcss", "tasks", "upcoming"), {
      title: "Upcoming system tasks",
      days,
      choices: UPCOMING_CHOICES,
      ...result,
    });
  } catch (err) {
    next(err);
  }
};

/** GET /admin/security-events — paginated security audit trail */
export const getSecurityEvents = async (req, res, next) => {
  try {
    const SecurityEvent = mdb.INTERNAL.securityEvent;
    const page = Math.max(1, parseInt(req.query.page) || 1);
    const type = req.query.type || null;
    const pageSize = 50;

    const query = type ? { type } : {};
    const [events, total, types] = await Promise.all([
      SecurityEvent.find(query)
        .sort({ createdAt: -1 })
        .skip((page - 1) * pageSize)
        .limit(pageSize)
        .lean(),
      SecurityEvent.countDocuments(query),
      SecurityEvent.distinct("type"),
    ]);

    res.render(path.join("tailwindcss", "admin", "securityEvents"), {
      title: "Security Events",
      events,
      total,
      types: types.sort(),
      filterType: type,
      page,
      totalPages: Math.max(1, Math.ceil(total / pageSize)),
    });
  } catch (err) {
    next(err);
  }
};

/** GET /admin/maintenance — runtime maintenance mode controls */
export const getMaintenance = (req, res) => {
  res.render(path.join("tailwindcss", "admin", "maintenance"), {
    title: "Maintenance Mode",
    active: maintenanceService.isMaintenanceOn(),
    notice: configService.get("MAINTENANCE_NOTICE", ""),
    // The managed store wins over compose.env, so nothing locks this any more.
    envLocked: false,
  });
};

/** POST /admin/maintenance — toggle maintenance mode / set the notice banner */
export const postMaintenance = async (req, res) => {
  let active;
  if (req.body.action === "enable") active = true;
  else if (req.body.action === "disable") active = false;
  else active = maintenanceService.isMaintenanceOn(); // 'save' keeps current state
  const notice = String(req.body.notice || "").trim().slice(0, 300);
  // Persisted in the managed store (Mongo), which survives a redeploy and is
  // applied to process.env on save — never to a file inside the image.
  try {
    await configStore.set("MAINTENANCE", active ? "true" : "false", req.user?.username || null);
    await configStore.set("MAINTENANCE_NOTICE", notice, req.user?.username || null);
  } catch (err) {
    req.flash("error", "Could not save maintenance settings: " + err.message);
    return res.redirect("/admin/maintenance");
  }
  req.flash(
    "success",
    active
      ? "Maintenance mode is ON — non-admin users now see the maintenance page."
      : notice
        ? "Maintenance mode is off. The notice banner is shown to all users."
        : "Maintenance mode is off and no banner is shown.",
  );
  res.redirect("/admin/maintenance");
};

/** POST /admin/jobs/:name/run — manually trigger a job */
export const runJob = async (req, res) => {
  const name = req.params.name;
  try {
    const outcome = await jobScheduler.runNow(name);
    if (outcome.skipped && outcome.reason === "module-off") {
      req.flash("error", `Job "${name}" did not run: its module is switched off in Configuration → Modules.`);
    } else if (outcome.skipped) {
      req.flash("error", `Job "${name}" is already running — manual run skipped.`);
    } else if (outcome.ok) {
      req.flash("success", `Job "${name}" completed.`);
    } else {
      req.flash("error", `Job "${name}" failed: ${outcome.error}`);
    }
  } catch (err) {
    req.flash("error", err.message);
  }
  res.redirect("/admin/jobs");
};

export default { getDeletedItems, getUiGuidelines, getGdprOverview, downloadRopa, viewIncidentResponse, viewDpiaTemplate, getJobs, getUpcomingSystemTasks, getSecurityEvents, getMaintenance, postMaintenance, runJob };

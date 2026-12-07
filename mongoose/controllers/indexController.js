import path from 'path';
import listConfig from '../config/listControllerConfig.js';
import customTiles from '../config/dashboardTilesConfig.js';
import taskService from '../services/taskService.js';
import homeLayoutService from '../services/homeLayoutService.js';
import publicFeaturesService from '../../services/publicFeaturesService.js';
import turnstile from '../../services/turnstileService.js';
import microsoftSsoService from '../../services/microsoftSsoService.js';
import holidayService from '../services/holidayService.js';
import { getFrequentPages } from '../services/sessionActivityService.js';
import rbac from '../config/rolePermissionsConfig.js';
import departments from '../config/departmentsConfig.js';
import staffologyMode from '../../services/staffologyModeService.js';
import overviews from '../config/overviews/index.js';
import { canUserOpenPath } from '../services/overviewAccess.js';
import modules from '../../services/moduleService.js';
import tileMeta from '../config/dashboardTileMetaConfig.js';
import dashboardCountService from '../services/dashboardCountService.js';
import personAttendance from '../services/personAttendanceService.js';
import { scopeQuery } from '../../services/dataScopingService.js';
import { canUseAction } from '../routes/CRUDRoutes.js';
import { endOfToday, endOfWeek, endOfMonth } from 'date-fns';
import { returnTo } from '../../services/returnToService.js';
import { linkTo } from '../../services/linkService.js';
import whatNeedsMe from '../services/whatNeedsMeService.js';

const denyGuard = (config, op) =>
  Array.isArray(config.deny) && config.deny.includes(op);

/**
 * May this role actually use the page a custom tile points at?
 *
 * Model tiles have always been role-filtered; custom tiles were filtered by
 * department alone, so any department wider than the routes inside it
 * advertised links that answer 403. That was live in two places: a
 * subcontractor saw the CIS Dashboard and Assign Subcontractors tiles (both
 * narrower than the CIS department), and an admin saw Submit Attendance, which
 * only employees and subcontractors may open.
 *
 * The answer is derived from routeAccess rather than declared per tile, so it
 * cannot drift out of step with the guard it describes. Two deliberate
 * fallbacks to department membership, both meaning "routeAccess has no opinion":
 * external links (nothing to match), and internal paths with no entry.
 */
export const canUseTile = (tile, userRole) => {
  // A tile for a module the company has switched off is gone for everyone.
  if (tile?.link && String(tile.link).startsWith('/') && !modules.isPathEnabled(tile.link)) return false;
  if (tile?.model && !modules.isModelEnabled(tile.model)) return false;
  // Payroll in Staffology: engine tiles go; outside it, Staffology-only ones do.
  if (tile?.link && String(tile.link).startsWith('/') && staffologyMode.hidesPath(tile.link)) return false;
  if (tile?.model && staffologyMode.hidesModel(tile.model)) return false;
  // A self-service shortcut for some roles only, e.g. an employee's own
  // holiday requests: the route has no routeAccess entry to derive this from.
  if (Array.isArray(tile?.onlyRoles)) {
    const roles = Array.isArray(userRole) ? userRole : [userRole];
    if (!roles.some((r) => tile.onlyRoles.includes(r))) return false;
  }
  if (userRole === 'admin' || (Array.isArray(userRole) && userRole.includes('admin'))) return !tile?.hideFromAdmin;
  const link = String(tile?.link || '');
  if (!link.startsWith('/')) return true; // external link

  const pattern = rbac.matchRoutePattern(link);
  if (!pattern) return true; // not a controlled route

  return rbac.canAccessRoute(userRole, pattern);
};

// Helper: get all visible listable models for a department, filtered by role.
// Async because tiles are decorated with best-effort counts (see
// dashboardCountService — cached and time-boxed, so this stays fast).
const getDashboardModels = async (department, userRole, req = null) => {
  const ownOnly = new Set();
  const candidates = Object.entries(listConfig)
    .filter(
      ([model, config]) => {
        if (!config?.department?.includes(department) || denyGuard(config, "l")) return false;
        // .allowed, not the bare return value: canAccess returns
        // { allowed, ownOnly }, and an object is always truthy — so this
        // filter passed for every role and every model, showing a
        // department's whole tile list to anyone who could open it.
        if (rbac.canAccess(userRole, model, "l").ownOnly) ownOnly.add(model);
        return rbac.canAccess(userRole, model, "l").allowed;
      },
    );
  // Own-records lists: a user with no linked record only gets a 403 there
  // (listController), so the tile goes. scopeQuery returns null for exactly that.
  const reachable = await Promise.all(candidates.map(async ([model]) => {
    if (!ownOnly.has(model) || !req?.user) return true;
    try { return (await scopeQuery(req, model, "l")) !== null; } catch { return true; }
  }));
  const standardModels = candidates
    .filter((_, i) => reachable[i])
    .map(([model, config]) => {
      const desc =
        typeof config.description === "object"
          ? config.description.manage
          : typeof config.description === "string"
            ? config.description
            : null;

      return {
        tileKey: model,
        model,
        title: config.title || model.charAt(0).toUpperCase() + model.slice(1),
        description: desc || `View all ${config.title || model} records in a table.`,
        link: config.listPath || `/${model}s`,
      };
    });

  // An employee or subcontractor not linked to their record is sent away from
  // pages that only show "your own" (needsOwnRecord), so hide those tiles.
  const ownRole = ["employee", "subcontractor"].includes(req?.user?.role);
  const linked = ownRole ? Boolean(await personAttendance.ownPersonPath(req.user).catch(() => "unknown")) : true;
  const extraTiles = Object.entries(customTiles)
    // A configurable external link that is unset (e.g. ONEDRIVE_URL) hides its tile
    .filter(([, tile]) => tile.department?.includes(department) && canUseTile(tile, userRole) && tile.link)
    .filter(([, tile]) => !(tile.needsOwnRecord && !linked))
    .map(([key, tile]) => ({ tileKey: key, ...tile }));

  // Dedupe by destination. A model-driven tile and a custom tile can point at the
  // same route (e.g. holidayRequest's list at /holidayrequests and a curated
  // /holidayRequests tile), which rendered the same entry twice on one page.
  // Links are normalised (lowercased, trailing slash stripped) because those two
  // differ only by case and Express routing is case-insensitive. Model tiles come
  // first, so on a collision the generic CRUD tile wins and the custom copy drops.
  const normaliseLink = (l) => String(l || "").replace(/\/+$/, "").toLowerCase();
  const seen = new Set();
  const tiles = [...standardModels, ...extraTiles].filter((tile) => {
    const key = normaliseLink(tile.link);
    if (!key) return true;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });

  // Decorate: icon, group, external flag, and best-effort count.
  // Counts are company-wide totals, so a tile whose list only shows the user's
  // own records gets none (an employee saw "Attendances 150").
  const counts = await dashboardCountService.getCountsFor(
    tiles.filter((t) => !ownOnly.has(t.model)).map((t) => ({ tileKey: t.tileKey, model: t.model })),
  );
  for (const tile of tiles) {
    tile.icon = tile.icon || tileMeta.iconFor(tile.tileKey);
    tile.group = tileMeta.groupFor(department, tile.tileKey);
    tile.external = typeof tile.link === "string" && !tile.link.startsWith("/");
    const c = counts.get(tile.tileKey);
    if (c) tile.count = c;
  }
  return tileMeta.sortByGroup(department, tiles);
};

// Helper: get all creatable models, filtered by role
const getCreateModels = (userRole) => {
  return Object.entries(listConfig)
    .filter(
      ([model, config]) =>
        !denyGuard(config, "c") &&
        // Same bug as getDashboardModels above. Currently masked because the
        // 'create' department is admin-only and admin short-circuits, but it
        // would open the moment that department is opened up.
        rbac.canAccess(userRole, model, "c").allowed,
    )
    .map(([model, config]) => {
      const title = config.title || model.charAt(0).toUpperCase() + model.slice(1);
      return {
        model,
        title,
        description: config.description?.create || `Create a new ${model}.`,
        link: config.createPath || linkTo(model, null, 'create'),
        // These tiles link to a create form, not a list — the CTA must say so.
        cta: `New ${title}`,
        icon: "bi-plus-circle",
      };
    });
};

// Home / Index Page
export const renderIndex = async (req, res, next) => {
  try {
    const nextHoliday = await holidayService.getNextHoliday();
    let tasks = {
      overdue: [],
      today: [],
      week: [],
      month: [],
      general: [],
      recurring: [],
    };

    if (req.user) {
      const allTasks = await taskService.getPendingTasksForUser(req.user._id);
      const now = new Date();
      const todayEnd = endOfToday();
      const weekEnd = endOfWeek(now, { weekStartsOn: 6 });
      const monthEnd = endOfMonth(now);

      tasks.recurring = allTasks.filter(
        (t) => t.recurrence && t.recurrence !== "none",
      );
      tasks.general = allTasks.filter((t) => !t.dueDate);
      tasks.overdue = allTasks.filter(
        (t) => t.dueDate && new Date(t.dueDate) < now,
      );
      tasks.today = allTasks.filter(
        (t) =>
          t.dueDate &&
          new Date(t.dueDate) <= todayEnd &&
          new Date(t.dueDate) >= new Date(now.setHours(0, 0, 0, 0)),
      );
      tasks.week = allTasks.filter(
        (t) =>
          t.dueDate &&
          new Date(t.dueDate) > todayEnd &&
          new Date(t.dueDate) <= weekEnd,
      );
      tasks.month = allTasks.filter(
        (t) =>
          t.dueDate &&
          new Date(t.dueDate) > weekEnd &&
          new Date(t.dueDate) <= monthEnd,
      );
    }

    // Frequent pages (session-based)
    const frequentPages = req.user ? getFrequentPages(req.session) : [];

    // Task counts for summary badges
    const taskCounts = req.user
      ? await taskService.getTaskCountsForUser(req.user._id)
      : { total: 0, overdue: 0 };

    // Task pages are guarded on their own (admin by default). Without this the
    // home card offered everyone View all, New Task and a link on each task,
    // all ending in "Access Denied" for anyone else.
    const taskLinks = req.user
      ? {
          list: canUseAction(req.user, "task", "read", "/tasks"),
          create: canUseAction(req.user, "task", "create", linkTo('task', null, 'create')),
          read: canUseAction(req.user, "task", "read", linkTo('task', 'x')),
        }
      : { list: false, create: false, read: false };

    // The person's home layout, and "What needs me" unless they switched it off
    const home = req.user ? await homeLayoutService.build(req) : null;
    const needsMe = home?.needsMe ? await whatNeedsMe.build(req).catch(() => null) : null;

    res.render(path.join("tailwindcss", "index"), {
      title: "Home",
      needsMe,
      tasks,
      taskCounts,
      taskLinks,
      frequentPages,
      home,
      isAuthenticated: !!req.user,
      publicFeatures: req.user ? [] : publicFeaturesService.visibleGroups(),
      // Signed out, home is the sign-in page: the shared form needs what the login page gets
      ...(req.user ? {} : { ...turnstile.viewLocals(), msSsoEnabled: microsoftSsoService.isEnabled(), next: null }),
      nextHoliday,
    });
  } catch (err) {
    next(err);
  }
};

// Quick-add task from home page
export const quickAddTask = async (req, res, next) => {
  try {
    const title = (req.body.title || "").trim();
    if (!title) {
      req.flash("error", "Task title is required.");
      return res.redirect("/");
    }
    const data = {
      title,
      userId: req.user._id,
    };
    if (req.body.dueDate) {
      data.dueDate = new Date(req.body.dueDate);
    }
    await taskService.createTask(data);
    req.flash("success", "Task added.");
    res.redirect("/");
  } catch (err) {
    next(err);
  }
};

// Complete a task from home page
// The page the form came from (its returnTo, same-site paths only), else
// `fallback`. Not the Referer: the app sends Referrer-Policy: no-referrer.
function backTo(req, fallback) {
  return returnTo(req, fallback);
}

export const completeTask = async (req, res, next) => {
  try {
    const result = await taskService.completeTask(
      req.params.uuid,
      req.user._id,
    );
    if (result) {
      req.flash("success", `Task completed: ${result.title}`);
    } else {
      req.flash("error", "Task not found.");
    }
    // Back to the page the button was on (dashboard or /tasks), not always home.
    res.redirect(backTo(req, "/"));
  } catch (err) {
    next(err);
  }
};

// Generic department dashboard renderer — one route per departmentsConfig
// entry is wired up in indexRoutes.js.
export const renderDepartment = (slug) => {
  const dept = departments[slug];
  return async (req, res, next) => {
    try {
      // A department whose overview replaced it sends those who can open the
      // overview there; everyone else still gets the tiles below.
      if (dept.overviewFirst && dept.navArea && req.user) {
        const area = overviews.getArea(dept.navArea);
        if (area?.path && !area.hidden && canUserOpenPath(req.user, area.path)) return res.redirect(area.path);
      }
      // Every role held (primary + job roles); canAccess treats admin as all.
      const userRole = req.user ? rbac.rolesOf(req.user) : ["subcontractor"];
      const models =
        dept.special === "create"
          ? getCreateModels(userRole)
          : await getDashboardModels(slug, userRole, req);
      res.render(path.join("tailwindcss", "partials", "listModels"), {
        title: dept.title,
        intro: dept.intro,
        describeTiles: Boolean(dept.describeTiles),
        models,
      });
    } catch (err) {
      next(err);
    }
  };
};

export default { renderIndex, quickAddTask, completeTask, renderDepartment };

import path from 'path';
import mdb from '../services/mongooseDatabaseService.js';
import logger from '../../services/loggerService.js';
import listControllerConfig from '../config/listControllerConfig.js';
import { scopeQuery } from '../../services/dataScopingService.js';
import overviewEngine from '../services/overviewEngine.js';
import registry from '../config/overviews/index.js';
import { withListControls } from '../services/listDefinitionService.js';
import { ENTITIES as SEARCH_ENTITIES, buildFilter } from '../services/searchService.js';
import CRUDControllerConfig from '../config/CRUDControllerConfig.js';
import bulkDelete from '../services/bulkDeleteService.js';
import archive, { onlyArchived } from '../services/archiveService.js';
import { listPathFor } from '../services/listPathService.js';
import rbac from '../config/rolePermissionsConfig.js';
import savedViews from '../services/savedViewService.js';
import { fieldModel, mergedConfigFor } from '../services/fieldModelService.js';

/**
 * The fields a list's search box matches: the list's own searchFields, else
 * the global search's fields for that model (so "Open in list" from /search
 * finds what the search found), else its link field.
 */
export function listSearchFields(config, modelName) {
  if (Array.isArray(config?.searchFields) && config.searchFields.length) return config.searchFields;
  const entity = SEARCH_ENTITIES.find((e) => e.model === modelName);
  if (entity) return entity.fields;
  return [config?.linkField || 'title'];
}

/**
 * The filter for a typed search: a "contains" on text fields, an exact match
 * on number fields. A term no field can match (words against number-only
 * fields) matches nothing, rather than being ignored and listing everything.
 */
export function listSearchFilter(model, fields, term) {
  return buildFilter(model, fields, term) || { _id: { $in: [] } };
}

const denyGuard = (config, op) =>
  Array.isArray(config.deny) && config.deny.includes(op);
const listController = {};

/**
 * The query a field transform runs to find the records its values point at.
 * A transform can match on several fields of different types (a project by
 * its Mongo _id or its KashFlow numeric Id), and Mongoose rejects the whole
 * query when one value can't be cast to a field's type, which left the
 * column showing raw ids. Each field is only asked for the values its type
 * can hold; returns null when no field can hold any of them.
 */
export const buildLookupFilter = (model, matchFields, values) => {
  const or = [];
  for (const f of matchFields) {
    const type = model?.schema?.path?.(f)?.instance;
    let vals = values;
    if (type === 'Number') {
      vals = values
        .map((v) => (typeof v === 'number' ? v : /^\s*-?\d+(\.\d+)?\s*$/.test(String(v)) ? Number(v) : NaN))
        .filter((n) => Number.isFinite(n));
    } else if (type === 'ObjectId') {
      vals = values.filter((v) => /^[0-9a-fA-F]{24}$/.test(String(v && v._id ? v._id : v)));
    }
    if (vals.length) or.push({ [f]: { $in: vals } });
  }
  if (!or.length) return null;
  return or.length === 1 ? or[0] : { $or: or };
};

const capitalize = (str) => str.charAt(0).toUpperCase() + str.slice(1);
// A model with no configured title is named from its key: "bankMatch" reads
// "Bank Matches", not "BankMatchs".
export const pluralTitle = (name) => {
  const h = capitalize(String(name)).replace(/([a-z0-9])([A-Z])/g, "$1 $2");
  if (/(s|ch|sh|x|z)$/i.test(h)) return `${h}es`;
  if (/[^aeiou]y$/i.test(h)) return `${h.slice(0, -1)}ies`;
  return `${h}s`;
};

// Resolve configuration with case-insensitive + singular fallbacks
const resolveConfig = (modelName) => {
  if (listControllerConfig[modelName]) return listControllerConfig[modelName];
  const lower = modelName.toLowerCase();
  if (listControllerConfig[lower]) return listControllerConfig[lower];
  const singular = lower.endsWith("s") ? lower.slice(0, -1) : null;
  if (singular && listControllerConfig[singular])
    return listControllerConfig[singular];
  return {};
};

// A list defined on its overview node (config/overviews, or Overview settings)
// names its columns: exactly those, in that order, whatever the first record
// happens to hold. Lists without one keep the older opt-out rules below.
const definedColumns = (listName) => {
  const cols = listName ? registry.getNodeForList(listName)?.list?.columns : null;
  return Array.isArray(cols) && cols.length ? cols : null;
};

const generateHeaders = (firstDoc, config = {}, listName = null) => {
  const defined = definedColumns(listName);
  if (defined) {
    // The company's names and hidden details (Customise mode) apply to chosen columns too.
    const gone = new Set(config.companyHidden || []);
    return defined
      .filter((c) => !gone.has(c.field))
      .map((c) => ({ key: c.field, label: config.companyLabels?.[c.field] || c.label }));
  }
  const defaultHidden = ["_id", "__v"];
  const hidden = new Set([...(config.hideFields || []), ...(config.listOnlyHideFields || []), ...defaultHidden]);
  const autoHideUnderscore = config.autoHideUnderscore !== false; // default true
  let keys = Object.keys(firstDoc).filter((k) => {
    if (hidden.has(k)) return false;
    if (autoHideUnderscore && k.startsWith("_")) return false;
    return true;
  });

  // Reorder keys based on fieldOrder if provided
  if (Array.isArray(config.fieldOrder)) {
    const ordered = config.fieldOrder.filter((k) => keys.includes(k));
    const extras = keys.filter((k) => !ordered.includes(k));
    keys = config.strictOrder ? ordered : [...ordered, ...extras];
  }

  return keys.map((key) => ({
    key,
    label:
      config.labelOverrides?.[key] ||
      key
        .replace(/([a-z])([A-Z])/g, "$1 $2")
        .replace(/_/g, " ")
        .replace(/\b\w/g, (c) => c.toUpperCase())
        .replace(/\bId\b/g, "ID"),
  }));
};

// Each column of a fixed-choice field carries its choices' labels (the field
// model's optionLabels), so a stored "full-time" shows as "Full time", the
// same words as the record page and its pop-ups.
export function withChoiceLabels(headers, model, modelName) {
  let fields;
  try { fields = fieldModel(model, mergedConfigFor(modelName)).fields; } catch (_) { return headers; }
  return headers.map((h) => (fields[h.key]?.optionLabels ? { ...h, optionLabels: fields[h.key].optionLabels } : h));
}

// fieldTransforms[field].emptyLabel(row): what to show when a transformed field is empty.
export function applyEmptyLabels(row, transforms = {}) {
  for (const [field, t] of Object.entries(transforms)) {
    if (typeof t.emptyLabel !== 'function' || !(field in row)) continue;
    const v = row[field];
    if (v === null || v === undefined || v === '' || v === '—' || (Array.isArray(v) && !v.length)) row[field] = t.emptyLabel(row);
  }
  return row;
}
// "CostOfSale" -> "Cost Of Sale", for tabs built from stored values.
export const spaced = (value) => String(value).replace(/([a-z])([A-Z])/g, "$1 $2");

// CSV export for list views (?format=csv) — same columns/labels as the table
function csvEscape(value) {
  if (value === null || value === undefined) return "";
  let str;
  if (value instanceof Date) str = value.toISOString();
  else if (typeof value === "object") str = JSON.stringify(value);
  else str = String(value);
  if (/[",\n\r]/.test(str)) str = '"' + str.replace(/"/g, '""') + '"';
  return str;
}

function sendCsv(res, modelName, headers, rows) {
  const cols = headers.filter((h) => !h.key.startsWith("__"));
  const lines = [cols.map((h) => csvEscape(h.label)).join(",")];
  for (const row of rows) {
    lines.push(cols.map((h) => csvEscape(row[h.key])).join(","));
  }
  const stamp = new Date().toISOString().slice(0, 10);
  res.set("Content-Type", "text/csv; charset=utf-8");
  res.set("Content-Disposition", `attachment; filename="${modelName}-${stamp}.csv"`);
  // BOM so Excel opens UTF-8 correctly
  return res.send("﻿" + lines.join("\r\n"));
}

/**
 * The rows a `key` filter keeps. `fields` maps each row field to the parent
 * field it holds ({ CustomerCode: 'Code', CustomerId: 'Id' }); the parent
 * (fc.model, in REST) is looked up once by `by` (default Code), so rows are
 * found whichever of the fields they carry. Without fc.model the value is
 * matched on fc.field directly (a number when fc.number). Unknown → nothing.
 */
export async function keyFilter(fc, val, db = mdb) {
  const none = { _id: { $in: [] } };
  if (!fc.model) {
    // The value itself, on one field or any of `paths` (a job number on the
    // record or on one of its lines).
    if (fc.number && !/^\d{1,15}$/.test(val)) return none;
    const v = fc.number ? Number(val) : val;
    const paths = Array.isArray(fc.paths) && fc.paths.length ? fc.paths : [fc.field];
    return paths.length === 1 ? { [paths[0]]: v } : { $or: paths.map((p) => ({ [p]: v })) };
  }
  const Parent = db.REST?.[fc.model];
  const by = fc.by || 'Code';
  const match = fc.fields || {};
  const parentFields = [...new Set([by, ...Object.values(match)])].join(' ');
  // A key the parent's field can't hold (letters for a Number) finds nothing.
  const numericKey = Parent?.schema?.path?.(by)?.instance === 'Number';
  if (numericKey && !/^\d{1,15}$/.test(val)) return none;
  const parent = Parent ? await Parent.findOne({ [by]: numericKey ? Number(val) : val }).select(parentFields).lean() : null;
  const conds = [];
  for (const [rowField, parentField] of Object.entries(match)) {
    const v = parentField === by ? val : parent?.[parentField];
    if (v === undefined || v === null || v === '') continue;
    conds.push({ [rowField]: v });
  }
  if (!parent && !Object.values(match).every((f) => f === by)) {
    // The parent isn't known: still match the rows that carry the key itself.
    const own = Object.entries(match).filter(([, f]) => f === by).map(([r]) => ({ [r]: val }));
    return own.length ? (own.length === 1 ? own[0] : { $or: own }) : none;
  }
  return conds.length ? (conds.length === 1 ? conds[0] : { $or: conds }) : none;
}

// Apply per-model filter params from req.query (f_FieldName, f_FieldName_from/to)
export async function applyFilterParams(req, filterConfigs, mongoFilter) {
  for (const fc of filterConfigs) {
    const qkey = `f_${fc.field}`;
    let fcond = null;
    if (fc.type === 'ref') {
      // A link from a record's page (no control in the filter panel). The URL
      // carries the public uuid; an unknown one matches nothing.
      const val = req.query[qkey];
      if (typeof val === 'string' && val) {
        const doc = await mdb.INTERNAL?.[fc.model]?.findOne({ uuid: val }).select('_id').lean();
        fcond = { [fc.field]: { $in: doc ? [doc._id] : [] } };
      }
    } else if (fc.type === 'key') {
      // A "View all" link from a synced record's page (no control in the
      // filter panel): the parent's natural key, e.g. a customer's Code.
      const val = req.query[qkey];
      if (typeof val === 'string' && val && val.length <= 200) fcond = await keyFilter(fc, val);
    } else if (fc.type === 'boolean') {
      const val = req.query[qkey];
      if (val === 'true') fcond = { [fc.field]: true };
      else if (val === 'false') fcond = { [fc.field]: false };
    } else if (fc.type === 'select') {
      const val = req.query[qkey];
      if (val !== undefined && val !== '') {
        const opt = Array.isArray(fc.options) ? fc.options.find(o => String(o.value) === val) : null;
        fcond = typeof fc.match === 'function' ? fc.match(opt ? opt.value : val) : { [fc.field]: opt ? opt.value : val };
      }
    } else if (fc.type === 'daterange') {
      const from = req.query[`${qkey}_from`];
      const to = req.query[`${qkey}_to`];
      const cond = {};
      if (from) cond.$gte = new Date(from);
      if (to) { const d = new Date(to); d.setHours(23, 59, 59, 999); cond.$lte = d; }
      if (Object.keys(cond).length) fcond = { [fc.field]: cond };
    } else if (fc.type === 'numberrange') {
      const from = req.query[`${qkey}_from`];
      const to = req.query[`${qkey}_to`];
      const cond = {};
      const nf = parseFloat(from); if (from !== undefined && from !== '' && !isNaN(nf)) cond.$gte = nf;
      const nt = parseFloat(to);   if (to   !== undefined && to   !== '' && !isNaN(nt)) cond.$lte = nt;
      if (Object.keys(cond).length) fcond = { [fc.field]: cond };
    }
    if (fcond) {
      mongoFilter = Object.keys(mongoFilter).length ? { $and: [mongoFilter, fcond] } : { ...fcond };
    }
  }
  return mongoFilter;
}

function countActiveFilters(req, filterConfigs) {
  return filterConfigs.filter(fc => {
    const qkey = `f_${fc.field}`;
    if (fc.type === 'daterange' || fc.type === 'numberrange') {
      const from = req.query[`${qkey}_from`]; const to = req.query[`${qkey}_to`];
      return (from !== undefined && from !== '') || (to !== undefined && to !== '');
    }
    return req.query[qkey] !== undefined && req.query[qkey] !== '';
  }).length;
}

// Iterate over REST, INTERNAL and PAPERLESS namespaces to expose list routes for their models.
["REST", "INTERNAL", "PAPERLESS"].forEach((ns) => {
  const namespace = mdb[ns];
  if (!namespace) return;
  for (const modelName of Object.keys(namespace)) {
    if (modelName === "connection") continue; // skip connection handle
    const model = namespace[modelName];
    if (typeof model?.find !== "function") continue; // not a mongoose model

    const baseConfig = resolveConfig(modelName);
    if (!baseConfig || Object.keys(baseConfig).length === 0) {
      logger.debug &&
        logger.debug(
          `[listController] No config found for model '${modelName}', using defaults.`,
        );
    }
    if (denyGuard(baseConfig, "l")) continue; // skip if list denied in config

    const functionName = `list${capitalize(modelName)}`;
    if (listController[functionName]) continue; // avoid duplicates if name exists in both namespaces

    // Where the list's "Delete selected" posts, for INTERNAL models that
    // offer bulk delete (see bulkDeleteService); null hides the checkboxes.
    const crudCfg = { ...(listControllerConfig[modelName] || {}), ...(CRUDControllerConfig[modelName] || {}) };
    const bulkDeleteAction = bulkDelete.canBulkDelete(ns, modelName, model, crudCfg)
      ? `/${(crudCfg.modelRename || modelName).toLowerCase()}/bulk-delete`
      : null;
    // Archive (archiveService): archived records are hidden by the shared
    // filter; ?archived=1 shows only them (the list's Archived view).
    const archivable = archive.isArchivable(ns, modelName, model, crudCfg);
    const listSeg = `/${(crudCfg.modelRename || modelName).toLowerCase()}`;

    listController[functionName] = async (req, res, next) => {
      // Per request: Overview settings can change sort, tabs and filters at any time
      const config = withListControls(baseConfig, modelName);
      // Customise mode can work on this page (rename the thing, its columns)
      res.locals.customiseModel = modelName;
      const rawSort = req.query.sort;
      const sortField = (rawSort && /^[a-zA-Z0-9_.]+$/.test(rawSort)) ? rawSort : (config.sortField || "createdAt");
      const sortOrder = req.query.order === 'asc' ? 1 : req.query.order === 'desc' ? -1 : (config.sortOrder ?? -1);
      // Pagination & search
      // CSV export: same filters/tabs/scoping, but unpaged (capped at 10k rows)
      const exportCsv = String(req.query.format || "").toLowerCase() === "csv";
      const limit = exportCsv
        ? 10000
        : Math.min(Math.max(parseInt(req.query.limit) || 50, 1), 500);
      const page = exportCsv ? 1 : Math.max(parseInt(req.query.page) || 1, 1);
      const rawSearch = (req.query.search || "").trim();
      const query = rawSearch;

      // Tabs (categorisation) support
      const tabsBy = config.tabsby || null; // field name to filter by
      let tabsValues = Array.isArray(config.tabsValues)
        ? config.tabsValues
        : [];
      const tabsDynamic = !!config.tabsDynamic;
      const requestedTab = req.query.tab || null;
      // For dynamic tabs, defer activeTab validation until after distinct query
      let activeTab = null;
      if (requestedTab) {
        if (String(requestedTab).toLowerCase() === "all") {
          activeTab = requestedTab;
        } else if (tabsDynamic) {
          // Accept any non-empty tab value; will be validated after distinct query
          activeTab = requestedTab;
        } else if (tabsValues.some((tv) => String(tv.value) === String(requestedTab))) {
          activeTab = requestedTab;
        }
      }

      let mongoFilter = {};
      if (query) {
        mongoFilter = listSearchFilter(model, listSearchFields(config, modelName), query);
      }

      if (tabsBy && activeTab) {
        // Special case: a tab value of 'all' should clear the filter but remain selectable
        if (String(activeTab).toLowerCase() === "all") {
          // Do not modify mongoFilter
        } else {
          const orConds = [];
          const tabsPath = model?.schema?.path?.(tabsBy) || null;
          const tabsType = tabsPath ? tabsPath.instance : null; // 'Number', 'String', etc.
          const nameField = `${tabsBy}Name`;
          const hasNameField = !!model?.schema?.path?.(nameField);

          // A model whose tab values aren't stored as-is (a project's Status
          // may be a number; "Unpaid" also covers part-paid) says how to find them.
          const custom = typeof config.tabMatch === "function" ? config.tabMatch(activeTab, model) : null;
          if (custom) orConds.push(custom);

          const numVal = Number(activeTab);
          if (custom) {
            // handled above
          } else if (tabsType === "Number" && !Number.isNaN(numVal)) {
            orConds.push({ [tabsBy]: numVal });
          }
          if (tabsType === "String" && !custom) {
            orConds.push({ [tabsBy]: activeTab });
          }
          // Boolean fields (e.g. IsArchived, completed) — tab values arrive as the
          // strings 'true' / 'false' from the URL query string
          if (tabsType === "Boolean" && !custom) {
            orConds.push({ [tabsBy]: activeTab === "true" });
          }
          if (hasNameField && !custom) {
            orConds.push({ [nameField]: activeTab });
          }
          // Fallback for Mixed types or dot-notation paths (e.g. Category.Name)
          if (!orConds.length) {
            orConds.push({ [tabsBy]: activeTab });
          }

          if (orConds.length) {
            const tabsFilter =
              orConds.length === 1 ? orConds[0] : { $or: orConds };
            if (Object.keys(mongoFilter).length > 0) {
              mongoFilter = { $and: [mongoFilter, tabsFilter] };
            } else {
              mongoFilter = tabsFilter;
            }
          }
        }
      }

      // ── Per-model field filters ──
      const filterConfigs = config.filters || [];
      mongoFilter = await applyFilterParams(req, filterConfigs, mongoFilter);
      const activeFilterCount = countActiveFilters(req, filterConfigs);

      // ── Overview hierarchy: ?view=node.figure narrows to that figure's rows
      // (defined in config/overviews, never taken from the query itself), plus
      // breadcrumbs back up through the overviews.
      let overviewCrumbs = null;
      let activeView = null;
      try {
        const ov = await overviewEngine.resolveListView(req, modelName);
        overviewCrumbs = ov.crumbs;
        activeView = ov.view;
        if (ov.filter) {
          mongoFilter = Object.keys(mongoFilter).length ? { $and: [mongoFilter, ov.filter] } : ov.filter;
        }
      } catch (err) {
        logger.warn(`[listController] overview view for ${modelName} skipped: ${err.message}`);
      }
      // Saved views: the view being shown (?sv=) and what the page would save
      res.locals = res.locals || {};
      res.locals.savedViewCtx = await savedViews.listContext(req, { list: modelName, model: modelName }).catch(() => null);

      const listLayout = req.query.layout || config.layout || 'table';

      try {
        // ── Data scoping: restrict results based on user role + linked entity ──
        if (req.user) {
          const ownerFilter = await scopeQuery(req, modelName, "l");
          // null: own records only, but the user isn't linked to one (e.g. an
          // employee user with no Employee record). Was a missing view → 500.
          if (ownerFilter === null) {
            return next({
              statusCode: 403,
              name: "ForbiddenError",
              message: "You do not have permission to view this list.",
            });
          }
          if (Object.keys(ownerFilter).length > 0) {
            if (Object.keys(mongoFilter).length > 0) {
              mongoFilter = { $and: [mongoFilter, ownerFilter] };
            } else {
              mongoFilter = { ...mongoFilter, ...ownerFilter };
            }
          }
        }

        const archivedActive = archivable && String(req.query.archived || '') === '1';
        if (archivedActive) mongoFilter = onlyArchived(mongoFilter);
        const archivedView = archivable ? {
          enabled: true,
          active: archivedActive,
          archivedUrl: `${listPathFor(modelName)}?archived=1`,
          currentUrl: listPathFor(modelName),
          restoreAction: bulkDeleteAction ? `${listSeg}/bulk-restore` : null,
        } : null;

        const totalCount = await model.countDocuments(mongoFilter);
        // Build tab metadata
        let tabs = [];
        if (tabsDynamic && tabsBy && !tabsValues.length) {
          // Fetch distinct values from the database for dynamic tabs
          const distinctVals = await model.distinct(tabsBy);
          const sorted = distinctVals
            .filter((v) => v != null && String(v).trim() !== "")
            .map(String)
            .sort((a, b) => a.localeCompare(b));
          tabsValues = [
            { value: "all", label: "All" },
            ...sorted.map((v) => ({ value: v, label: spaced(v) })),
          ];
          // Re-validate activeTab against the actual values
          if (
            activeTab &&
            String(activeTab).toLowerCase() !== "all" &&
            !sorted.includes(activeTab)
          ) {
            activeTab = null;
          }
        }
        if (tabsValues.length) {
          tabs = tabsValues.map((tv) => ({
            value: tv.value,
            label: tv.label || String(tv.value),
            isActive: String(tv.value) === String(activeTab),
          }));
        }
        const totalPages = Math.max(Math.ceil(totalCount / limit), 1);
        const skip = (page - 1) * limit;
        let items = await model
          .find(mongoFilter)
          .sort({ [sortField]: sortOrder })
          .skip(skip)
          .limit(limit)
          .lean();

        // Flatten nested data objects (e.g., when hcs-sync stores { number, data: {...}, syncedAt })
        if (config.flattenField) {
          const ff = config.flattenField;
          items = items.map((item) => {
            const nested = item[ff];
            if (
              nested &&
              typeof nested === "object" &&
              !Array.isArray(nested)
            ) {
              const { [ff]: _, ...rest } = item;
              return { ...rest, ...nested };
            }
            return item;
          });
        }

        if (!items.length) {
          if (exportCsv) return sendCsv(res, modelName, [], []);
          return res.render(path.join("tailwindcss", "partials", "listTable"), {
            title: config.title || pluralTitle(modelName),
            headers: [],
            rows: [],
            archivedView,
            basePath: modelName,
            modelName: modelName, // for template usage
            linkField: config.linkField || "title",
            limit,
            page,
            totalPages,
            query,
            reqQuery: req.query,
            overviewCrumbs,
            activeView,
            actions: config.actions || [],
            canCreate: !denyGuard(config, "c"),
            headerActions: config.headerActions || [],
            fieldLinks: config.fieldLinks || null,
            activeTab,
            tabsValues,
            tabsBy,
            tabs,
            listLayout,
            filters: filterConfigs,
            activeFilterCount,
          });
        }

        const allHeaders = generateHeaders(items[0], config, modelName);
        // ?cols= narrows and orders the columns (a saved view's column choice)
        const headers = withChoiceLabels(savedViews.pickColumns(allHeaders, req.query.cols), model, modelName);
        if (res.locals?.savedViewCtx) res.locals.savedViewCtx.allColumns = allHeaders;

        // Hidden management
        const defaultHidden = ["_id", "__v"];
        const autoHideUnderscore = config.autoHideUnderscore !== false;
        const hidden = new Set([
          ...(config.hideFields || []), ...(config.listOnlyHideFields || []),
          ...defaultHidden,
        ]);
        if (config.linkField) hidden.delete(config.linkField);
        const allowedKeys = new Set(headers.map((h) => h.key)); // already filtered
        // Headers come from the first document, which may predate a field; rowFields
        // keeps such fields on every row for custom layouts without adding columns.
        for (const k of config.rowFields || []) allowedKeys.add(k);

        // Optional field transforms (resolve references, map arrays, etc.)
        const transforms = config.fieldTransforms || {};

        // A model whose stored values need reading first (a project's numeric
        // Status → its words) shapes each row for display; nothing is written.
        if (typeof config.displayRow === "function") items = items.map((row) => config.displayRow(row));

        // First pass: build cleaned rows and collect values to resolve for transforms
        const pendingLookups = {}; // field -> { keys:Set<string>, originals: Map<string, any> }
        items = items.map((row) => {
          const cleaned = {};
          for (const key of allowedKeys) cleaned[key] = row[key];
          if (autoHideUnderscore) {
            for (const k in cleaned) {
              if (k.startsWith("_") && !allowedKeys.has(k)) delete cleaned[k];
            }
          }
          if (row.uuid) cleaned.uuid = row.uuid;
          // A record with no uuid (an append-only log) is opened by its _id
          // (linkTo falls back to it); no column is added for it.
          else if (row._id) cleaned._id = row._id;

          for (const [field, tConf] of Object.entries(transforms)) {
            if (!allowedKeys.has(field)) continue;
            const v = row[field];
            const ensureBucket = () => {
              if (!pendingLookups[field])
                pendingLookups[field] = {
                  keys: new Set(),
                  originals: new Map(),
                };
              return pendingLookups[field];
            };
            const addVal = (val) => {
              if (val === null || val === undefined) return;
              const key = String(val && val._id ? val._id : val);
              const bucket = ensureBucket();
              bucket.keys.add(key);
              if (!bucket.originals.has(key)) bucket.originals.set(key, val);
            };
            if (Array.isArray(v)) v.forEach(addVal);
            else addVal(v);
          }
          return cleaned;
        });

        // Resolve lookups per transform (one query per field)
        const resolvedMaps = {}; // field -> Map<string, matchedDoc>
        for (const [field, tConf] of Object.entries(transforms)) {
          try {
            const bucket = pendingLookups[field];
            if (!bucket || bucket.keys.size === 0) continue;
            const { keys, originals } = bucket;
            const fromModelName = tConf.fromModel;
            const matchFields = Array.isArray(tConf.matchField)
              ? tConf.matchField
              : [tConf.matchField || "_id"];
            const returnField = tConf.returnField || "name";
            const fromModel =
              (mdb.INTERNAL && mdb.INTERNAL[fromModelName]) ||
              (mdb.REST && mdb.REST[fromModelName]);
            if (!fromModel || typeof fromModel.find !== "function") continue;
            // Prepare values array with proper types (use originals to preserve ObjectId type when needed)
            const values = Array.from(keys).map((k) => originals.get(k));
            const filter = buildLookupFilter(fromModel, matchFields, values);
            if (!filter) continue;
            const docs = await fromModel.find(filter).lean();
            const index = new Map();
            docs.forEach((d) => {
              matchFields.forEach((f) => {
                if (typeof d[f] !== "undefined" && d[f] !== null) {
                  const k = String(d[f]);
                  if (!index.has(k)) index.set(k, d);
                }
              });
            });
            resolvedMaps[field] = {
              index,
              returnField,
              linkTo: tConf.linkTo,
              matchFields,
            };
          } catch (e) {
            logger.warn &&
              logger.warn(
                `[listController] transform lookup failed for field '${field}': ${e.message}`,
              );
          }
        }

        // Second pass: apply resolved display values and dynamic links per row
        items = items.map((row) => {
          if (!row) return row;
          const links = {};
          for (const [field, resolved] of Object.entries(resolvedMaps)) {
            if (!(field in row)) continue;
            const value = row[field];
            const { index, returnField, linkTo } = resolved;
            const resolveOne = (val) => {
              const key = String(val && val._id ? val._id : val);
              const matched = index.get(key);
              return matched
                ? matched[returnField]
                : typeof val === "string"
                  ? val
                  : "—";
            };
            if (Array.isArray(value)) {
              // Join display names; skip linking for arrays to avoid ambiguity
              row[field] = value.map(resolveOne).filter(Boolean).join(", ");
            } else {
              const key = String(value && value._id ? value._id : value);
              const matched = index.get(key);
              row[field] = resolveOne(value);
              if (matched && typeof linkTo === "function") {
                try {
                  links[field] = linkTo(matched);
                } catch (_) {}
              } else if (matched && typeof linkTo === "string") {
                links[field] = linkTo;
              }
            }
          }
          applyEmptyLabels(row, transforms);
          if (Object.keys(links).length) row.__links = links;
          return row;
        });

        // Combine static fieldLinks from config with dynamic links from transforms
        const dynamicFieldLinks = (row) => {
          const fromConfig =
            typeof config.fieldLinks === "function"
              ? config.fieldLinks(row)
              : config.fieldLinks;
          const dynamic = row && row.__links ? row.__links : null;
          return { ...(fromConfig || {}), ...(dynamic || {}) };
        };

        if (exportCsv) {
          return sendCsv(res, modelName, headers, items);
        }

        res.render(path.join("tailwindcss", "partials", "listTable"), {
          title: config.title || pluralTitle(modelName),
          headers,
          rows: items,
          basePath: modelName,
          modelName: modelName,
          linkField: config.linkField || "title",
          limit,
          page,
          totalPages,
          query,
          reqQuery: req.query,
          overviewCrumbs,
          activeView,
          model: modelName,
          actions: config.actions || [],
          canCreate: !denyGuard(config, "c"),
          headerActions: config.headerActions || [],
          fieldLinks: dynamicFieldLinks,
          activeTab,
          tabsValues,
          tabsBy,
          tabs,
          listLayout,
          filters: filterConfigs,
          activeFilterCount,
          bulkDeleteAction,
          bulkDeleteMax: bulkDelete.BULK_DELETE_MAX,
          archivedView,
          // "Approve selected" for attendance approvers (Site Ops approve,
          // project scope counts: the route checks each record's site).
          bulkApproveAction: !archivedActive && ns === 'INTERNAL' && modelName === 'attendance'
            && rbac.hasGroup(req.user, 'siteOps', 'approve', { project: true })
            ? '/attendance/approve-selected'
            : null,
          bulkApproveAllAction: !archivedActive && ns === 'INTERNAL' && modelName === 'attendance'
            && rbac.hasGroup(req.user, 'siteOps', 'approve', { project: true })
            ? '/attendance/approve-all'
            : null,
        });
      } catch (err) {
        logger.error(`Error listing ${modelName}:`, err);
        next(err);
      }
    };
  }
});

// Support alias configs: entries with `aliasOf` point to an existing model but apply a baseFilter.
for (const [aliasName, aliasConfig] of Object.entries(listControllerConfig)) {
  if (!aliasConfig.aliasOf) continue;
  const functionName = `list${capitalize(aliasName)}`;
  if (listController[functionName]) continue; // already registered

  const targetModelName = aliasConfig.aliasOf;
  const model =
    (mdb.REST && mdb.REST[targetModelName]) ||
    (mdb.INTERNAL && mdb.INTERNAL[targetModelName]) ||
    (mdb.PAPERLESS && mdb.PAPERLESS[targetModelName]);
  if (!model || typeof model.find !== "function") {
    logger.warn &&
      logger.warn(
        `[listController] aliasOf target '${targetModelName}' not found for alias '${aliasName}'`,
      );
    continue;
  }

  if (denyGuard(aliasConfig, "l")) continue;

  listController[functionName] = async (req, res, next) => {
    const config = withListControls(aliasConfig, aliasName);
    const rawSort = req.query.sort;
    const sortField = (rawSort && /^[a-zA-Z0-9_.]+$/.test(rawSort)) ? rawSort : (config.sortField || "createdAt");
    const sortOrder = req.query.order === 'asc' ? 1 : req.query.order === 'desc' ? -1 : (config.sortOrder ?? -1);
    const limit = Math.min(Math.max(parseInt(req.query.limit) || 50, 1), 500);
    const page = Math.max(parseInt(req.query.page) || 1, 1);
    const rawSearch = (req.query.search || "").trim();
    const query = rawSearch;

    const tabsBy = config.tabsby || null;
    const tabsValues = Array.isArray(config.tabsValues)
      ? config.tabsValues
      : [];
    const requestedTab = req.query.tab || null;
    const activeTab =
      requestedTab &&
      (String(requestedTab).toLowerCase() === "all" ||
        tabsValues.some((tv) => String(tv.value) === String(requestedTab)))
        ? requestedTab
        : null;

    // Start with the baseFilter so only matching docs are shown
    let mongoFilter = config.baseFilter ? { ...config.baseFilter } : {};

    if (query) {
      const searchFilter = listSearchFilter(model, listSearchFields(config, targetModelName), query);
      mongoFilter = Object.keys(mongoFilter).length > 0 ? { $and: [mongoFilter, searchFilter] } : searchFilter;
    }

    if (tabsBy && activeTab) {
      if (String(activeTab).toLowerCase() !== "all") {
        const orConds = [];
        const tabsPath = model?.schema?.path?.(tabsBy) || null;
        const tabsType = tabsPath ? tabsPath.instance : null;
        const nameField = `${tabsBy}Name`;
        const hasNameField = !!model?.schema?.path?.(nameField);
        const numVal = Number(activeTab);
        if (tabsType === "Number" && !Number.isNaN(numVal))
          orConds.push({ [tabsBy]: numVal });
        if (tabsType === "String") orConds.push({ [tabsBy]: activeTab });
        if (hasNameField) orConds.push({ [nameField]: activeTab });
        if (orConds.length) {
          const tabsFilter =
            orConds.length === 1 ? orConds[0] : { $or: orConds };
          if (Object.keys(mongoFilter).length > 0) {
            mongoFilter = { $and: [mongoFilter, tabsFilter] };
          } else {
            mongoFilter = tabsFilter;
          }
        }
      }
    }

    // ── Per-model field filters ──
    const filterConfigs = config.filters || [];
    mongoFilter = await applyFilterParams(req, filterConfigs, mongoFilter);
    const activeFilterCount = countActiveFilters(req, filterConfigs);

    // Overview hierarchy: ?view= and breadcrumbs (see the main handler)
    let overviewCrumbs = null;
    let activeView = null;
    try {
      const ov = await overviewEngine.resolveListView(req, aliasName);
      overviewCrumbs = ov.crumbs;
      activeView = ov.view;
      if (ov.filter) {
        mongoFilter = Object.keys(mongoFilter).length ? { $and: [mongoFilter, ov.filter] } : ov.filter;
      }
    } catch (err) {
      logger.warn(`[listController] overview view for ${aliasName} skipped: ${err.message}`);
    }
    res.locals = res.locals || {};
    res.locals.savedViewCtx = await savedViews.listContext(req, { list: aliasName, model: targetModelName }).catch(() => null);

    const listLayout = req.query.layout || config.layout || 'table';

    try {
      const totalCount = await model.countDocuments(mongoFilter);
      let tabs = [];
      if (tabsValues.length) {
        tabs = tabsValues.map((tv) => ({
          value: tv.value,
          label: tv.label || String(tv.value),
          isActive: String(tv.value) === String(activeTab),
        }));
      }
      const totalPages = Math.max(Math.ceil(totalCount / limit), 1);
      const skip = (page - 1) * limit;
      let items = await model
        .find(mongoFilter)
        .sort({ [sortField]: sortOrder })
        .skip(skip)
        .limit(limit)
        .lean();

      // Flatten nested data objects (e.g., when hcs-sync stores { number, data: {...}, syncedAt })
      if (config.flattenField) {
        const ff = config.flattenField;
        items = items.map((item) => {
          const nested = item[ff];
          if (nested && typeof nested === "object" && !Array.isArray(nested)) {
            const { [ff]: _, ...rest } = item;
            return { ...rest, ...nested };
          }
          return item;
        });
      }

      if (!items.length) {
        return res.render(path.join("tailwindcss", "partials", "listTable"), {
          title: config.title || pluralTitle(aliasName),
          headers: [],
          rows: [],
          basePath: config.basePath || aliasName,
          modelName: aliasName,
          linkField: config.linkField || "title",
          limit,
          page,
          totalPages,
          query,
          reqQuery: req.query,
          overviewCrumbs,
          activeView,
          model: aliasName,
          actions: config.actions || [],
          canCreate: !denyGuard(config, "c"),
          headerActions: config.headerActions || [],
          fieldLinks: config.fieldLinks || null,
          activeTab,
          tabsValues,
          tabsBy,
          tabs,
          listLayout,
          filters: filterConfigs,
          activeFilterCount,
          tabs,
          listLayout,
        });
      }

      const allHeaders = generateHeaders(items[0], config, aliasName);
      const headers = withChoiceLabels(savedViews.pickColumns(allHeaders, req.query.cols), model, targetModelName);
      if (res.locals?.savedViewCtx) res.locals.savedViewCtx.allColumns = allHeaders;
      const defaultHidden = ["_id", "__v"];
      const autoHideUnderscore = config.autoHideUnderscore !== false;
      const hidden = new Set([...(config.hideFields || []), ...(config.listOnlyHideFields || []), ...defaultHidden]);
      if (config.linkField) hidden.delete(config.linkField);
      const allowedKeys = new Set(headers.map((h) => h.key));
      for (const k of config.rowFields || []) allowedKeys.add(k);
      const transforms = config.fieldTransforms || {};
      const pendingLookups = {};

      items = items.map((row) => {
        const cleaned = {};
        for (const key of allowedKeys) cleaned[key] = row[key];
        if (autoHideUnderscore) {
          for (const k in cleaned) {
            if (k.startsWith("_") && !allowedKeys.has(k)) delete cleaned[k];
          }
        }
        if (row.uuid) cleaned.uuid = row.uuid;
        // A record with no uuid (an append-only log) is opened by its _id
        // (linkTo falls back to it); no column is added for it.
        else if (row._id) cleaned._id = row._id;
        for (const [field, tConf] of Object.entries(transforms)) {
          if (!allowedKeys.has(field)) continue;
          const v = row[field];
          const ensureBucket = () => {
            if (!pendingLookups[field])
              pendingLookups[field] = { keys: new Set(), originals: new Map() };
            return pendingLookups[field];
          };
          const addVal = (val) => {
            if (val === null || val === undefined) return;
            const key = String(val && val._id ? val._id : val);
            const bucket = ensureBucket();
            bucket.keys.add(key);
            if (!bucket.originals.has(key)) bucket.originals.set(key, val);
          };
          if (Array.isArray(v)) v.forEach(addVal);
          else addVal(v);
        }
        return cleaned;
      });

      const resolvedMaps = {};
      for (const [field, tConf] of Object.entries(transforms)) {
        try {
          const bucket = pendingLookups[field];
          if (!bucket || bucket.keys.size === 0) continue;
          const { keys, originals } = bucket;
          const fromModelName = tConf.fromModel;
          const matchFields = Array.isArray(tConf.matchField)
            ? tConf.matchField
            : [tConf.matchField || "_id"];
          const returnField = tConf.returnField || "name";
          const fromModel =
            (mdb.INTERNAL && mdb.INTERNAL[fromModelName]) ||
            (mdb.REST && mdb.REST[fromModelName]);
          if (!fromModel || typeof fromModel.find !== "function") continue;
          const values = Array.from(keys).map((k) => originals.get(k));
          const filter = buildLookupFilter(fromModel, matchFields, values);
          if (!filter) continue;
          const docs = await fromModel.find(filter).lean();
          const index = new Map();
          docs.forEach((d) => {
            matchFields.forEach((f) => {
              if (typeof d[f] !== "undefined" && d[f] !== null) {
                const k = String(d[f]);
                if (!index.has(k)) index.set(k, d);
              }
            });
          });
          resolvedMaps[field] = {
            index,
            returnField,
            linkTo: tConf.linkTo,
            matchFields,
          };
        } catch (e) {
          logger.warn &&
            logger.warn(
              `[listController] transform lookup failed for field '${field}': ${e.message}`,
            );
        }
      }

      items = items.map((row) => {
        if (!row) return row;
        const links = {};
        for (const [field, resolved] of Object.entries(resolvedMaps)) {
          if (!(field in row)) continue;
          const value = row[field];
          const { index, returnField, linkTo } = resolved;
          const resolveOne = (val) => {
            const key = String(val && val._id ? val._id : val);
            const matched = index.get(key);
            return matched
              ? matched[returnField]
              : typeof val === "string"
                ? val
                : "—";
          };
          if (Array.isArray(value)) {
            row[field] = value.map(resolveOne).filter(Boolean).join(", ");
          } else {
            const key = String(value && value._id ? value._id : value);
            const matched = index.get(key);
            row[field] = resolveOne(value);
            if (matched && typeof linkTo === "function") {
              try {
                links[field] = linkTo(matched);
              } catch (_) {}
            } else if (matched && typeof linkTo === "string") {
              links[field] = linkTo;
            }
          }
        }
        applyEmptyLabels(row, transforms);
          if (Object.keys(links).length) row.__links = links;
        return row;
      });

      const dynamicFieldLinks = (row) => {
        const fromConfig =
          typeof config.fieldLinks === "function"
            ? config.fieldLinks(row)
            : config.fieldLinks;
        const dynamic = row && row.__links ? row.__links : null;
        return { ...(fromConfig || {}), ...(dynamic || {}) };
      };

      res.render(path.join("tailwindcss", "partials", "listTable"), {
        title: config.title || pluralTitle(aliasName),
        headers,
        rows: items,
        basePath: config.basePath || aliasName,
        modelName: aliasName,
        linkField: config.linkField || "title",
        limit,
        page,
        totalPages,
        query,
        reqQuery: req.query,
        overviewCrumbs,
        activeView,
        model: aliasName,
        actions: config.actions || [],
        canCreate: !denyGuard(config, "c"),
        headerActions: config.headerActions || [],
        fieldLinks: dynamicFieldLinks,
        activeTab,
        tabsValues,
        tabsBy,
        tabs,
        listLayout,
        filters: filterConfigs,
        activeFilterCount,
      });
    } catch (err) {
      logger.error(`Error listing ${aliasName}:`, err);
      next(err);
    }
  };
}

export default listController;
export { generateHeaders };

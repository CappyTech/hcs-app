import registry from '../config/overviews/index.js';
import listControllerConfig from '../config/listControllerConfig.js';
import companyState from './companyConfigState.js';
import { fieldGuard } from '../config/customiseConfig.js';

/**
 * A list page's settings: the older listControllerConfig entry, with the
 * overview node's `list` definition (config/overviews, or Overview settings)
 * on top. The definition may set:
 *   columns  [{ field, label }]                   — read by listController.generateHeaders
 *   sort     { field: 1 | -1 }                    — the default order
 *   tabs     { by, values: [{ value, label }] }   — 'All' is added in front; false = no tabs
 *            (not null: in a stored change, null means "back to the default")
 *   filters  [{ field, label, type, options? }]   — type select | boolean | daterange | numberrange
 * Anything it leaves out still comes from listControllerConfig (links, layout,
 * search fields, header actions, department…).
 */

const ALL_TAB = { value: 'all', label: 'All' };

/** Apply a node's list definition to a listControllerConfig entry. */
/**
 * The company's names and hidden details (Customise mode) on a list: its
 * heading, column names, and columns for details it has hidden. Guarded
 * details (CIS, CDM, the accident book…) are never hidden.
 */
function withCompanyNames(config, listName) {
  const layer = listName ? companyState.modelLayer(listName) : null;
  if (!layer) return config;
  const out = { ...config };
  if (layer.many || layer.one) out.title = layer.many || `${layer.one}s`;
  const labels = { ...(config.labelOverrides || {}) };
  const hidden = new Set(config.hideFields || []);
  const companyLabels = {};
  const companyHidden = [];
  for (const [k, v] of Object.entries(layer.fields || {})) {
    if (v?.label) { labels[k] = v.label; companyLabels[k] = v.label; }
    if (v?.hidden && !fieldGuard(listName, k)) { hidden.add(k); companyHidden.push(k); }
  }
  out.labelOverrides = labels;
  out.hideFields = [...hidden];
  out.companyLabels = companyLabels;
  out.companyHidden = companyHidden;
  return out;
}

function withListControls(config = {}, listName) {
  const list = listName ? registry.getNodeForList(listName)?.list : null;
  if (!list) return withCompanyNames(config, listName);
  const out = withCompanyNames({ ...config }, listName);
  if (list.sort && typeof list.sort === 'object') {
    const [entry] = Object.entries(list.sort);
    if (entry) { out.sortField = entry[0]; out.sortOrder = entry[1]; }
  }
  if (list.tabs !== undefined && list.tabs !== null) {
    delete out.tabsDynamic;
    if (list.tabs) {
      out.tabsby = list.tabs.by;
      out.tabsValues = [ALL_TAB, ...(list.tabs.values || []).filter((v) => String(v.value).toLowerCase() !== 'all')];
    } else {
      delete out.tabsby;
      delete out.tabsValues;
    }
  }
  if (list.filters !== undefined) out.filters = list.filters || [];
  return out;
}

/** The effective settings for a list by name (model or alias). */
function listConfig(listName) {
  return withListControls(listControllerConfig[listName] || {}, listName);
}

function controlsOf(cfg) {
  const tabs = cfg.tabsby && !cfg.tabsDynamic
    ? { by: cfg.tabsby, values: (cfg.tabsValues || []).filter((v) => String(v.value).toLowerCase() !== 'all').map((v) => ({ value: v.value, label: v.label })) }
    : null;
  return {
    sort: { [cfg.sortField || 'createdAt']: cfg.sortOrder ?? -1 },
    tabs,
    dynamicTabs: !!cfg.tabsDynamic,
    filters: (cfg.filters || []).map((f) => ({ field: f.field, label: f.label, type: f.type, ...(f.options ? { options: f.options.map((o) => ({ value: o.value, label: o.label })) } : {}) })),
  };
}

/** What a list uses now (with any stored change), in definition form, for the editor. */
function currentControls(listName) { return controlsOf(listConfig(listName)); }

/** What a list would use without a definition: the listControllerConfig values. */
function baseControls(listName) { return controlsOf(listControllerConfig[listName] || {}); }

export default { withListControls, listConfig, currentControls, baseControls };
export { withListControls, listConfig, currentControls, baseControls };

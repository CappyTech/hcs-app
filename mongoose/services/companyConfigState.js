/**
 * The company setup in force, in memory: the merged layers (code < starter
 * pack < company) and a generation number that moves on every change, so
 * anything cached from the old setup (merged configs, field models, sections,
 * addresses) is rebuilt on its next use. No deploy, no restart.
 *
 * Kept apart from companyConfigService so the field model can read it without
 * importing the database layer.
 */
import { emptyLayer } from './companyConfigLayer.js';

let merged = emptyLayer();
let generation = 0;
// model → address words it has used before (any version), newest last.
let former = {};
const listeners = new Set();

export function setMerged(next) {
  merged = next || emptyLayer();
  generation += 1;
  for (const fn of listeners) {
    try { fn(merged, generation); } catch (_) { /* a listener must not stop the others */ }
  }
}

export const getMerged = () => merged;
export const formerPaths = (model) => former[model] || [];
/** Record the address words each model has used (set before setMerged). */
export function setFormerPaths(map) { former = map || {}; }
export const getGeneration = () => generation;
export const modelLayer = (model) => merged.models?.[model] || null;
export const navLabel = (slug) => merged.nav?.[slug] || null;

/** Run `fn(merged, generation)` after every change. Returns an unsubscribe. */
export function onChange(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

export default { setFormerPaths, formerPaths, setMerged, getMerged, getGeneration, modelLayer, navLabel, onChange };

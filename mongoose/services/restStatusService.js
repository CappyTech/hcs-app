/**
 * restStatusService — how a synced (REST) record's status reads and is found.
 *
 * A KashFlow project's Status may arrive as a number with the words beside it
 * in StatusName ({ Status: 1, StatusName: 'Active' }, as in hcs-sync's
 * docs/ProjectsRESTExample.json), or already as the words. Every place that
 * shows or filters a project's status goes through here: the record badge,
 * related-record tables, list cells, tabs and the Status filter.
 *
 * Read only: the app never rewrites a synced record (hcs-sync owns them).
 */

// KashFlow's project status numbers. 1 = Active is confirmed by the sample
// above; 0 and 2 follow KashFlow's classic API. StatusName, when present,
// always wins, so a wrong guess here only shows on a record without it.
export const PROJECT_STATUS_NUMBERS = Object.freeze({ 0: 'Completed', 1: 'Active', 2: 'Archived' });
export const PROJECT_STATUSES = Object.freeze(['Active', 'Completed', 'Archived']);

/** A project's status in words: StatusName, else the number's word, else as stored. */
export function projectStatusWord(p) {
  if (!p) return '';
  if (typeof p.StatusName === 'string' && p.StatusName.trim()) return p.StatusName.trim();
  const s = p.Status;
  if (s === undefined || s === null || s === '') return '';
  const n = typeof s === 'number' ? s : (/^\d+$/.test(String(s).trim()) ? Number(s) : null);
  if (n !== null && PROJECT_STATUS_NUMBERS[n]) return PROJECT_STATUS_NUMBERS[n];
  return String(s);
}

/** A project row with Status in words, for display (a copy: the row is untouched). */
export const withProjectStatus = (p) => (p ? { ...p, Status: projectStatusWord(p) } : p);

/**
 * The query for projects whose status reads `word`: stored as the words, in
 * StatusName, or as the number (stored as a number or as its text). The
 * schema types Status as a String, and Mongoose casts to it even inside
 * $expr, so { Status: 1 } becomes '1' and misses a stored number: compare
 * the stored value as text ($toString) instead, which matches both.
 */
export function projectStatusFilter(word, Model = null) {
  const w = String(word || '');
  const conds = [{ Status: w }];
  if (!Model || Model.schema?.path?.('StatusName')) conds.push({ StatusName: w });
  const n = Object.entries(PROJECT_STATUS_NUMBERS).find(([, v]) => v.toLowerCase() === w.toLowerCase())?.[0];
  if (n !== undefined) conds.push({ $expr: { $eq: [{ $toString: '$Status' }, String(n)] } });
  return { $or: conds };
}

// Invoices and purchases: KashFlow stores Unpaid, Paid and Overdue (there is
// no "Outstanding" status). "Unpaid" also finds part-paid records and the
// older word, so the tab shows everything still owed that isn't overdue.
export const UNPAID_STATUSES = Object.freeze(['Unpaid', 'PartPaid', 'Part Paid', 'Partially Paid', 'Outstanding']);

/** The query behind a money record's status tab or filter. */
export function moneyStatusFilter(word) {
  const w = String(word || '');
  return w === 'Unpaid' ? { Status: { $in: [...UNPAID_STATUSES] } } : { Status: w };
}

export default {
  PROJECT_STATUS_NUMBERS, PROJECT_STATUSES, projectStatusWord, withProjectStatus, projectStatusFilter,
  UNPAID_STATUSES, moneyStatusFilter,
};

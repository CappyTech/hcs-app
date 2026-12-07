/**
 * Shared view helpers for the RAMS and RAMS task record pages: the card types
 * in views/tailwindcss/healthSafety/rams/ each draw a part of the old RAMS page
 * and share these (a risk score's band and colour, dates, chips, classes).
 * Passed to the views as `ramsView` by the two models' readLocals.
 */
const ESC = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
const esc = (v) => String(v).replace(/[&<>"']/g, (c) => ESC[c]);

/** "05/12/2026", or a dash. */
export const fmt = (d) => (d ? new Date(d).toLocaleDateString('en-GB') : '—');

/** The text colour of a risk score's band. */
export const toneCls = (r) => (!r ? 'text-gray-500 dark:text-gray-400'
  : r.tone === 'green' ? 'text-green-700 dark:text-green-400'
    : r.tone === 'amber' ? 'text-amber-700 dark:text-amber-400'
      : r.tone === 'orange' ? 'text-orange-700 dark:text-orange-400'
        : 'text-red-700 dark:text-red-400');

/** "8 Medium", or "Not scored". */
export const band = (r) => (r ? `${r.value} ${r.label}` : 'Not scored');

/** Escaped chips (HTML) for a list of short values. */
export const chips = (vals) => (vals || []).map((v) => `<span class="text-[11px] px-2 py-0.5 rounded-full bg-slate-100 text-slate-700 border border-slate-200 dark:bg-slate-900/40 dark:text-slate-300 dark:border-slate-700">${esc(v)}</span>`).join(' ');

export const cls = Object.freeze({
  card: 'bg-white dark:bg-gray-900 border border-gray-200 dark:border-gray-700 rounded-2xl shadow-sm p-5',
  h2: 'font-semibold text-sm uppercase tracking-wide text-gray-500 dark:text-gray-400',
  btnPrimary: 'inline-flex items-center gap-1.5 rounded-lg bg-green-600 px-3 py-1.5 text-sm font-medium text-white hover:bg-green-700 transition shadow-sm',
  btnOutline: 'inline-flex items-center gap-1 px-3 py-1.5 rounded-lg border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-900 text-gray-700 dark:text-gray-300 hover:bg-gray-50 dark:hover:bg-gray-800 text-sm font-medium transition shadow-sm',
  input: 'text-sm border border-gray-300 dark:border-gray-600 rounded-lg px-3 py-2 bg-white dark:bg-gray-800 text-gray-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-green-500',
  tile: 'px-4 py-3 bg-gray-50 dark:bg-gray-800 rounded-xl',
  tileLabel: 'text-xs uppercase tracking-wide text-gray-500 dark:text-gray-400 mb-1',
});

export const ramsView = Object.freeze({ fmt, toneCls, band, chips, cls });
export default ramsView;

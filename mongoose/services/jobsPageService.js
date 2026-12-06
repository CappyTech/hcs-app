/**
 * Shapes the scheduler's status snapshot for /admin/jobs: jobs placed in
 * sections with plain-English titles, times and durations a person can read,
 * last results as labelled figures instead of raw JSON, and the jobs that
 * need looking at pulled out first. Pure: no database, no clock of its own.
 */
import { JOB_GROUPS, OTHER_GROUP, placeJob } from '../config/jobGroupsConfig.js';

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;

/** "every 5 min", "every 6 h", "daily", "weekly", "manual only". */
export function formatInterval(ms) {
  if (!ms) return 'Manual only';
  if (ms === DAY) return 'Daily';
  if (ms === 7 * DAY) return 'Weekly';
  if (ms < HOUR) return `Every ${Math.round(ms / MIN)} min`;
  if (ms < DAY || ms % DAY) return `Every ${Math.round(ms / HOUR)} h`;
  return `Every ${ms / DAY} days`;
}

/** "2 ms", "1.2 s", "12 s", "3 min 5 s". */
export function formatDuration(ms) {
  if (ms === null || ms === undefined) return null;
  if (ms < 1000) return `${ms} ms`;
  if (ms < 10_000) return `${(ms / 1000).toFixed(1)} s`;
  if (ms < MIN) return `${Math.round(ms / 1000)} s`;
  const m = Math.floor(ms / MIN);
  const s = Math.round((ms % MIN) / 1000);
  return s ? `${m} min ${s} s` : `${m} min`;
}

/** "just now", "4 min ago", "in 2 h", "3 days ago". */
export function formatRelative(date, now) {
  if (!date) return null;
  const diff = new Date(date).getTime() - now.getTime();
  const abs = Math.abs(diff);
  let text;
  if (abs < MIN) return diff < 0 ? 'just now' : 'in under a minute';
  if (abs < HOUR) text = `${Math.round(abs / MIN)} min`;
  else if (abs < DAY) text = `${Math.round(abs / HOUR)} h`;
  else { const d = Math.round(abs / DAY); text = `${d} day${d === 1 ? '' : 's'}`; }
  return diff < 0 ? `${text} ago` : `in ${text}`;
}

/** camelCase / snake_case key → "still unmatched". */
export function labelFor(key) {
  return String(key)
    .replace(/_/g, ' ')
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .toLowerCase();
}

function formatValue(v) {
  if (v === null || v === undefined) return { text: '—', notable: false };
  if (typeof v === 'number') return { text: v.toLocaleString('en-GB'), notable: v !== 0 };
  if (typeof v === 'boolean') return { text: v ? 'yes' : 'no', notable: false };
  if (Array.isArray(v)) return { text: v.length ? `${v.length}` : 'none', notable: v.length > 0 };
  if (typeof v === 'object') {
    const n = Object.keys(v).length;
    return { text: `${n} field${n === 1 ? '' : 's'}`, notable: false };
  }
  const s = String(v);
  return { text: s.length > 40 ? `${s.slice(0, 40)}…` : s, notable: false };
}

/**
 * A job's last result for display. The scheduler keeps objects (or a string,
 * cut at 500 characters, when the JSON was too long).
 * @returns {null | { text: string } | { pairs: {label,text,notable}[], raw: string }}
 */
export function describeResult(result) {
  if (result === null || result === undefined) return null;
  if (typeof result !== 'object' || Array.isArray(result)) {
    return { text: typeof result === 'string' ? result : JSON.stringify(result) };
  }
  const pairs = Object.entries(result).map(([k, v]) => ({ label: labelFor(k), ...formatValue(v) }));
  return { pairs, raw: JSON.stringify(result, null, 2) };
}

/** 'running' | 'error' | 'ok' | 'off' | 'never'. */
export function statusOf(job) {
  if (job.running) return 'running';
  if (job.lastOutcome === 'error') return 'error';
  if (job.lastOutcome === 'ok') return 'ok';
  if (job.lastOutcome === 'skipped') return 'off';
  return 'never';
}

/**
 * @param {object[]} statuses  jobScheduler.getStatus()
 * @param {Date} now
 */
export function buildJobsPage(statuses, now = new Date()) {
  const order = new Map();
  JOB_GROUPS.forEach((g, gi) => Object.keys(g.jobs).forEach((name, ji) => order.set(name, gi * 1000 + ji)));

  const jobs = statuses.map((j) => {
    const { group, title } = placeJob(j.name);
    return {
      ...j,
      title,
      group,
      status: statusOf(j),
      manual: !j.intervalMs,
      interval: formatInterval(j.intervalMs),
      duration: formatDuration(j.lastDurationMs),
      lastRunAgo: formatRelative(j.lastRunAt, now),
      nextRunIn: j.intervalMs && j.nextRunAt ? formatRelative(j.nextRunAt, now) : null,
      result: describeResult(j.lastResult),
      rank: order.has(j.name) ? order.get(j.name) : Number.MAX_SAFE_INTEGER,
    };
  }).sort((a, b) => a.rank - b.rank);

  const groups = [...JOB_GROUPS, OTHER_GROUP]
    .map((g) => ({ id: g.id, label: g.label, icon: g.icon, jobs: jobs.filter((j) => j.group.id === g.id) }))
    .filter((g) => g.jobs.length);
  for (const g of groups) g.problems = g.jobs.filter((j) => j.status === 'error').length;

  const count = (s) => jobs.filter((j) => j.status === s).length;
  return {
    groups,
    failing: jobs.filter((j) => j.status === 'error'),
    summary: {
      total: jobs.length,
      failing: count('error'),
      running: count('running'),
      off: count('off'),
      never: jobs.filter((j) => j.status === 'never' && !j.manual).length,
      manual: jobs.filter((j) => j.manual).length,
    },
  };
}

export default { buildJobsPage, describeResult, formatInterval, formatDuration, formatRelative, labelFor, statusOf };

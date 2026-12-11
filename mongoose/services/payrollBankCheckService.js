// Closed Staffology pay runs checked against the KashFlow bank.
//
// Wages are paid outside hcs-app and entered in KashFlow by hand: one bank
// line per pay run, on its payment date, for what the staff took home. This
// service works out the line each closed run should have and looks for it in
// the synced bank lines, so a run nobody has entered stands out.
//
// Read-only, and nothing is stored: every answer is worked out from the
// Staffology copy (STAFFOLOGY namespace) and REST.bankTransaction at the time
// of asking. Nothing is written to Staffology or KashFlow.
//
// The settle functions are pure (everything passed in) so they can be tested
// without a database; loadCheck does the reads.
import { formatInTimeZone } from 'date-fns-tz';
import mdb from './mongooseDatabaseService.js';
import { periodKey } from './payrollProviderService.js';
import { LIVE_BANK_LINE, bankLineKey } from './bankLinkService.js';

const TZ = 'Europe/London';
const DAY_MS = 86400000;

/** A missing or different line warns once the payment date is more than this many days ago. */
export const WARN_AFTER_DAYS = 3;
/** Warnings only cover runs paid within this many days. */
export const WARN_RANGE_DAYS = 90;
/** An exact-amount line counts from this many days before the payment date… */
export const CANDIDATE_BEFORE_DAYS = 3;
/** …to this many days after it. */
export const CANDIDATE_AFTER_DAYS = 7;
/** A wage line counts as this run's (parts, different amount) within this many days either side. */
export const NEAR_DAYS = 3;
/** A person left out and paid later counts up to this many days after the payment date. */
export const TOPUP_DAYS = 30;
/** A run with no payment date is taken as paid this many days after its end date. */
export const NO_PAYDATE_OFFSET_DAYS = 2;

const dayKey = (d) => (d ? formatInTimeZone(new Date(d), TZ, 'yyyy-MM-dd') : null);
const dayNumber = (key) => { const [y, m, d] = key.split('-').map(Number); return Math.round(Date.UTC(y, m - 1, d) / DAY_MS); };
const dayFromNumber = (n) => new Date(n * DAY_MS).toISOString().slice(0, 10);
const latest = (dates) => dates.filter(Boolean).map((d) => new Date(d)).sort((a, b) => b - a)[0] || null;

/** Pounds to whole pence. Money is only ever compared in pence. */
export function pence(n) {
  return Math.round(Number(n || 0) * 100);
}

/** What one person took home: take-home pay, or net less employee pension when it is absent. */
export function takeHomePence(entry) {
  const t = entry?.Totals || {};
  if (typeof t.TakeHomePay === 'number' && Number.isFinite(t.TakeHomePay)) return pence(t.TakeHomePay);
  return pence(t.NetPay) - pence(t.EmployeePension);
}

/** A bank line somebody described as wages. */
export function isWageLike(line) {
  return /wage/i.test(`${line?.Type || ''} ${line?.Comment || ''}`);
}

/**
 * Pay entries grouped into runs (tax year, pay period, period, ordinal), each
 * with the bank line it expects. Oldest pay day first.
 */
export function groupRuns(entries = []) {
  const groups = new Map();
  for (const e of entries) {
    const key = periodKey(e);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(e);
  }
  const runs = [];
  for (const [key, list] of groups) {
    const first = list[0];
    const PaymentDate = latest(list.map((e) => e.PaymentDate));
    const EndDate = latest(list.map((e) => e.EndDate));
    const StartDate = list.map((e) => e.StartDate).filter(Boolean).map((d) => new Date(d)).sort((a, b) => a - b)[0] || null;
    let payDay = dayKey(PaymentDate);
    if (!payDay && EndDate) payDay = dayFromNumber(dayNumber(dayKey(EndDate)) + NO_PAYDATE_OFFSET_DAYS);
    if (!payDay) continue; // no dates at all: nothing to check it against
    const people = list.map((e) => ({ name: e.EmployeeName || '', payrollCode: e.PayrollCode || '', takeHomePence: takeHomePence(e) }));
    runs.push({
      key,
      TaxYear: first.TaxYear,
      PayPeriod: first.PayPeriod,
      Period: first.Period,
      Ordinal: first.Ordinal || 1,
      StartDate,
      EndDate,
      PaymentDate,
      closed: list.every((e) => e.IsClosed === true),
      payDay,
      payDateKnown: Boolean(PaymentDate),
      expectedPence: people.reduce((s, p) => s + p.takeHomePence, 0),
      people,
    });
  }
  return runs.sort((a, b) => a.payDay.localeCompare(b.payDay) || a.key.localeCompare(b.key));
}

// ── Settling ─────────────────────────────────────────────────────────────────

/** Most wage lines near one pay day that the parts search will combine. */
const MAX_NEAR_LINES = 8;

/** Bank lines that could be a wage payment, in the shape the passes use. */
function usableLines(lines = []) {
  const out = [];
  const seen = new Set();
  for (const l of lines) {
    if (!l || l.deletedAt || l.EntityName !== 'banktransaction') continue;
    const amount = pence(l.PaidOut);
    const key = bankLineKey(l);
    const day = dayKey(l.Date);
    if (amount <= 0 || !key || !day || seen.has(key)) continue;
    seen.add(key);
    out.push({
      key, amount, dayNo: dayNumber(day), wageLike: isWageLike(l),
      ref: { accountId: l.AccountId, id: l.Id, day, paidOutPence: amount, text: l.Type || l.Comment || '' },
    });
  }
  return out;
}

/** Every non-empty subset of a short list, smallest first. */
function subsets(list) {
  const out = [];
  for (let mask = 1; mask < (1 << list.length); mask += 1) out.push(list.filter((_, i) => mask & (1 << i)));
  return out.sort((a, b) => a.length - b.length);
}

/**
 * Settle every closed pay run against the bank lines. One line is only ever
 * given to one run, so two weeks with the same total need a line each.
 *
 *  1. exact      a line for the expected amount near the pay day; where two
 *                runs want one line, the run paid closer to it gets it
 *  2. parts      wage lines around the pay day, plus at most one later line
 *                for exactly one person's pay, adding up to the amount
 *  3. different  a wage line around the pay day at another amount
 *  4. missing    none of those
 *
 * @param {object} p
 * @param {object[]} p.entries  pay run entries (lean)
 * @param {object[]} p.lines    bank lines (lean)
 * @param {Date} p.today
 * @returns {object[]} one result per closed run that expects a line, newest pay day first
 */
export function checkRuns({ entries = [], lines = [], today = new Date() } = {}) {
  const todayNo = dayNumber(dayKey(today));
  const runs = groupRuns(entries)
    .filter((r) => r.closed && r.expectedPence > 0)
    .map((r) => ({ run: r, payNo: dayNumber(r.payDay), result: null, took: [] }));
  const pool = usableLines(lines);
  const taken = new Set();
  const take = (state, result, picked) => {
    state.result = result;
    state.took = picked;
    for (const l of picked) taken.add(l.key);
  };
  const free = (l) => !taken.has(l.key);
  const due = runs.filter((s) => s.payNo < todayNo);
  for (const s of runs) if (s.payNo >= todayNo) s.result = 'not-due';

  // 1. Exact
  const pairs = [];
  for (const s of due) {
    for (const l of pool) {
      const off = l.dayNo - s.payNo;
      if (l.amount === s.run.expectedPence && off >= -CANDIDATE_BEFORE_DAYS && off <= CANDIDATE_AFTER_DAYS) pairs.push({ s, l, distance: Math.abs(off) });
    }
  }
  pairs.sort((a, b) => a.distance - b.distance || a.s.payNo - b.s.payNo || a.l.dayNo - b.l.dayNo || a.l.key.localeCompare(b.l.key));
  for (const { s, l } of pairs) if (!s.result && free(l)) take(s, 'found', [l]);

  const nearWage = (s) => pool
    .filter((l) => free(l) && l.wageLike && Math.abs(l.dayNo - s.payNo) <= NEAR_DAYS)
    .sort((a, b) => Math.abs(a.dayNo - s.payNo) - Math.abs(b.dayNo - s.payNo) || a.key.localeCompare(b.key));

  // 2. Parts
  for (const s of due) {
    if (s.result) continue;
    const near = nearWage(s).slice(0, MAX_NEAR_LINES);
    if (!near.length) continue;
    const pays = new Set(s.run.people.map((p) => p.takeHomePence).filter((n) => n > 0));
    const topUps = pool.filter((l) => free(l) && !near.includes(l) && pays.has(l.amount) && l.dayNo >= s.payNo && l.dayNo <= s.payNo + TOPUP_DAYS);
    const sum = (list) => list.reduce((n, l) => n + l.amount, 0);
    let picked = null;
    for (const set of subsets(near)) {
      const total = sum(set);
      if (set.length > 1 && total === s.run.expectedPence) { picked = set; break; }
      const topUp = topUps.find((l) => total + l.amount === s.run.expectedPence);
      if (topUp) { picked = [...set, topUp]; break; }
    }
    if (picked) take(s, 'found-split', picked);
  }

  // 3. Different, 4. Missing
  for (const s of due) {
    if (s.result) continue;
    const [closest] = nearWage(s);
    if (closest) take(s, 'different', [closest]);
    else s.result = 'missing';
  }

  return runs
    .map((s) => {
      const differencePence = s.result === 'different' ? s.run.expectedPence - s.took[0].amount : null;
      const fits = differencePence > 0 ? s.run.people.filter((p) => p.takeHomePence === differencePence) : [];
      const daysSincePay = todayNo - s.payNo;
      return {
        ...s.run,
        result: s.result,
        lines: s.took.map((l) => l.ref).sort((a, b) => a.day.localeCompare(b.day)),
        differencePence,
        shortBy: fits.length === 1 && fits[0].name ? fits[0].name : null,
        daysSincePay,
        warns: (s.result === 'missing' || s.result === 'different') && daysSincePay > WARN_AFTER_DAYS,
      };
    })
    .reverse();
}

/** The results worth a warning: missing or different, paid in the last 90 days. Oldest first. */
export function pickWarnings(results = []) {
  return results.filter((r) => r.warns && r.daysSincePay <= WARN_RANGE_DAYS).sort((a, b) => a.payDay.localeCompare(b.payDay));
}

// ── Reads ────────────────────────────────────────────────────────────────────

/** Runs paid within this many days of a tax year's start are settled with both years. */
const EDGE_DAYS = CANDIDATE_BEFORE_DAYS + CANDIDATE_AFTER_DAYS + 1;
const ENTRY_FIELDS = 'TaxYear PayPeriod Period Ordinal StartDate EndDate PaymentDate IsClosed PayrollCode EmployeeName Totals';
const LINE_FIELDS = 'AccountId Id Date Type Comment PaidOut EntityName';

/**
 * The check for one tax year. Runs paid in the last 90 days, and those paid
 * just either side of the year, are always read with it, so the warnings and
 * a page showing any year agree on which run owns a line, also across 6 April.
 * The results therefore include a few runs of the neighbouring years.
 *
 * @returns {Promise<{ results: object[], byKey: object, warnings: object[] } | null>}
 *          null when the Staffology copy or the bank lines are not connected
 */
export async function loadCheck({ taxYear, now = new Date(), db = mdb } = {}) {
  const Entry = db.STAFFOLOGY?.payrollpayrunentry || null;
  const BankTransaction = db.REST?.bankTransaction || null;
  if (!Entry || !BankTransaction) return null;

  const since = new Date(now.getTime() - (WARN_RANGE_DAYS + 1) * DAY_MS);
  // The runs paid just either side of the tax year are read too: the last run
  // of one year and the first of the next can want the same bank line.
  const edge = (year) => {
    const start = Date.UTC(year, 3, 6);
    return { PaymentDate: { $gte: new Date(start - EDGE_DAYS * DAY_MS), $lte: new Date(start + EDGE_DAYS * DAY_MS) } };
  };
  const year = Number(taxYear);
  const entries = await Entry.find({ $or: [{ TaxYear: year }, { PaymentDate: { $gte: since } }, edge(year), edge(year + 1)] })
    .select(ENTRY_FIELDS).lean();
  const runs = groupRuns(entries);
  if (!runs.length) return { results: [], byKey: {}, warnings: [] };

  // A day's slack either side: stored dates are London midnights held in UTC.
  const first = dayNumber(runs[0].payDay) - CANDIDATE_BEFORE_DAYS - 1;
  const last = dayNumber(runs[runs.length - 1].payDay) + TOPUP_DAYS + 2;
  const lines = await BankTransaction.find({
    ...LIVE_BANK_LINE,
    EntityName: 'banktransaction',
    PaidOut: { $gt: 0 },
    Date: { $gte: new Date(first * DAY_MS), $lte: new Date(last * DAY_MS) },
  }).select(LINE_FIELDS).lean();

  const results = checkRuns({ entries, lines, today: now });
  return {
    results,
    byKey: Object.fromEntries(results.map((r) => [r.key, r])),
    warnings: pickWarnings(results),
  };
}

export default {
  WARN_AFTER_DAYS,
  WARN_RANGE_DAYS,
  CANDIDATE_BEFORE_DAYS,
  CANDIDATE_AFTER_DAYS,
  NEAR_DAYS,
  TOPUP_DAYS,
  NO_PAYDATE_OFFSET_DAYS,
  pence,
  takeHomePence,
  isWageLike,
  groupRuns,
  checkRuns,
  pickWarnings,
  loadCheck,
};

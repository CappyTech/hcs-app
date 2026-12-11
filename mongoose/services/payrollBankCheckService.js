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

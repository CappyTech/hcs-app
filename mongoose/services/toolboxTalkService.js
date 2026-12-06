import mongoose from 'mongoose';
import mdb from './mongooseDatabaseService.js';
import { STARTER_TALKS } from '../config/toolboxTalkStartersConfig.js';

/**
 * Toolbox talks (RAMS PR 11): which talk to give on a site, and the record
 * of one given.
 *
 * A published talk is suggested on a site when words it lists (matchWords)
 * appear in the site's approved RAMS, or it is in season (months). A talk
 * given on the site in the last RECENT_DAYS days drops to the bottom, so the
 * suggestions move on. With nothing matching, the talk given longest ago (or
 * never) comes first, so there is always one to give.
 *
 * The suggestion and form functions are pure, for the tests; the database is
 * read by the controller and by the site day card (siteDayService).
 */

export const RECENT_DAYS = 28;
// The site day card asks for a talk when none was given in this many days.
export const TALK_EVERY_DAYS = 7;
const DAY_MS = 24 * 60 * 60 * 1000;
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const ukDate = (d) => new Date(d).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'Europe/London' });
const escape = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Every bit of text in the approved RAMS on a site, lower case: what talks match against. */
export function ramsText(ramsList = []) {
  const out = [];
  const walk = (v, depth) => {
    if (v == null || depth > 4) return;
    if (typeof v === 'string') out.push(v);
    else if (Array.isArray(v)) v.forEach((x) => walk(x, depth + 1));
    else if (typeof v === 'object' && !(v instanceof Date) && !(v instanceof mongoose.Types.ObjectId) && !Buffer.isBuffer(v)) Object.values(v).forEach((x) => walk(x, depth + 1));
  };
  for (const r of ramsList) {
    walk([r.title, r.scope, r.hazards, r.plantOther, r.linkedAssessments, r.tasks, r.hazardRows, r.plant], 0);
  }
  return out.join(' \n ').toLowerCase();
}

/** The talk's words found in the text (a word matches at the start of a word: "excavat" finds "excavation"). */
export function matchedWords(talk, text) {
  if (!text) return [];
  return (talk.matchWords || []).filter((w) => w && new RegExp(`(^|[^a-z0-9])${escape(String(w).toLowerCase())}`).test(text));
}

/**
 * The published talks for a site, best first, each with why.
 * @param {Object} p
 * @param {Array}  p.talks     talks (only Published are used)
 * @param {string} p.text      ramsText of the site's approved RAMS
 * @param {Array}  p.records   talks given on the site: [{ talkId, date }]
 * @param {Date}   p.today
 * @returns {Array} [{ talk, reasons: [String], matched, inSeason, lastGiven, recent, score }]
 */
export function suggestTalks({ talks = [], text = '', records = [], today = new Date() }) {
  const month = Number(new Intl.DateTimeFormat('en-GB', { month: 'numeric', timeZone: 'Europe/London' }).format(today));
  const last = new Map();
  for (const r of records) {
    const k = String(r.talkId);
    if (!last.has(k) || new Date(r.date) > last.get(k)) last.set(k, new Date(r.date));
  }
  return talks
    .filter((t) => t.status === 'Published')
    .map((talk) => {
      const matched = matchedWords(talk, text);
      const inSeason = (talk.months || []).length > 0 && talk.months.includes(month);
      const lastGiven = last.get(String(talk._id)) || null;
      const recent = !!lastGiven && today - lastGiven < RECENT_DAYS * DAY_MS;
      const reasons = [];
      if (matched.length) reasons.push(`The RAMS here mention ${matched.slice(0, 3).join(', ')}`);
      if (inSeason) reasons.push(`In season for ${MONTHS[month - 1]}`);
      reasons.push(lastGiven ? `Last given here ${ukDate(lastGiven)}` : 'Not given here yet');
      const score = (recent ? -100 : 0) + (inSeason ? 3 : 0) + Math.min(matched.length, 3) * 2;
      return { talk, reasons, matched, inSeason, lastGiven, recent, score };
    })
    .sort((a, b) => b.score - a.score
      || (a.lastGiven ? a.lastGiven.getTime() : 0) - (b.lastGiven ? b.lastGiven.getTime() : 0)
      || a.talk.title.localeCompare(b.talk.title));
}

/** Whether a site needs a talk: none given there in the last TALK_EVERY_DAYS days. */
export function talkDue(records = [], today = new Date()) {
  const newest = records.reduce((m, r) => (new Date(r.date) > m ? new Date(r.date) : m), new Date(0));
  return today - newest >= TALK_EVERY_DAYS * DAY_MS ? { lastGiven: newest.getTime() ? newest : null } : null;
}

const clean = (s, max) => (typeof s === 'string' ? s.replace(/\s+/g, ' ').trim().slice(0, max) : '');
const lines = (s, max, count) => String(typeof s === 'string' ? s : '')
  .split(/\r?\n|,/)
  .map((x) => clean(x, max))
  .filter(Boolean)
  .slice(0, count);

/** The library form's fields, or { error }. */
export function parseTalkForm(body = {}) {
  const title = clean(body.title, 160);
  if (!title) return { error: 'Give the talk a title.' };
  const months = [...new Set([].concat(body.months ?? []).map(Number).filter((m) => Number.isInteger(m) && m >= 1 && m <= 12))].sort((a, b) => a - b);
  return {
    fields: {
      title,
      summary: clean(body.summary, 300),
      contentHtml: typeof body.contentHtml === 'string' ? body.contentHtml : '',
      keyPoints: String(body.keyPoints || '').split(/\r?\n/).map((x) => clean(x, 200)).filter(Boolean).slice(0, 10),
      matchWords: [...new Set(lines(body.matchWords, 40, 30).map((w) => w.toLowerCase()))],
      months,
    },
  };
}

/** Whether saving these fields changes what is read out (a new version once published). */
export function textChanged(talk, fields) {
  const same = (a, b) => JSON.stringify(a || []) === JSON.stringify(b || []);
  return talk.title !== fields.title || (talk.summary || '') !== fields.summary
    || (talk.contentHtml || '') !== fields.contentHtml || !same(talk.keyPoints, fields.keyPoints);
}

/**
 * Who attended, from the give form, or { error }.
 * `people` are the people planned on the site that day: [{ value: 'e:<id>'|'s:<id>', label }].
 * Ticked values must be among them. A firm's operatives are named one per
 * row (operativeFirm/operativeName), and a named operative brings the firm in.
 */
export function parseAttendees(body = {}, people = []) {
  const byValue = new Map(people.map((p) => [p.value, p]));
  const attendees = new Map();
  const strings = (v) => [].concat(v ?? []).map((x) => (typeof x === 'string' ? x : ''));
  for (const value of [...new Set(strings(body.people).filter(Boolean))]) {
    const p = byValue.get(value);
    if (!p) return { error: "Someone ticked isn't planned on this site that day." };
    const [kind, id] = value.split(':');
    attendees.set(value, kind === 'e'
      ? { employeeId: id, name: p.label }
      : { subcontractorId: id, name: p.label, operatives: [] });
  }
  const firms = strings(body.operativeFirm);
  const names = strings(body.operativeName).map((n) => clean(n, 120));
  for (let i = 0; i < Math.max(firms.length, names.length); i++) {
    const firm = firms[i] || '';
    const name = names[i] || '';
    if (!name && !firm) continue;
    if (!name) return { error: 'Give the name of each operative.' };
    const p = byValue.get(firm);
    if (!p || !firm.startsWith('s:')) return { error: `Choose the subcontractor ${name} works for.` };
    if (!attendees.has(firm)) attendees.set(firm, { subcontractorId: firm.slice(2), name: p.label, operatives: [] });
    const a = attendees.get(firm);
    if (!a.operatives.some((o) => o.toLowerCase() === name.toLowerCase())) a.operatives.push(name);
  }
  if (!attendees.size) return { error: 'Tick who attended.' };
  return { attendees: [...attendees.values()] };
}

/**
 * Add the starter talks as Drafts, once each (by starterKey).
 * @returns {Promise<number>} how many were added
 */
export async function addStarters(user, db = mdb) {
  const have = new Set((await db.INTERNAL.toolboxTalk.find({ starterKey: { $in: STARTER_TALKS.map((s) => s.starterKey) } }).select('starterKey').lean()).map((t) => t.starterKey));
  const docs = STARTER_TALKS.filter((s) => !have.has(s.starterKey))
    .map((s) => ({ ...s, status: 'Draft', createdBy: user?._id || null, updatedBy: user?._id || null }));
  // Two clicks at once both see the same gap; the starterKey unique index
  // decides, and losing that race is not an error.
  let added = 0;
  for (const d of docs) {
    try {
      await new db.INTERNAL.toolboxTalk(d).save();
      added++;
    } catch (err) {
      if (err?.code !== 11000) throw err;
    }
  }
  return added;
}

export default { RECENT_DAYS, TALK_EVERY_DAYS, ramsText, matchedWords, suggestTalks, talkDue, parseTalkForm, textChanged, parseAttendees, addStarters };

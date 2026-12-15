import { describe, it, beforeEach, afterEach, before, after, mock } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import ejs from 'ejs';
import mongoose from 'mongoose';

/*
 * The Job Register lifecycle hooks doing their work: a quote added is created
 * in KashFlow, a won job gets its KashFlow project with its quotes put on it.
 * KashFlow is never called: kfSession's withKfAuth and kfAxios.get/post/put
 * are fakes, hcs-sync's pull is a fake, the register is an in-memory
 * stand-in on mdb.INTERNAL and the synced records one on mdb.REST. Then
 * the OneDrive folders on the same events, with the folder service faked.
 */
import kfSession from '../services/kashflowSessionService.js';
import mdb from '../mongoose/services/mongooseDatabaseService.js';
import hcsSyncService from '../mongoose/services/hcsSyncService.js';
import kf, { quoteUpdatePayload, autoQuoteSkip, createdNotice } from '../mongoose/services/jobRegisterKashflowService.js';
import lifecycle, { stageHooks } from '../mongoose/services/jobRegisterLifecycleService.js';
import jobRegister, { matchJob, stageOf, jobValues, STAGE_LABELS, QUOTE_STATUSES, QUOTE_STATUS_LABELS } from '../mongoose/services/jobRegisterService.js';
import oneDrive from '../services/oneDriveFolderService.js';
import jobSite from '../mongoose/services/jobSiteService.js';
import ctrl from '../mongoose/controllers/jobRegisterController.js';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const d = (s) => new Date(`${s}T12:00:00Z`);
const AUTO = 'JOB_REGISTER_KASHFLOW_AUTO';

// Made-up jobs: no real clients, sites or numbers
const QID = new mongoose.Types.ObjectId();
const Q2 = new mongoose.Types.ObjectId();
const LOST = new mongoose.Types.ObjectId();
const enquiry = () => ({
  uuid: 'enq', site: '1 Test Street, Testtown', customerCode: 'CUST01', client: 'Test Client Ltd', description: 'Fencing', clientRef: 'PO-1',
  quotes: [{ _id: QID, number: 900101, date: d('2026-11-02'), value: 1250, status: 'quoted' }],
});
const won = () => ({
  uuid: 'won', projectNumber: 800201, jobDate: d('2026-11-10'), site: '2 Sample Road', customerCode: 'CUST02', client: 'Sample Homes', description: 'Paving',
  quotes: [
    { _id: QID, number: 900102, value: 600, status: 'won', sentAt: d('2026-11-01') },
    { _id: Q2, number: 900103, value: 200, status: 'quoted' },
    { _id: LOST, number: 900104, value: 50, status: 'lost', sentAt: d('2026-11-01') },
  ],
});

/** A deep copy that keeps ObjectIds and Dates. */
const copy = (v) => {
  if (Array.isArray(v)) return v.map(copy);
  if (v && typeof v === 'object' && v.constructor === Object) return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, copy(x)]));
  return v;
};

/** Enough of the register collection for the creates: findOne, the claim, positional $set/$unset. */
function fakeRegister(rows) {
  const byUuid = (uuid) => rows.find((r) => r.uuid === uuid) || null;
  const lean = (v) => ({ lean: async () => (v ? copy(v) : null) });
  const free = (sent, sending, stale) => sent == null && (sending == null || sending < stale);
  const at = (r, filter, path) => {
    const m = path.match(/^quotes\.\$\.(\w+)$/);
    if (!m) return [r, path];
    const id = filter['quotes._id'] ?? filter.quotes?.$elemMatch?._id;
    return [r.quotes.find((q) => String(q._id) === String(id)), m[1]];
  };
  return {
    findOne: ({ uuid }) => lean(byUuid(uuid)),
    // Only the filter linkAllFolders uses: { oneDriveFolderId: { $in: [...] } }
    find: (filter = {}) => {
      const allowed = filter.oneDriveFolderId?.$in;
      return { lean: async () => copy(rows.filter((r) => !allowed || allowed.includes(r.oneDriveFolderId ?? null))) };
    },
    findOneAndUpdate: (filter, update) => {
      const r = byUuid(filter.uuid);
      let ok = false;
      if (r && filter.quotes?.$elemMatch) {
        const em = filter.quotes.$elemMatch;
        const q = r.quotes.find((x) => String(x._id) === String(em._id));
        ok = !!q && free(q.sentAt, q.sendingAt, em.$or[1].sendingAt.$lt);
      } else if (r) {
        ok = free(r.projectSentAt, r.projectSendingAt, filter.$or[1].projectSendingAt.$lt);
      }
      if (ok) for (const [k, v] of Object.entries(update.$set)) { const [o, f] = at(r, filter, k); o[f] = v; }
      return lean(ok ? r : null);
    },
    updateOne: async (filter, update) => {
      const r = byUuid(filter.uuid);
      for (const [k, v] of Object.entries(update.$set || {})) { const [o, f] = at(r, filter, k); o[f] = v; }
      for (const k of Object.keys(update.$unset || {})) { const [o, f] = at(r, filter, k); delete o[f]; }
      return { matchedCount: 1, modifiedCount: 1 };
    },
  };
}

/** Synced records: the quote and project numbers hcs-sync has, and the nominals. */
function fakeRest({ quotes = [], projects = [], nominal = 4000 } = {}) {
  const has = (list) => ({ findOne: ({ Number: n }) => ({ select: () => ({ lean: async () => (list.includes(n) ? { _id: n } : null) }) }) });
  return {
    quote: { ...has(quotes), aggregate: async () => (nominal != null ? [{ _id: nominal, n: 3 }] : []) },
    project: has(projects),
    nominal: { find: () => ({ select: () => ({ sort: () => ({ lean: async () => (nominal != null ? [{ Code: nominal, Name: 'Sales' }] : []) }) }) }) },
  };
}

/** Fake KashFlow: `existing` is what GET finds by 'quotes/n' / 'projects/n'; POST and PUT record what was sent. */
function fakeKashflow({ existing = {}, created = null, postError = null, putError = null } = {}) {
  const calls = { posts: [], puts: [] };
  kfSession.withKfAuth = async (fn) => fn('test-token');
  kfSession.kfAxios.get = mock.fn(async (url) => {
    const m = String(url).match(/\/(quotes|projects)\/(\d+)$/);
    const hit = m && existing[`${m[1]}/${m[2]}`];
    if (hit) return { data: copy(hit) };
    throw Object.assign(new Error('Not found'), { response: { status: 404 } });
  });
  kfSession.kfAxios.post = mock.fn(async (url, payload) => {
    calls.posts.push({ url, payload });
    if (postError) throw postError;
    return { status: 201, data: created ?? { Number: payload.Number } };
  });
  kfSession.kfAxios.put = mock.fn(async (url, payload) => {
    calls.puts.push({ url, payload });
    if (putError) throw putError;
    const m = String(url).match(/\/quotes\/(\d+)$/);
    if (m && existing[`quotes/${m[1]}`]) existing[`quotes/${m[1]}`].ProjectNumber = payload.ProjectNumber;
    return { status: 200, data: payload };
  });
  return calls;
}

const kfFail = (msg) => Object.assign(new Error('400'), { response: { status: 400, data: { Message: msg } } });

let saved;
before(() => {
  saved = {
    INTERNAL: mdb.INTERNAL, REST: mdb.REST, withKfAuth: kfSession.withKfAuth,
    get: kfSession.kfAxios.get, post: kfSession.kfAxios.post, put: kfSession.kfAxios.put,
    pull: hcsSyncService.pullEntity, auto: process.env[AUTO],
    ensureSite: jobSite.ensureSite, completeSite: jobSite.completeSite,
  };
  // The site steps have their own tests (jobSite.test.js); here they say nothing
  jobSite.ensureSite = async () => [];
  jobSite.completeSite = async () => [];
});
after(() => {
  mdb.INTERNAL = saved.INTERNAL;
  mdb.REST = saved.REST;
  kfSession.withKfAuth = saved.withKfAuth;
  Object.assign(kfSession.kfAxios, { get: saved.get, post: saved.post, put: saved.put });
  hcsSyncService.pullEntity = saved.pull;
  Object.assign(jobSite, { ensureSite: saved.ensureSite, completeSite: saved.completeSite });
  if (saved.auto === undefined) delete process.env[AUTO]; else process.env[AUTO] = saved.auto;
});

let rows;
let pulls;
const job = (uuid) => rows.find((r) => r.uuid === uuid);
function setup({ rest = {}, on = true } = {}) {
  rows = [enquiry(), won()];
  mdb.INTERNAL = { ...(mdb.INTERNAL || {}), jobRegister: fakeRegister(rows) };
  mdb.REST = { ...(mdb.REST || {}), ...fakeRest(rest) };
  pulls = [];
  hcsSyncService.pullEntity = async (kind, n) => { pulls.push(`${kind}/${n}`); return { ok: true }; };
  if (on) process.env[AUTO] = 'true'; else delete process.env[AUTO];
}

// ── Pure helpers ────────────────────────────────────────────────────────

describe('Automatic KashFlow: helpers', () => {
  it('is off unless switched on', () => {
    delete process.env[AUTO];
    assert.equal(kf.autoEnabled(), false);
    process.env[AUTO] = 'false';
    assert.equal(kf.autoEnabled(), false);
    process.env[AUTO] = 'true';
    assert.equal(kf.autoEnabled(), true);
  });

  it('says why a quote is not created automatically', () => {
    const j = enquiry();
    const q = j.quotes[0];
    assert.equal(autoQuoteSkip(j, q), null);
    assert.match(autoQuoteSkip({ ...j, customerCode: '' }, q), /no KashFlow customer/);
    assert.match(autoQuoteSkip(j, { ...q, sentAt: new Date() }), /already created/);
    assert.match(autoQuoteSkip(j, { ...q, number: undefined }), /no number/);
    assert.match(autoQuoteSkip(j, { ...q, status: 'lost' }), /lost/);
    assert.match(autoQuoteSkip(j, { ...q, value: undefined }), /no value/);
    assert.match(autoQuoteSkip({ ...j, cancelled: true }, q), /cancelled/);
    assert.match(autoQuoteSkip(null, q), /no longer exists/);
  });

  it('PUTs a quote back whole, request fields only, with the project number', () => {
    const body = quoteUpdatePayload({
      Number: 900102, Date: '2026-11-01T00:00:00', CustomerCode: 'CUST02', CustomerName: 'Sample Homes', CustomerReference: 'PO-9',
      NetAmount: 600, GrossAmount: 720, Permalink: 'x', ProjectNumber: null, Currency: { Code: 'GBP', ExchangeRate: 1, Symbol: '£' },
      LineItems: [{ Number: 1, Description: 'Paving', Quantity: 1, Rate: 600, VATLevel: 20, VATAmount: 120, NominalCode: 4000, ProductName: 'n/a' }],
      Addresses: [{ Line1: '1 Road', PostCode: 'AB1 2CD', CountryName: 'UK' }],
    }, 800201);
    assert.deepEqual(body, {
      Number: 900102, Date: '2026-11-01T00:00:00', CustomerCode: 'CUST02', CustomerReference: 'PO-9',
      Currency: { Code: 'GBP', ExchangeRate: 1 },
      LineItems: [{ Number: 1, Description: 'Paving', Quantity: 1, Rate: 600, VATLevel: 20, VATAmount: 120, NominalCode: 4000 }],
      Addresses: [{ Line1: '1 Road', PostCode: 'AB1 2CD' }],
      ProjectNumber: 800201,
    });
  });

  it('a won job first getting its project number calls onJobWon again', () => {
    const wonNoNumber = { won: true, quotes: [{ number: 1, status: 'won' }] };
    assert.deepEqual(stageHooks(wonNoNumber, { ...wonNoNumber, projectNumber: 2 }), ['onJobWon']);
    assert.deepEqual(stageHooks(wonNoNumber, { ...wonNoNumber, projectNumber: 2, completed: true }), ['onJobWon', 'onJobCompleted']);
    assert.deepEqual(stageHooks({ ...wonNoNumber, projectNumber: 2 }, { ...wonNoNumber, projectNumber: 3 }), ['onFolderChange'], 'a changed number is not a new win, but renames the folder');
  });

  it('words a create the same for the buttons and the automatic create', () => {
    assert.deepEqual(createdNotice('Quote', { number: 5, rowNumber: 5, picked: false }), { type: 'success', text: 'Quote 5 created in KashFlow.' });
    assert.equal(createdNotice('Project', { number: 6, rowNumber: 5, picked: true, rowNotUpdated: true }).type, 'error');
  });
});

// ── A quote added ───────────────────────────────────────────────────────

describe('Automatic KashFlow: a quote added', () => {
  beforeEach(() => setup());

  it('creates the quote in KashFlow with the Create quote defaults', async () => {
    const calls = fakeKashflow();
    const r = await kf.autoCreateQuote(job('enq'), job('enq').quotes[0]);
    assert.equal(calls.posts.length, 1);
    assert.match(calls.posts[0].url, /\/quotes$/);
    assert.deepEqual(calls.posts[0].payload, {
      Date: '2026-11-02', CustomerCode: 'CUST01', Number: 900101, CustomerReference: 'PO-1',
      LineItems: [{ Description: 'Fencing — 1 Test Street, Testtown', Quantity: 1, Rate: 1250, VATLevel: 20, VATAmount: 250, NominalCode: 4000 }],
    });
    assert.deepEqual(r.notices, [{ type: 'success', text: 'Quote 900101 created in KashFlow.' }]);
    assert.ok(job('enq').quotes[0].sentAt instanceof Date);
    assert.deepEqual(pulls, ['quote/900101']);
  });

  it("puts a variation on the job's project only when the project is in KashFlow", async () => {
    let calls = fakeKashflow();
    await kf.autoCreateQuote(job('won'), job('won').quotes[1]);
    assert.equal('ProjectNumber' in calls.posts[0].payload, false, 'project not in KashFlow yet');

    setup({ rest: { projects: [800201] } });
    calls = fakeKashflow();
    await kf.autoCreateQuote(job('won'), job('won').quotes[1]);
    assert.equal(calls.posts[0].payload.ProjectNumber, 800201);
  });

  it('skips, calling nothing, when switched off, already in KashFlow, or the quote has nothing to create', async () => {
    const calls = fakeKashflow();
    setup({ on: false });
    assert.deepEqual(await kf.autoCreateQuote(job('enq'), job('enq').quotes[0]), { notices: [], skipped: 'switched off' });

    setup({ rest: { quotes: [900101] } });
    assert.match((await kf.autoCreateQuote(job('enq'), job('enq').quotes[0])).skipped, /already in KashFlow/);

    setup();
    job('enq').customerCode = '';
    assert.match((await kf.autoCreateQuote(job('enq'), job('enq').quotes[0])).skipped, /no KashFlow customer/);
    assert.match((await kf.autoCreateQuote(job('won'), job('won').quotes[0])).skipped, /already created/);
    job('won').quotes[1].value = undefined;
    const r = await kf.autoCreateQuote(job('won'), job('won').quotes[1]);
    assert.match(r.skipped, /no value/);
    assert.deepEqual(r.notices, []);
    assert.equal(calls.posts.length, 0);
    assert.equal(kfSession.kfAxios.get.mock.callCount(), 0);
  });

  it("skips quietly when this client's quote is already in KashFlow under the number", async () => {
    const calls = fakeKashflow({ existing: { 'quotes/900101': { Number: 900101, CustomerCode: 'CUST01' } } });
    const r = await kf.autoCreateQuote(job('enq'), job('enq').quotes[0]);
    assert.deepEqual(r.notices, []);
    assert.match(r.skipped, /already in KashFlow/);
    assert.equal(calls.posts.length, 0);
  });

  it("says what didn't happen and why when KashFlow refuses, without throwing", async () => {
    fakeKashflow({ postError: kfFail('Invalid customer') });
    const r = await kf.autoCreateQuote(job('enq'), job('enq').quotes[0]);
    assert.deepEqual(r.notices, [{ type: 'error', text: 'Quote 900101 was saved but not created in KashFlow: Invalid customer. Use Create quote to try again.' }]);
    assert.equal(job('enq').quotes[0].sentAt, undefined, 'the Create quote button is still offered');
    assert.equal(job('enq').quotes[0].sendingAt, undefined);
  });

  it('asks for Create quote when there is no usual nominal', async () => {
    setup({ rest: { nominal: null } });
    const calls = fakeKashflow();
    const r = await kf.autoCreateQuote(job('enq'), job('enq').quotes[0]);
    assert.match(r.notices[0].text, /no usual sales nominal/);
    assert.equal(calls.posts.length, 0);
  });

  it('never throws, even when the register itself fails', async () => {
    mdb.INTERNAL.jobRegister = { findOne: () => ({ lean: async () => { throw new Error('db down'); } }) };
    const r = await kf.autoCreateQuote(job('enq'), job('enq').quotes[0]);
    assert.equal(r.notices[0].type, 'error');
    assert.match(r.notices[0].text, /db down/);
  });
});

// ── A job won ───────────────────────────────────────────────────────────

describe('Automatic KashFlow: a job won', () => {
  beforeEach(() => setup());

  const existing = () => ({
    'quotes/900102': { Number: 900102, Date: '2026-11-01', CustomerCode: 'CUST02', LineItems: [{ Description: 'Paving', Quantity: 1, Rate: 600, VATLevel: 20, NominalCode: 4000 }] },
    'quotes/900104': { Number: 900104, CustomerCode: 'CUST02', LineItems: [] },
  });

  it('creates the project, then puts its quotes that are in KashFlow on it', async () => {
    const calls = fakeKashflow({ existing: existing() });
    const r = await kf.autoJobWon(job('won'));
    assert.equal(calls.posts.length, 1);
    assert.match(calls.posts[0].url, /\/projects$/);
    assert.equal(calls.posts[0].payload.Number, 800201);
    assert.ok(job('won').projectSentAt instanceof Date);
    assert.equal(calls.puts.length, 1, 'the lost quote and the one not in KashFlow are left alone');
    assert.match(calls.puts[0].url, /\/quotes\/900102$/);
    assert.equal(calls.puts[0].payload.ProjectNumber, 800201);
    assert.equal(calls.puts[0].payload.CustomerCode, 'CUST02');
    assert.deepEqual(calls.puts[0].payload.LineItems, existing()['quotes/900102'].LineItems, 'the full body goes back');
    assert.deepEqual(r.notices, [
      { type: 'success', text: 'Project 800201 created in KashFlow.' },
      { type: 'success', text: 'Quote 900102 put on project 800201 in KashFlow.' },
    ]);
  });

  it('does nothing the second time (idempotent)', async () => {
    const ex = existing();
    let calls = fakeKashflow({ existing: ex });
    await kf.autoJobWon(job('won'));
    calls = fakeKashflow({ existing: ex });
    const r = await kf.autoJobWon(job('won'));
    assert.equal(calls.posts.length, 0);
    assert.equal(calls.puts.length, 0);
    assert.deepEqual(r.notices, []);
  });

  it("uses a project already in KashFlow, and a synced quote; leaves another customer's quote alone", async () => {
    setup({ rest: { projects: [800201], quotes: [900103] } });
    const ex = { ...existing(), 'quotes/900103': { Number: 900103, CustomerCode: 'OTHER' } };
    const calls = fakeKashflow({ existing: ex });
    const r = await kf.autoJobWon(job('won'));
    assert.equal(calls.posts.length, 0, 'no project created');
    assert.deepEqual(calls.puts.map((p) => p.url.match(/(\d+)$/)[1]), ['900102']);
    assert.deepEqual(r.notices, [{ type: 'success', text: 'Quote 900102 put on project 800201 in KashFlow.' }]);
  });

  it("treats this client's project already in KashFlow (not synced) as there", async () => {
    const calls = fakeKashflow({ existing: { ...existing(), 'projects/800201': { Number: 800201, CustomerCode: 'CUST02' } } });
    const r = await kf.autoJobWon(job('won'));
    assert.equal(calls.posts.length, 0);
    assert.equal(calls.puts.length, 1);
    assert.equal(r.notices.length, 1);
  });

  it('waits for the project number, and is off when switched off', async () => {
    let calls = fakeKashflow();
    const noNumber = { ...job('won') };
    delete job('won').projectNumber;
    let r = await kf.autoJobWon(noNumber);
    assert.match(r.skipped, /no project number/);
    assert.match(r.notices[0].text, /when the job has its project number/);
    setup({ on: false });
    calls = fakeKashflow();
    r = await kf.autoJobWon(job('won'));
    assert.deepEqual(r, { notices: [], skipped: 'switched off' });
    assert.equal(calls.posts.length + calls.puts.length, 0);
  });

  it("says the project wasn't created, and puts no quotes on it, when KashFlow refuses", async () => {
    const calls = fakeKashflow({ existing: existing(), postError: kfFail('Customer is archived') });
    const r = await kf.autoJobWon(job('won'));
    assert.deepEqual(r.notices, [{ type: 'error', text: "Project 800201 wasn't created in KashFlow: Customer is archived. Use Create project to try again." }]);
    assert.equal(calls.puts.length, 0);
    assert.equal(job('won').projectSentAt, undefined, 'the Create project button is still offered');
  });

  it("says which quote couldn't be put on the project", async () => {
    setup({ rest: { projects: [800201] } });
    fakeKashflow({ existing: existing(), putError: kfFail('Quote is locked') });
    const r = await kf.autoJobWon(job('won'));
    assert.deepEqual(r.notices, [{ type: 'error', text: "Quote 900102 couldn't be put on project 800201 in KashFlow: Quote is locked" }]);
  });
});

// ── Through the hooks and the controller ────────────────────────────────

describe('Automatic KashFlow: through the hooks', () => {
  beforeEach(() => setup());

  it('fireQuoteAdded and fireStageHooks pass the notices back and never throw', async () => {
    fakeKashflow({ postError: kfFail('Service unavailable') });
    const notices = [];
    await lifecycle.fireQuoteAdded(job('enq'), job('enq').quotes[0], lifecycle, notices);
    const before = copy(job('enq'));
    job('enq').projectNumber = 800300;
    const names = await lifecycle.fireStageHooks(before, job('enq'), lifecycle, notices);
    assert.deepEqual(names, ['onJobWon']);
    assert.equal(notices.length, 2);
    assert.match(notices[0].text, /^Quote 900101 was saved but not created in KashFlow: Service unavailable/);
    assert.match(notices[1].text, /^Project 800300 wasn't created in KashFlow: Service unavailable/);
  });

  it('a hook that throws adds nothing and the save goes on', async () => {
    const notices = [];
    const hooks = { onJobWon: async () => { throw new Error('boom'); } };
    assert.deepEqual(await lifecycle.fireStageHooks({ quotes: [{ number: 1, status: 'quoted' }] }, { projectNumber: 2 }, hooks, notices), ['onJobWon']);
    assert.deepEqual(notices, []);
  });
});

describe('Automatic KashFlow: the flash', () => {
  let savedAdd;
  before(() => { savedAdd = jobRegister.addQuote; });
  after(() => { jobRegister.addQuote = savedAdd; });
  afterEach(() => { jobRegister.addQuote = savedAdd; });

  it("flashes the save, then what the hooks said, and still goes back to the job", async () => {
    jobRegister.addQuote = async (uuid, body, notices) => {
      notices.push({ type: 'error', text: 'Quote 900101 was saved but not created in KashFlow: Invalid customer. Use Create quote to try again.' });
      return { job: {}, quote: { number: 900101 } };
    };
    const flashes = [];
    const req = { params: { uuid: 'enq' }, body: {}, flash: (type, text) => flashes.push([type, text]) };
    let redirected = null;
    await ctrl.postAddQuote(req, { redirect: (u) => { redirected = u; } }, (err) => { throw err; });
    assert.deepEqual(flashes, [
      ['success', 'Added quote 900101.'],
      ['error', 'Quote 900101 was saved but not created in KashFlow: Invalid customer. Use Create quote to try again.'],
    ]);
    assert.equal(redirected, '/job-register/enq#quotes');
  });
});

// ── OneDrive folders ────────────────────────────────────────────────────
//
// oneDriveFolderService is never called for real: its functions on the
// default export (what the lifecycle calls through) are replaced with fakes.

describe('OneDrive folders on quote, win and completion', () => {
  const FNS = ['ensureQuoteFolder', 'moveToLive', 'moveToCompleted', 'findJobFolder', 'syncJobFolder', 'folderIndex'];
  let savedOd;
  let calls;
  const folder = (id, path) => ({ id, name: path.split('/').pop(), webUrl: `https://example.test/${id}`, path });
  const fakeOneDrive = (answers = {}) => {
    calls = {};
    for (const fn of FNS) {
      calls[fn] = [];
      oneDrive[fn] = async (args) => {
        calls[fn].push(args);
        const a = answers[fn];
        if (a instanceof Error) throw a;
        return typeof a === 'function' ? a(args) : a;
      };
    }
  };
  before(() => { savedOd = Object.fromEntries(FNS.map((fn) => [fn, oneDrive[fn]])); });
  after(() => Object.assign(oneDrive, savedOd));
  beforeEach(() => setup({ on: false }));

  it('the first quote gets its quote folder, kept on the job', async () => {
    fakeOneDrive({ ensureQuoteFolder: folder('F1', 'Jobs & Quotes/3. QUOTES 2026/900101 1 Test Street') });
    const notices = await lifecycle.onQuoteAdded(job('enq'), job('enq').quotes[0]);
    assert.deepEqual(calls.ensureQuoteFolder, [{ quoteNumber: 900101, site: '1 Test Street, Testtown', quoteDate: d('2026-11-02') }]);
    assert.deepEqual(notices, []);
    assert.equal(job('enq').oneDriveFolderId, 'F1');
    assert.equal(job('enq').oneDriveFolderUrl, 'https://example.test/F1');
    assert.equal(job('enq').oneDriveFolderPath, 'Jobs & Quotes/3. QUOTES 2026/900101 1 Test Street');
  });

  it("a variation, a live job, or a job with its folder doesn't get a quote folder", async () => {
    fakeOneDrive({ ensureQuoteFolder: folder('F1', 'x') });
    job('enq').quotes.push({ _id: Q2, number: 900105, status: 'quoted' });
    await lifecycle.onQuoteAdded(job('enq'), job('enq').quotes[1]);
    await lifecycle.onQuoteAdded(job('won'), job('won').quotes[1]);
    job('enq').oneDriveFolderId = 'F0';
    await lifecycle.onQuoteAdded(job('enq'), job('enq').quotes[0]);
    assert.equal(calls.ensureQuoteFolder.length, 0);
  });

  it('a won job moves its folder to the live jobs folder, by the folder kept on it', async () => {
    job('won').oneDriveFolderId = 'F1';
    fakeOneDrive({ moveToLive: folder('F1', 'Jobs & Quotes/1.1 LIVE JOBS 2026/800201 2 Sample Road') });
    const notices = await lifecycle.onJobWon(job('won'));
    assert.equal(calls.moveToLive.length, 1);
    const a = calls.moveToLive[0];
    assert.deepEqual({ ...a, wonDate: a.wonDate instanceof Date }, {
      quoteNumber: 900102, projectNumber: 800201, site: '2 Sample Road', quoteDate: undefined, wonDate: true, folderId: 'F1',
    });
    assert.deepEqual(notices, []);
    assert.equal(job('won').oneDriveFolderPath, 'Jobs & Quotes/1.1 LIVE JOBS 2026/800201 2 Sample Road');
  });

  it('waits for the project number before moving to live', async () => {
    fakeOneDrive({ moveToLive: folder('F1', 'x') });
    delete job('won').projectNumber;
    assert.deepEqual(await lifecycle.onJobWon(job('won')), []);
    assert.equal(calls.moveToLive.length, 0);
  });

  it('a completed job moves its folder to Completed Jobs', async () => {
    Object.assign(job('won'), { oneDriveFolderId: 'F1', completed: true });
    fakeOneDrive({ moveToCompleted: folder('F1', 'Jobs & Quotes/1.1 LIVE JOBS 2026/Completed Jobs/800201 2 Sample Road') });
    assert.deepEqual(await lifecycle.onJobCompleted(job('won')), []);
    assert.deepEqual(calls.moveToCompleted, [{ projectNumber: 800201, site: '2 Sample Road', wonDate: d('2026-11-10'), folderId: 'F1' }]);
    assert.match(job('won').oneDriveFolderPath, /Completed Jobs/);
  });

  it('OneDrive switched off: nothing kept, nothing said', async () => {
    const skipped = { skipped: 'not configured' };
    fakeOneDrive({ ensureQuoteFolder: skipped, moveToLive: skipped, moveToCompleted: skipped });
    assert.deepEqual(await lifecycle.onQuoteAdded(job('enq'), job('enq').quotes[0]), []);
    assert.deepEqual(await lifecycle.onJobWon(job('won')), []);
    assert.deepEqual(await lifecycle.onJobCompleted(job('won')), []);
    assert.equal(job('enq').oneDriveFolderId, undefined);
    assert.equal(job('won').oneDriveFolderId, undefined);
  });

  it("says what couldn't be done and why, never throwing", async () => {
    fakeOneDrive({
      ensureQuoteFolder: new Error('OneDrive: the top folder "Jobs & Quotes" was not found.'),
      moveToLive: new Error('Graph says no'),
      moveToCompleted: new Error('OneDrive: no folder for job 800201 was found.'),
    });
    assert.deepEqual(await lifecycle.onQuoteAdded(job('enq'), job('enq').quotes[0]), [
      { type: 'error', text: 'The OneDrive folder couldn\'t be created: OneDrive: the top folder "Jobs & Quotes" was not found.' },
    ]);
    assert.deepEqual(await lifecycle.onJobWon(job('won')), [{ type: 'error', text: "The OneDrive folder couldn't be moved to the live jobs folder: Graph says no" }]);
    const notices = [];
    await lifecycle.fireStageHooks({ ...job('won') }, { ...job('won'), completed: true }, lifecycle, notices);
    assert.deepEqual(notices, [{ type: 'error', text: "The OneDrive folder couldn't be moved to Completed Jobs: OneDrive: no folder for job 800201 was found." }]);
    assert.equal(job('won').oneDriveFolderId, undefined);
  });

  it('records a failed step and a folder found as security events, with the job', async () => {
    const events = [];
    mdb.INTERNAL.securityEvent = { create: async (doc) => { events.push(doc); return doc; } };
    fakeOneDrive({ moveToLive: new Error('Graph says no'), syncJobFolder: folder('F7', 'Jobs & Quotes/1.1 LIVE JOBS 2025/800201 2 Sample Road') });
    await lifecycle.onJobWon(job('won'));
    await lifecycle.syncFolder('won');
    fakeOneDrive({ syncJobFolder: new Error('Graph is down') });
    await assert.rejects(lifecycle.syncFolder('enq'));
    await new Promise((r) => setImmediate(r));
    assert.deepEqual(events.map((e) => [e.type, e.meta]), [
      ['onedrive_folder_failed', { job: 'job 800201', jobUuid: 'won', step: 'moved to the live jobs folder', error: 'Graph says no' }],
      ['onedrive_folder_linked', { job: 'job 800201', jobUuid: 'won', path: 'Jobs & Quotes/1.1 LIVE JOBS 2025/800201 2 Sample Road', itemId: 'F7' }],
      ['onedrive_folder_failed', { job: 'job enq', jobUuid: 'enq', step: 'synced', error: 'Graph is down' }],
    ]);
  });

  it("keeps no link that isn't https", async () => {
    fakeOneDrive({ ensureQuoteFolder: { id: 'F9', webUrl: 'javascript:alert(1)', path: 'p' } });
    await lifecycle.onQuoteAdded(job('enq'), job('enq').quotes[0]);
    assert.equal(job('enq').oneDriveFolderId, 'F9');
    assert.equal(job('enq').oneDriveFolderUrl, undefined);
  });

  describe('Sync folder', () => {
    it('syncs the folder by the job, renaming it exactly, and keeps it', async () => {
      fakeOneDrive({ syncJobFolder: { ...folder('F7', 'Jobs & Quotes/1.1 LIVE JOBS 2025/800201 2 Sample Road'), moved: true } });
      job('won').oneDriveFolderId = 'F6';
      const r = await lifecycle.syncFolder('won');
      assert.deepEqual(calls.syncJobFolder, [{
        stage: 'won', quoteNumber: 900102, projectNumber: 800201, site: '2 Sample Road', quoteDate: undefined,
        wonDate: d('2026-11-10'), folderId: 'F6', rename: 'always', create: true, step: 'sync',
      }]);
      assert.equal(r.folder.id, 'F7');
      assert.equal(r.linked, true, 'a different folder from the one kept counts as linked');
      assert.equal(job('won').oneDriveFolderId, 'F7');
    });

    it('says when OneDrive is off, nothing was found, or the job is cancelled', async () => {
      fakeOneDrive({ syncJobFolder: null });
      assert.deepEqual(await lifecycle.syncFolder('enq'), { folder: null, cancelled: false });
      job('enq').cancelled = true;
      assert.deepEqual(await lifecycle.syncFolder('enq'), { folder: null, cancelled: true });
      fakeOneDrive({ syncJobFolder: { skipped: 'not configured' } });
      assert.deepEqual(await lifecycle.syncFolder('enq'), { skipped: 'not configured' });
      await assert.rejects(lifecycle.syncFolder('nope'), (e) => e.status === 404);
    });

    it('flashes what happened and goes back to the job', async () => {
      const run = async () => {
        const flashes = [];
        let to = null;
        await ctrl.postSyncFolder({ params: { uuid: 'won' }, flash: (t, m) => flashes.push([t, m]) }, { redirect: (u) => { to = u; } }, (e) => { throw e; });
        return { flashes, to };
      };
      const where = 'Jobs & Quotes/1.1 LIVE JOBS 2025/800201 2 Sample Road';
      fakeOneDrive({ syncJobFolder: folder('F7', where) });
      assert.deepEqual(await run(), { flashes: [['success', `Found the OneDrive folder: ${where}.`]], to: '/job-register/won' });
      fakeOneDrive({ syncJobFolder: { ...folder('F7', where), moved: true } });
      assert.deepEqual((await run()).flashes, [['success', `Moved the OneDrive folder: ${where}.`]]);
      fakeOneDrive({ syncJobFolder: { ...folder('F7', where), renamed: true } });
      assert.deepEqual((await run()).flashes, [['success', `Renamed the OneDrive folder: ${where}.`]]);
      fakeOneDrive({ syncJobFolder: folder('F7', where) });
      assert.deepEqual((await run()).flashes, [['success', `The OneDrive folder is already where it should be: ${where}.`]]);
      fakeOneDrive({ syncJobFolder: { ...folder('F8', where), created: true } });
      assert.deepEqual((await run()).flashes, [['success', `Made the OneDrive folder: ${where}.`]]);
      setup({ on: false });
      fakeOneDrive({ syncJobFolder: new Error('Graph is down') });
      assert.deepEqual((await run()).flashes, [['error', "The OneDrive folder couldn't be synced: Graph is down"]]);
    });
  });

  describe('moves the stage hooks leave out', () => {
    const base = { site: '1 Test Street', quotes: [{ number: 900101, status: 'quoted' }] };
    it('calls onFolderChange when the folder belongs elsewhere or its name should change', () => {
      const wonJob = { ...base, projectNumber: 800201 };
      assert.deepEqual(stageHooks(wonJob, base), ['onFolderChange'], 'won back to quoted');
      assert.deepEqual(stageHooks(base, { ...base, cancelled: true }), ['onFolderChange'], 'cancelled');
      assert.deepEqual(stageHooks({ ...base, cancelled: true }, base), ['onFolderChange'], 'uncancelled');
      assert.deepEqual(stageHooks({ ...wonJob, completed: true }, wonJob), ['onFolderChange'], 'completed back to won');
      assert.deepEqual(stageHooks(base, { ...base, quotes: [{ number: 900101, status: 'lost' }] }), ['onFolderChange'], 'all quotes lost');
      assert.deepEqual(stageHooks(base, { ...base, site: '2 Other Road' }), ['onFolderChange'], 'site changed');
      assert.deepEqual(stageHooks(base, { ...base, quotes: [{ number: 900199, status: 'quoted' }] }), ['onFolderChange'], 'quote number changed');
      assert.deepEqual(stageHooks(base, { ...base, site: '1 Test Street, Testtown' }), [], 'only past the first comma');
      assert.deepEqual(stageHooks({ ...wonJob, completed: true }, { ...wonJob, completed: true, invoices: [{ number: 1 }] }), [], 'completed to invoiced is the same folder');
      assert.deepEqual(stageHooks(base, { ...base, projectNumber: 800201, site: 'New' }), ['onJobWon', 'onFolderChange']);
      assert.deepEqual(stageHooks(null, base), [], 'a new job');
    });

    it('moves a job with a folder, renaming it when the site changed, and says so', async () => {
      job('enq').oneDriveFolderId = 'F1';
      const where = 'Jobs & Quotes/3. QUOTES 2026/Cancelled/900101 1 Test Street';
      fakeOneDrive({ syncJobFolder: { ...folder('F1', where), moved: true } });
      const before = { ...job('enq') };
      job('enq').cancelled = true;
      assert.deepEqual(await lifecycle.onFolderChange(job('enq'), before), [{ type: 'success', text: `Moved the OneDrive folder to ${where}.` }]);
      assert.deepEqual(calls.syncJobFolder[0], {
        stage: 'cancelled', quoteNumber: 900101, projectNumber: undefined, site: '1 Test Street, Testtown', quoteDate: d('2026-11-02'),
        wonDate: undefined, folderId: 'F1', rename: 'number', create: false, step: 'stage',
      });
      assert.equal(job('enq').oneDriveFolderPath, where);

      fakeOneDrive({ syncJobFolder: { ...folder('F1', 'Jobs & Quotes/3. QUOTES 2026/900101 9 New Road'), renamed: true } });
      const b2 = { ...job('enq') };
      job('enq').site = '9 New Road';
      assert.deepEqual(await lifecycle.onFolderChange(job('enq'), b2), [{ type: 'success', text: 'Renamed the OneDrive folder to "900101 9 New Road".' }]);
      assert.equal(calls.syncJobFolder[0].rename, 'always');

      fakeOneDrive({ syncJobFolder: folder('F1', where) });
      assert.deepEqual(await lifecycle.onFolderChange(job('enq'), job('enq')), [], 'nothing changed, nothing said');
    });

    it('leaves a job with no folder alone, and reports a failure', async () => {
      fakeOneDrive({ syncJobFolder: new Error('Graph says no') });
      assert.deepEqual(await lifecycle.onFolderChange(job('enq'), null), []);
      assert.equal(calls.syncJobFolder.length, 0);
      job('enq').oneDriveFolderId = 'F1';
      assert.deepEqual(await lifecycle.onFolderChange(job('enq'), null), [{ type: 'error', text: "The OneDrive folder couldn't be moved: Graph says no" }]);
    });

    it('runs through fireStageHooks with the job before', async () => {
      job('won').oneDriveFolderId = 'F1';
      fakeOneDrive({ syncJobFolder: { ...folder('F1', 'x/800201 2 Sample Road'), moved: true } });
      const notices = [];
      const before = { ...job('won'), completed: true };
      await lifecycle.fireStageHooks(before, job('won'), lifecycle, notices);
      assert.equal(calls.syncJobFolder.length, 1);
      assert.equal(calls.syncJobFolder[0].stage, 'won');
      assert.deepEqual(notices, [{ type: 'success', text: 'Moved the OneDrive folder to x/800201 2 Sample Road.' }]);
    });
  });

  describe('Link OneDrive folders', () => {
    const index = () => ({
      live: new Map([['800201', folder('L1', 'Jobs & Quotes/1.1 LIVE JOBS 2026/800201 2 Sample Road')]]),
      quotes: new Map([['900101', folder('Q1', 'Jobs & Quotes/3. QUOTES 2026/900101 1 Test Street')]]),
    });

    it('links every job without a folder from one read, by project then quote number', async () => {
      const events = [];
      mdb.INTERNAL.securityEvent = { create: async (doc) => { events.push(doc); return doc; } };
      rows.push({ uuid: 'none', site: 'x', quotes: [{ number: 900999, status: 'quoted' }] });
      rows.push({ uuid: 'has', site: 'y', oneDriveFolderId: 'KEEP', quotes: [{ number: 900101, status: 'quoted' }] });
      fakeOneDrive({ folderIndex: index() });
      assert.deepEqual(await lifecycle.linkAllFolders(), { checked: 3, linked: 2, notFound: 1 });
      assert.equal(calls.folderIndex.length, 1);
      assert.equal(job('won').oneDriveFolderId, 'L1');
      assert.equal(job('enq').oneDriveFolderId, 'Q1');
      assert.equal(job('none').oneDriveFolderId, undefined);
      assert.equal(job('has').oneDriveFolderId, 'KEEP');
      await new Promise((r) => setImmediate(r));
      assert.deepEqual(events.map((e) => [e.type, e.meta]), [['onedrive_folders_bulk_linked', { checked: 3, linked: 2, notFound: 1 }]]);
    });

    it('never links one folder to two jobs', async () => {
      rows.push({ uuid: 'dup', site: 'z', quotes: [{ number: 900101, status: 'lost' }] });
      fakeOneDrive({ folderIndex: index() });
      const r = await lifecycle.linkAllFolders();
      assert.equal(r.linked, 2);
      assert.equal(rows.filter((x) => x.oneDriveFolderId === 'Q1').length, 1);
    });

    it('flashes what it did', async () => {
      const run = async () => {
        const flashes = [];
        let to = null;
        await ctrl.postLinkFolders({ flash: (t, m) => flashes.push([t, m]) }, { redirect: (u) => { to = u; } });
        return { flashes, to };
      };
      fakeOneDrive({ folderIndex: index() });
      assert.deepEqual(await run(), { flashes: [['success', 'Linked 2 of 2 jobs without a folder to their OneDrive folders.']], to: '/job-register' });
      assert.deepEqual((await run()).flashes, [['success', 'Every job already has its OneDrive folder.']]);
      rows.push({ uuid: 'none', site: 'x', quotes: [{ number: 900999, status: 'quoted' }] });
      assert.deepEqual((await run()).flashes, [['success', 'Linked 0 of 1 job without a folder to their OneDrive folders. 1 had no folder in OneDrive; Sync folder on the job page makes one.']]);
      fakeOneDrive({ folderIndex: { skipped: 'not configured' } });
      assert.match((await run()).flashes[0][1], /switched off or not set up/);
      fakeOneDrive({ folderIndex: new Error('Graph is down') });
      assert.deepEqual((await run()).flashes, [['error', "The OneDrive folders couldn't be linked: Graph is down"]]);
    });
  });

  describe('Make OneDrive folders', () => {
    let savedConfigured;
    before(() => { savedConfigured = oneDrive.isConfigured; });
    after(() => { oneDrive.isConfigured = savedConfigured; });
    beforeEach(() => { oneDrive.isConfigured = () => true; });

    const index = () => ({
      live: new Map([['800201', folder('L1', 'Jobs & Quotes/1.1 LIVE JOBS 2026/800201 2 Sample Road')]]),
      quotes: new Map(),
    });
    const made = (args) => ({ ...folder(`M${args.quoteNumber ?? args.projectNumber}`, `Jobs & Quotes/x/${args.quoteNumber ?? args.projectNumber}`), created: true });
    const start = async () => {
      const r = lifecycle.startMakeAllFolders();
      return r.done ? { ...r, result: await r.done } : r;
    };

    it('links what is there, makes the rest where its stage puts it (cancelled ones too), and skips jobs with a folder', async () => {
      const events = [];
      mdb.INTERNAL.securityEvent = { create: async (doc) => { events.push(doc); return doc; } };
      rows.push({ uuid: 'has', site: 'y', oneDriveFolderId: 'KEEP', quotes: [{ number: 900111, status: 'quoted' }] });
      rows.push({ uuid: 'gone', site: 'z', cancelled: true, quotes: [{ number: 900112, status: 'quoted' }] });
      rows.push({ uuid: 'bare', site: 'w', quotes: [] });
      fakeOneDrive({ folderIndex: index(), syncJobFolder: made });
      const r = await start();
      assert.equal(r.started, true);
      assert.deepEqual(r.result, { checked: 4, linked: 1, made: 2, cancelled: 1, left: 1, failed: 0, stopped: null });
      assert.equal(calls.folderIndex.length, 1);
      assert.equal(job('won').oneDriveFolderId, 'L1');
      assert.deepEqual(calls.syncJobFolder, [{
        stage: 'quoted', quoteNumber: 900101, projectNumber: undefined, site: '1 Test Street, Testtown', quoteDate: d('2026-11-02'),
        wonDate: undefined, folderId: undefined, rename: 'always', create: true, search: false, makeCancelled: true, step: 'bulk',
      }, {
        stage: 'cancelled', quoteNumber: 900112, projectNumber: undefined, site: 'z', quoteDate: undefined,
        wonDate: undefined, folderId: undefined, rename: 'always', create: true, search: false, makeCancelled: true, step: 'bulk',
      }]);
      assert.equal(job('enq').oneDriveFolderId, 'M900101');
      assert.equal(job('has').oneDriveFolderId, 'KEEP');
      assert.equal(job('gone').oneDriveFolderId, 'M900112');
      await new Promise((res) => setImmediate(res));
      assert.deepEqual(events.map((e) => [e.type, e.meta]), [['onedrive_folders_bulk_made', r.result]]);
    });

    it('carries on past a job that fails, and stops after three failures in a row', async () => {
      const events = [];
      mdb.INTERNAL.securityEvent = { create: async (doc) => { events.push(doc); return doc; } };
      for (const n of [1, 2, 3, 4, 5]) rows.push({ uuid: `j${n}`, site: `s${n}`, quotes: [{ number: 900200 + n, status: 'quoted' }] });
      let n = 0;
      fakeOneDrive({ folderIndex: { live: new Map(), quotes: new Map() }, syncJobFolder: (args) => { n += 1; if (n === 1 || n >= 3) throw new Error('Graph is down'); return made(args); } });
      const r = await start();
      assert.equal(r.result.made, 1);
      assert.equal(r.result.failed, 4);
      assert.match(r.result.stopped, /Stopped after 3 failures in a row: Graph is down/);
      assert.equal(calls.syncJobFolder.length, 5, 'the 1st failure did not stop it; the 3rd in a row did');
      await new Promise((res) => setImmediate(res));
      assert.equal(events.filter((e) => e.type === 'onedrive_folder_failed').length, 4);
      assert.equal(events.filter((e) => e.type === 'onedrive_folders_bulk_made').length, 1);
    });

    it('runs once at a time, and not at all while OneDrive is off', async () => {
      let release;
      fakeOneDrive({ folderIndex: () => new Promise((res) => { release = () => res({ live: new Map(), quotes: new Map() }); }), syncJobFolder: made });
      const first = lifecycle.startMakeAllFolders();
      assert.equal(first.started, true);
      assert.deepEqual(lifecycle.startMakeAllFolders(), { running: true });
      await new Promise((res) => setImmediate(res));
      release();
      await first.done;
      oneDrive.isConfigured = () => false;
      assert.deepEqual(lifecycle.startMakeAllFolders(), { skipped: 'not configured' });
    });

    it('says what it started and goes back to the register', async () => {
      const run = async () => {
        const flashes = [];
        let to = null;
        await ctrl.postMakeFolders({ flash: (t, m) => flashes.push([t, m]) }, { redirect: (u) => { to = u; } });
        return { flashes, to };
      };
      const saved = lifecycle.startMakeAllFolders;
      try {
        lifecycle.startMakeAllFolders = () => ({ started: true, done: Promise.resolve({}) });
        const r = await run();
        assert.equal(r.to, '/job-register');
        assert.equal(r.flashes[0][0], 'success');
        assert.match(r.flashes[0][1], /^Making OneDrive folders for every job without one, in the background\./);
        lifecycle.startMakeAllFolders = () => ({ running: true });
        assert.deepEqual((await run()).flashes, [['info', 'OneDrive folders are already being made. Refresh in a few minutes.']]);
        lifecycle.startMakeAllFolders = () => ({ skipped: 'not configured' });
        assert.match((await run()).flashes[0][1], /switched off or not set up/);
      } finally {
        lifecycle.startMakeAllFolders = saved;
      }
    });

    it('the register offers the button to admins while OneDrive is on', async () => {
      const src = await import('node:fs').then((fs) => fs.readFileSync(path.join(root, 'mongoose/views/tailwindcss/jobRegister/index.ejs'), 'utf8'));
      assert.match(src, /action="\/job-register\/onedrive-folders\/make"/);
      assert.match(src, /Make OneDrive folders/);
    });
  });

  it('the job page opens the folder\'s Files page with Sync folder, or offers Find folder', async () => {
    const view = path.join(root, 'mongoose/views/tailwindcss/jobRegister/show.ejs');
    const j = won();
    const locals = (over) => ({
      csrfToken: 't', job: j, stage: stageOf(j), values: jobValues(j), match: matchJob(j, {}), next: {}, stageLabels: STAGE_LABELS,
      quoteStatuses: QUOTE_STATUSES, quoteStatusLabels: QUOTE_STATUS_LABELS, canEdit: true, canCreate: { project: false, quotes: {} },
      editQuote: null, editInvoice: null, crumbs: [], title: 'Job', ...over,
    });
    const linked = await ejs.renderFile(view, locals({ job: { ...j, oneDriveFolderId: 'F1', oneDriveFolderUrl: 'https://example.test/F1', oneDriveFolderPath: 'Jobs/800201' }, oneDriveOn: true }));
    assert.match(linked, /<a href="\/job-register\/won\/files"[^>]*>.*Files<\/a>/);
    assert.doesNotMatch(linked, /example\.test\/F1/, 'Files, not a link out to OneDrive');
    const offLinked = await ejs.renderFile(view, locals({ job: { ...j, oneDriveFolderId: 'F1', oneDriveFolderUrl: 'https://example.test/F1' }, oneDriveOn: false }));
    assert.match(offLinked, /<a href="https:\/\/example\.test\/F1" target="_blank" rel="noopener"[^>]*>.*OneDrive folder<\/a>/, 'the old link while OneDrive is off');
    assert.match(linked, /action="\/job-register\/won\/onedrive-folder"/);
    assert.match(linked, /Sync folder/);
    const find = await ejs.renderFile(view, locals({ oneDriveOn: true }));
    assert.match(find, /action="\/job-register\/won\/onedrive-folder"/);
    assert.match(find, /Find folder/);
    assert.doesNotMatch(await ejs.renderFile(view, locals({ oneDriveOn: true, canEdit: false })), /onedrive-folder/);
    assert.doesNotMatch(await ejs.renderFile(view, locals({ oneDriveOn: false })), /OneDrive folder/, 'nothing when OneDrive is off and the job has none');
  });
});

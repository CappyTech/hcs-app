import { describe, it, beforeEach, before, after } from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';

/*
 * A won job gets its contract, and a completed job's contract is closed.
 * The register, contracts and synced KashFlow records are in-memory
 * stand-ins on mdb; OneDrive and KashFlow are switched off for the hook test.
 */
import mdb from '../mongoose/services/mongooseDatabaseService.js';
import jobContract, { contractFromJob, wonQuoteNumber, ensureContract, completeContract } from '../mongoose/services/jobContractService.js';
import lifecycle from '../mongoose/services/jobRegisterLifecycleService.js';
import oneDrive from '../services/oneDriveFolderService.js';

const d = (s) => new Date(`${s}T12:00:00Z`);
const oid = () => new mongoose.Types.ObjectId();
const same = (a, b) => a != null && b != null && String(a) === String(b);

// Made-up jobs: no real clients, sites or numbers
const PROJECT = oid();
const QUOTE = oid();
const wonJob = () => ({
  uuid: 'won', projectNumber: 800301, jobDate: d('2026-11-20'), site: '3 Example Lane, Testtown', client: 'Test Client Ltd',
  quotes: [{ number: 900301, status: 'won' }, { number: 900302, status: 'lost' }],
});

const copy = (v) => (v == null ? v : JSON.parse(JSON.stringify(v), (k, x) => (k.endsWith('Date') && typeof x === 'string' ? new Date(x) : x)));
const q = (v) => ({ select: () => ({ lean: async () => copy(v) }), lean: async () => copy(v) });

let jobs; let contracts; let rest;
function fakeDb() {
  const matches = (doc, f) => Object.entries(f).every(([k, v]) => {
    if (v && typeof v === 'object' && !(v instanceof mongoose.Types.ObjectId)) {
      if (v.$in) return v.$in.some((x) => (x == null ? doc[k] == null : same(doc[k], x) || doc[k] === x));
      if (v.$ne != null) return doc[k] !== v.$ne;
    }
    return same(doc[k], v) || doc[k] === v;
  });
  const coll = (rows) => ({
    findOne: (f) => q(rows.find((r) => matches(r, f)) || null),
    find: (f) => q(rows.filter((r) => matches(r, f))),
    updateOne: async (f, u) => {
      const r = rows.find((x) => matches(x, f));
      if (!r) return { matchedCount: 0, modifiedCount: 0 };
      Object.assign(r, u.$set);
      return { matchedCount: 1, modifiedCount: 1 };
    },
  });
  mdb.INTERNAL = {
    ...(mdb.INTERNAL || {}),
    jobRegister: coll(jobs),
    contract: {
      ...coll(contracts),
      create: async (doc) => { const c = { _id: oid(), ...doc }; contracts.push(c); return c; },
      deleteOne: async (f) => { const i = contracts.findIndex((c) => same(c._id, f._id)); if (i >= 0) contracts.splice(i, 1); },
    },
  };
  mdb.REST = {
    ...(mdb.REST || {}),
    project: { findOne: ({ Number: n }) => q(rest.projects[n] ? { _id: rest.projects[n] } : null) },
    quote: { findOne: ({ Number: n }) => q(rest.quotes[n] ? { _id: rest.quotes[n] } : null) },
  };
}

let saved;
before(() => { saved = { INTERNAL: mdb.INTERNAL, REST: mdb.REST }; });
after(() => { mdb.INTERNAL = saved.INTERNAL; mdb.REST = saved.REST; });
beforeEach(() => {
  jobs = [wonJob()];
  contracts = [];
  rest = { projects: { 800301: PROJECT }, quotes: { 900301: QUOTE } };
  fakeDb();
});
const job = () => jobs[0];

describe('The contract a won job gets', () => {
  it('is named "<number> <site>", at the site, Planned, from the job date, on its project and quote', () => {
    assert.deepEqual(contractFromJob(wonJob(), { projectId: PROJECT, quoteId: QUOTE }), {
      title: '800301 3 Example Lane, Testtown', location: '3 Example Lane, Testtown', status: 'Planned',
      notes: 'Made from the Job Register when job 800301 was won.', startDate: d('2026-11-20'), projectId: PROJECT, quoteId: QUOTE,
    });
  });

  it('leaves out what the job does not have', () => {
    const c = contractFromJob({ uuid: 'x', projectNumber: 1, site: 'Somewhere' });
    assert.deepEqual(Object.keys(c).sort(), ['location', 'notes', 'status', 'title']);
  });

  it('is won on the quote marked won, else the only quote', () => {
    assert.equal(wonQuoteNumber(wonJob()), 900301);
    assert.equal(wonQuoteNumber({ quotes: [{ number: 7, status: 'quoted' }] }), 7);
    assert.equal(wonQuoteNumber({ quotes: [{ number: 7, status: 'quoted' }, { number: 8, status: 'quoted' }] }), null);
    assert.equal(wonQuoteNumber({}), null);
  });
});

describe('ensureContract', () => {
  it('makes the contract and links the job to it', async () => {
    const notices = await ensureContract(job());
    assert.equal(contracts.length, 1);
    const c = contracts[0];
    assert.equal(c.title, '800301 3 Example Lane, Testtown');
    assert.ok(same(c.projectId, PROJECT));
    assert.ok(same(c.quoteId, QUOTE));
    assert.ok(same(job().contractId, c._id));
    assert.deepEqual(notices, [{ type: 'success', text: 'Made the contract "800301 3 Example Lane, Testtown" for the site. Add its Site Manager on the contract.' }]);
  });

  it('runs once: a second call makes nothing', async () => {
    await ensureContract(job());
    assert.deepEqual(await ensureContract(job()), []);
    assert.equal(contracts.length, 1);
  });

  it('waits for the project number, and skips a cancelled job', async () => {
    delete job().projectNumber;
    assert.deepEqual(await ensureContract(job()), []);
    job().projectNumber = 800301;
    job().cancelled = true;
    assert.deepEqual(await ensureContract(job()), []);
    assert.equal(contracts.length, 0);
  });

  it('makes the contract without KashFlow links when hcs-sync has not got them yet', async () => {
    rest = { projects: {}, quotes: {} };
    await ensureContract(job());
    assert.equal(contracts[0].projectId, undefined);
    assert.equal(contracts[0].quoteId, undefined);
  });

  it('links an open contract already on the job\'s KashFlow project instead of making another', async () => {
    contracts.push({ _id: oid(), title: 'Made by hand', location: 'x', status: 'In Progress', projectId: PROJECT });
    const notices = await ensureContract(job());
    assert.equal(contracts.length, 1);
    assert.ok(same(job().contractId, contracts[0]._id));
    assert.ok(same(contracts[0].quoteId, QUOTE));
    assert.deepEqual(notices, [{ type: 'success', text: 'Linked the job to the contract "Made by hand".' }]);
  });

  it('does not link a Completed contract on the project', async () => {
    contracts.push({ _id: oid(), title: 'Old', location: 'x', status: 'Completed', projectId: PROJECT });
    await ensureContract(job());
    assert.equal(contracts.length, 2);
  });

  it('a job with a contract only has its missing links filled in', async () => {
    const other = oid();
    const c = { _id: oid(), title: 'Mine', location: 'x', status: 'Planned', projectId: other };
    contracts.push(c);
    job().contractId = c._id;
    assert.deepEqual(await ensureContract(job()), []);
    assert.ok(same(c.projectId, other), 'its project is never overwritten');
    assert.ok(same(c.quoteId, QUOTE));
  });

  it('removes its contract when another save linked the job first', async () => {
    const realUpdate = mdb.INTERNAL.jobRegister.updateOne;
    mdb.INTERNAL.jobRegister.updateOne = async () => ({ matchedCount: 0, modifiedCount: 0 });
    assert.deepEqual(await ensureContract(job()), []);
    assert.equal(contracts.length, 0);
    mdb.INTERNAL.jobRegister.updateOne = realUpdate;
  });

  it('says what went wrong, never throwing', async () => {
    mdb.INTERNAL.contract.create = async () => { throw new Error('title is required'); };
    assert.deepEqual(await ensureContract(job()), [{ type: 'error', text: "The contract couldn't be made: title is required" }]);
  });
});

describe('completeContract', () => {
  beforeEach(async () => { await ensureContract(job()); });

  it('marks the job\'s contract Completed', async () => {
    job().completed = true;
    assert.deepEqual(await completeContract(job()), [{ type: 'success', text: "Marked the job's contract Completed." }]);
    assert.equal(contracts[0].status, 'Completed');
  });

  it('leaves it open while another open job uses it', async () => {
    jobs.push({ uuid: 'other', projectNumber: 800302, site: 'y', contractId: contracts[0]._id });
    assert.deepEqual(await completeContract(job()), []);
    assert.equal(contracts[0].status, 'Planned');
    jobs[1].completed = true;
    await completeContract(job());
    assert.equal(contracts[0].status, 'Completed');
  });

  it('does nothing for a job with no contract, or a contract already Completed', async () => {
    contracts[0].status = 'Completed';
    assert.deepEqual(await completeContract(job()), []);
    delete job().contractId;
    assert.deepEqual(await completeContract(job()), []);
  });
});

describe('Through the lifecycle hooks', () => {
  const FNS = ['moveToLive', 'moveToCompleted'];
  let savedOd;
  before(() => {
    savedOd = Object.fromEntries(FNS.map((fn) => [fn, oneDrive[fn]]));
    for (const fn of FNS) oneDrive[fn] = async () => ({ skipped: 'not configured' });
  });
  after(() => Object.assign(oneDrive, savedOd));

  it('a won job gets its contract; completing it closes the contract', async () => {
    delete process.env.JOB_REGISTER_KASHFLOW_AUTO;
    const won = await lifecycle.onJobWon(job());
    assert.deepEqual(won.map((n) => n.type), ['success']);
    assert.equal(contracts.length, 1);
    job().completed = true;
    const done = await lifecycle.onJobCompleted(job());
    assert.deepEqual(done, [{ type: 'success', text: "Marked the job's contract Completed." }]);
    assert.equal(contracts[0].status, 'Completed');
  });

  it('the hooks call through the service object, so tests elsewhere can swap them', () => {
    assert.equal(typeof jobContract.ensureContract, 'function');
    assert.equal(typeof jobContract.completeContract, 'function');
  });
});

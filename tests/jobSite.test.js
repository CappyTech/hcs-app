import { describe, it, beforeEach, before, after } from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';

/*
 * A won job gets its site, and a completed job's site is closed.
 * The register, sites and synced KashFlow records are in-memory
 * stand-ins on mdb; OneDrive and KashFlow are switched off for the hook test.
 */
import mdb from '../mongoose/services/mongooseDatabaseService.js';
import jobSite, { siteFromJob, wonQuoteNumber, ensureSite, completeSite, makeMissingSites } from '../mongoose/services/jobSiteService.js';
import lifecycle from '../mongoose/services/jobRegisterLifecycleService.js';
import oneDrive from '../services/oneDriveFolderService.js';
import ctrl from '../mongoose/controllers/jobRegisterController.js';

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
const q = (v) => {
  const self = { select: () => self, sort: () => self, lean: async () => copy(v) };
  return self;
};

let jobs; let sites; let rest;
function fakeDb() {
  const matches = (doc, f) => Object.entries(f).every(([k, v]) => {
    if (v && typeof v === 'object' && !(v instanceof mongoose.Types.ObjectId)) {
      if (v.$in) return v.$in.some((x) => (x == null ? doc[k] == null : same(doc[k], x) || doc[k] === x));
      if (v.$ne != null) return doc[k] !== v.$ne;
      if (v.$type === 'number') return typeof doc[k] === 'number';
    }
    return same(doc[k], v) || doc[k] === v;
  });
  const coll = (rows) => ({
    findOne: (f) => q(rows.find((r) => matches(r, f)) || null),
    find: (f) => q(rows.filter((r) => matches(r, f))),
    exists: async (f) => { const r = rows.find((x) => matches(x, f)); return r ? { _id: r._id } : null; },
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
    site: {
      ...coll(sites),
      create: async (doc) => { const c = { _id: oid(), ...doc }; sites.push(c); return c; },
      deleteOne: async (f) => { const i = sites.findIndex((c) => same(c._id, f._id)); if (i >= 0) sites.splice(i, 1); },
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
  sites = [];
  rest = { projects: { 800301: PROJECT }, quotes: { 900301: QUOTE } };
  fakeDb();
});
const job = () => jobs[0];

describe('The site a won job gets', () => {
  it('is named "<number> <site>", at the site, Planned, from the job date, on its project and quote', () => {
    assert.deepEqual(siteFromJob(wonJob(), { projectId: PROJECT, quoteId: QUOTE }), {
      title: '800301 3 Example Lane, Testtown', location: '3 Example Lane, Testtown', status: 'Planned',
      notes: 'Made from the Job Register when job 800301 was won.', startDate: d('2026-11-20'), projectId: PROJECT, quoteId: QUOTE,
    });
  });

  it('leaves out what the job does not have', () => {
    const c = siteFromJob({ uuid: 'x', projectNumber: 1, site: 'Somewhere' });
    assert.deepEqual(Object.keys(c).sort(), ['location', 'notes', 'status', 'title']);
  });

  it('is won on the quote marked won, else the only quote', () => {
    assert.equal(wonQuoteNumber(wonJob()), 900301);
    assert.equal(wonQuoteNumber({ quotes: [{ number: 7, status: 'quoted' }] }), 7);
    assert.equal(wonQuoteNumber({ quotes: [{ number: 7, status: 'quoted' }, { number: 8, status: 'quoted' }] }), null);
    assert.equal(wonQuoteNumber({}), null);
  });
});

describe('ensureSite', () => {
  it('makes the site and links the job to it', async () => {
    const notices = await ensureSite(job());
    assert.equal(sites.length, 1);
    const c = sites[0];
    assert.equal(c.title, '800301 3 Example Lane, Testtown');
    assert.ok(same(c.projectId, PROJECT));
    assert.ok(same(c.quoteId, QUOTE));
    assert.ok(same(job().siteId, c._id));
    assert.deepEqual(notices, [{ type: 'success', text: 'Made the site "800301 3 Example Lane, Testtown". Add its Site Manager on the site.' }]);
  });

  it('makes nothing for a completed job numbered after it finished', async () => {
    job().completed = true;
    assert.deepEqual(await ensureSite(job()), []);
    assert.equal(sites.length, 0);
  });

  it('runs once: a second call makes nothing', async () => {
    await ensureSite(job());
    assert.deepEqual(await ensureSite(job()), []);
    assert.equal(sites.length, 1);
  });

  it('waits for the project number, and skips a cancelled job', async () => {
    delete job().projectNumber;
    assert.deepEqual(await ensureSite(job()), []);
    job().projectNumber = 800301;
    job().cancelled = true;
    assert.deepEqual(await ensureSite(job()), []);
    assert.equal(sites.length, 0);
  });

  it('makes the site without KashFlow links when hcs-sync has not got them yet', async () => {
    rest = { projects: {}, quotes: {} };
    await ensureSite(job());
    assert.equal(sites[0].projectId, undefined);
    assert.equal(sites[0].quoteId, undefined);
  });

  it('links an open site already on the job\'s KashFlow project instead of making another', async () => {
    sites.push({ _id: oid(), title: 'Made by hand', location: 'x', status: 'In Progress', projectId: PROJECT });
    const notices = await ensureSite(job());
    assert.equal(sites.length, 1);
    assert.ok(same(job().siteId, sites[0]._id));
    assert.ok(same(sites[0].quoteId, QUOTE));
    assert.deepEqual(notices, [{ type: 'success', text: 'Linked the job to the site "Made by hand".' }]);
  });

  it('does not link a Completed site on the project', async () => {
    sites.push({ _id: oid(), title: 'Old', location: 'x', status: 'Completed', projectId: PROJECT });
    await ensureSite(job());
    assert.equal(sites.length, 2);
  });

  it('a job with a site only has its missing links filled in', async () => {
    const other = oid();
    const c = { _id: oid(), title: 'Mine', location: 'x', status: 'Planned', projectId: other };
    sites.push(c);
    job().siteId = c._id;
    assert.deepEqual(await ensureSite(job()), []);
    assert.ok(same(c.projectId, other), 'its project is never overwritten');
    assert.ok(same(c.quoteId, QUOTE));
  });

  it('removes its site when another save linked the job first', async () => {
    const realUpdate = mdb.INTERNAL.jobRegister.updateOne;
    mdb.INTERNAL.jobRegister.updateOne = async () => ({ matchedCount: 0, modifiedCount: 0 });
    assert.deepEqual(await ensureSite(job()), []);
    assert.equal(sites.length, 0);
    mdb.INTERNAL.jobRegister.updateOne = realUpdate;
  });

  it('says what went wrong, never throwing', async () => {
    mdb.INTERNAL.site.create = async () => { throw new Error('title is required'); };
    assert.deepEqual(await ensureSite(job()), [{ type: 'error', text: "The site couldn't be made: title is required" }]);
  });
});

describe('completeSite', () => {
  beforeEach(async () => { await ensureSite(job()); });

  it('marks the job\'s site Completed', async () => {
    job().completed = true;
    assert.deepEqual(await completeSite(job()), [{ type: 'success', text: "Marked the job's site Completed." }]);
    assert.equal(sites[0].status, 'Completed');
  });

  it('leaves it open while another open job uses it', async () => {
    jobs.push({ uuid: 'other', projectNumber: 800302, site: 'y', siteId: sites[0]._id });
    assert.deepEqual(await completeSite(job()), []);
    assert.equal(sites[0].status, 'Planned');
    jobs[1].completed = true;
    await completeSite(job());
    assert.equal(sites[0].status, 'Completed');
  });

  it('does nothing for a job with no site, or a site already Completed', async () => {
    sites[0].status = 'Completed';
    assert.deepEqual(await completeSite(job()), []);
    delete job().siteId;
    assert.deepEqual(await completeSite(job()), []);
  });
});

describe('Make missing sites', () => {
  it('gives every open job without a site its site, linking where the project has one', async () => {
    const P2 = oid();
    rest.projects[800303] = P2;
    sites.push({ _id: oid(), title: 'By hand', location: 'x', status: 'Planned', projectId: P2 });
    const has = oid();
    sites.push({ _id: has, title: 'Has One', location: 'y', status: 'Planned' });
    jobs.push(
      { uuid: 'linked', projectNumber: 800303, site: 'Linked Site' },
      { uuid: 'has', projectNumber: 800304, site: 'Has One', siteId: has },
      { uuid: 'done', projectNumber: 800305, site: 'Done', completed: true },
      { uuid: 'off', projectNumber: 800306, site: 'Off', cancelled: true },
      { uuid: 'enq', site: 'No number yet', quotes: [{ number: 900309, status: 'won' }] },
    );
    assert.deepEqual(await makeMissingSites(), { checked: 2, made: 1, linked: 1, failed: 0 });
    assert.ok(same(jobs.find((j) => j.uuid === 'linked').siteId, sites[0]._id));
    assert.equal(sites.length, 3);
    assert.equal(sites[2].title, '800301 3 Example Lane, Testtown');
    for (const u of ['done', 'off', 'enq']) assert.equal(jobs.find((j) => j.uuid === u).siteId, undefined);
    assert.deepEqual(await makeMissingSites(), { checked: 0, made: 0, linked: 0, failed: 0 });
  });

  it('gives a job whose site was deleted a site again', async () => {
    job().siteId = oid(); // its site has since been deleted
    assert.deepEqual(await makeMissingSites(), { checked: 1, made: 1, linked: 0, failed: 0 });
    assert.ok(same(job().siteId, sites[0]._id));
  });

  it('counts a job it could not do and carries on', async () => {
    jobs.push({ uuid: 'second', projectNumber: 800307, site: 'Second' });
    const real = mdb.INTERNAL.site.create;
    let n = 0;
    mdb.INTERNAL.site.create = async (doc) => { n += 1; if (n === 1) throw new Error('nope'); return real(doc); };
    assert.deepEqual(await makeMissingSites(), { checked: 2, made: 1, linked: 0, failed: 1 });
  });
});

describe('The Make missing sites button', () => {
  const run = async (answer) => {
    const real = jobSite.makeMissingSites;
    jobSite.makeMissingSites = async () => { if (answer instanceof Error) throw answer; return answer; };
    const flashes = [];
    let to;
    await ctrl.postMakeSites({ flash: (type, text) => flashes.push([type, text]) }, { redirect: (u) => { to = u; } });
    jobSite.makeMissingSites = real;
    assert.equal(to, '/job-register');
    return flashes;
  };

  it('says what it did', async () => {
    assert.deepEqual(await run({ checked: 0, made: 0, linked: 0, failed: 0 }), [['success', 'Every open job already has its site.']]);
    assert.deepEqual(await run({ checked: 3, made: 2, linked: 1, failed: 0 }), [['success',
      "Open jobs without a site: 3. Made 2 sites and linked 1 job to a site already on its KashFlow project. Add each one's Site Manager on the site."]]);
    assert.deepEqual(await run({ checked: 2, made: 1, linked: 0, failed: 1 }), [['error',
      "Open jobs without a site: 2. Made 1 site. Add its Site Manager on the site. 1 couldn't be made; see the log."]]);
  });

  it('says when it failed', async () => {
    assert.deepEqual(await run(new Error('db down')), [['error', "The missing sites couldn't be made: db down"]]);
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

  it('a won job gets its site; completing it closes the site', async () => {
    delete process.env.JOB_REGISTER_KASHFLOW_AUTO;
    const won = await lifecycle.onJobWon(job());
    assert.deepEqual(won.map((n) => n.type), ['success']);
    assert.equal(sites.length, 1);
    job().completed = true;
    const done = await lifecycle.onJobCompleted(job());
    assert.deepEqual(done, [{ type: 'success', text: "Marked the job's site Completed." }]);
    assert.equal(sites[0].status, 'Completed');
  });

  it('the hooks call through the service object, so tests elsewhere can swap them', () => {
    assert.equal(typeof jobSite.ensureSite, 'function');
    assert.equal(typeof jobSite.completeSite, 'function');
  });
});

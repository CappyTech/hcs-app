/**
 * tests/cisLeftovers.test.js
 *
 * 6.201.1:
 *   - CIS dashboard Totals: the "Worked out" cell reads "—", like its rows,
 *     when no supplier has a worked-out (document) CIS figure;
 *   - Edit CIS Details opened with ?supplier=<uuid> of a known supplier goes
 *     straight to that supplier's form, not the picker.
 */
import { describe, it, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

process.env.ENCRYPTION_KEY ||= 'test-key';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const imp = (p) => import(pathToFileURL(path.join(root, p)).href);
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');

describe('CIS dashboard Totals, Worked out column', () => {
  it('shows a dash when no row has a worked-out figure, and money when one does', () => {
    const src = read('mongoose/views/tailwindcss/cis/cisDashboard.ejs');
    assert.match(src, /if \(st\.documentCount\) anyDocCIS = true;/);
    assert.match(src, /anyDocCIS \? formatCurrency\(totDocCIS\) : '—'/);
    assert.doesNotMatch(src, /<%= formatCurrency\(totDocCIS\) %>/);
  });
});

describe('Edit CIS Details with a supplier given', () => {
  let mdb; let saved;
  afterEach(() => { if (mdb) mdb.REST = saved; });

  const run = async (query, known) => {
    mdb = (await imp('mongoose/services/mongooseDatabaseService.js')).default;
    saved = mdb.REST;
    const lookups = [];
    mdb.REST = {
      supplier: {
        exists: async (q) => { lookups.push(q); return known.includes(q.uuid) ? { _id: 1 } : null; },
        find: () => ({ sort: () => ({ select: () => ({ lean: async () => [] }) }) }),
      },
    };
    const { renderAssignForm } = await imp('mongoose/controllers/subcontractorController.js');
    const out = {};
    const res = { redirect: (u) => { out.redirect = u; }, render: (v, l) => { out.render = v; out.locals = l; } };
    await renderAssignForm({ query }, res, (e) => { throw e; });
    return { ...out, lookups };
  };

  const U = '0b5a7c1e-2f3d-4a5b-8c9d-0e1f2a3b4c5d';

  it('goes straight to the form for a known supplier', async () => {
    const r = await run({ supplier: U }, [U]);
    assert.equal(r.redirect, `/supplier/change/${U}`);
    assert.equal(r.render, undefined);
  });

  it('shows the picker for an unknown or malformed supplier, or none', async () => {
    assert.ok((await run({ supplier: U }, [])).render);
    const bad = await run({ supplier: 'not-a-uuid' }, ['not-a-uuid']);
    assert.ok(bad.render);
    assert.equal(bad.lookups.length, 0);
    assert.ok((await run({}, [U])).render);
  });
});

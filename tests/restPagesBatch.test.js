/**
 * tests/restPagesBatch.test.js
 *
 * 6.200.0, the synced (KashFlow) record pages:
 *   - a project's numeric Status reads, tabs and filters as words;
 *   - invoice and purchase tabs use the statuses KashFlow stores (Unpaid);
 *   - "View all" from a customer, supplier or project opens the list filtered
 *     to it (listController `key` filters, linkToList);
 *   - invoice and quote line items name their project and nominal;
 *   - a project page lists its invoices, purchases and quotes;
 *   - money reads £1,234.50;
 *   - the supplier page's Edit CIS Details picks that supplier and comes back.
 */
import { describe, it, before } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import ejs from 'ejs';

process.env.ENCRYPTION_KEY ||= 'test-key';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const imp = (p) => import(pathToFileURL(path.join(root, p)).href);
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');

let st; let lc; let cfg; let links; let refs; let money;
before(async () => {
  st = await imp('mongoose/services/restStatusService.js');
  lc = await imp('mongoose/controllers/listController.js');
  cfg = (await imp('mongoose/config/listControllerConfig.js')).default;
  links = await imp('services/linkService.js');
  refs = await imp('mongoose/services/lineItemRefsService.js');
  money = await imp('services/currencyService.js');
});

// A REST stand-in: findOne/find answer from rows; queries are recorded.
const model = (rows, { numberPaths = [] } = {}) => {
  const calls = [];
  const matches = (r, q) => Object.entries(q).every(([k, v]) => (v && v.$in ? v.$in.includes(r[k]) : r[k] === v));
  const chain = (res) => ({ select: () => chain(res), sort: () => chain(res), limit: () => chain(res), lean: async () => res });
  return {
    calls,
    schema: { path: (p) => (numberPaths.includes(p) ? { instance: 'Number' } : { instance: 'String' }) },
    findOne: (q) => { calls.push(q); return chain(rows.find((r) => matches(r, q)) || null); },
    find: (q) => { calls.push(q); return chain(rows.filter((r) => matches(r, q))); },
  };
};

describe('project status', () => {
  it('reads StatusName first, then the number, then as stored', () => {
    assert.equal(st.projectStatusWord({ Status: 1, StatusName: 'Active' }), 'Active');
    assert.equal(st.projectStatusWord({ Status: 1 }), 'Active');
    assert.equal(st.projectStatusWord({ Status: '1' }), 'Active');
    assert.equal(st.projectStatusWord({ Status: 'Completed' }), 'Completed');
    assert.equal(st.projectStatusWord({ Status: 7 }), '7');
    assert.equal(st.projectStatusWord({}), '');
    const row = { Status: 1 };
    assert.equal(st.withProjectStatus(row).Status, 'Active');
    assert.equal(row.Status, 1, 'the stored row is untouched');
  });

  it('a tab or filter finds the words, StatusName and the number (as text, which Mongoose leaves alone)', () => {
    const f = st.projectStatusFilter('Active');
    assert.deepEqual(f.$or, [{ Status: 'Active' }, { StatusName: 'Active' }, { $expr: { $eq: [{ $toString: '$Status' }, '1'] } }]);
    const plain = st.projectStatusFilter('Something');
    assert.deepEqual(plain.$or, [{ Status: 'Something' }, { StatusName: 'Something' }]);
  });

  it('the project list uses it for rows, tabs and the Status filter', () => {
    const p = cfg.project;
    assert.equal(p.displayRow({ Status: 1 }).Status, 'Active');
    assert.ok(p.tabMatch('Active').$or);
    assert.equal(p.tabMatch('all'), null);
    assert.ok(p.filters.find((f) => f.field === 'Status').match('Completed').$or);
  });

  it('the list controller hands tabs and select filters to the model', () => {
    const src = read('mongoose/controllers/listController.js');
    assert.match(src, /config\.tabMatch\(activeTab, model\)/);
    assert.match(src, /typeof fc\.match === 'function' \? fc\.match\(/);
    assert.match(src, /config\.displayRow\(row\)/);
  });
});

describe('money statuses', () => {
  it('invoice and purchase tabs use Unpaid, which KashFlow stores, not Outstanding', () => {
    for (const m of ['invoice', 'purchase']) {
      const values = cfg[m].tabsValues.map((t) => t.value);
      assert.ok(values.includes('Unpaid'), m);
      assert.ok(!values.includes('Outstanding'), m);
      const sel = cfg[m].filters.find((f) => f.field === 'Status');
      assert.ok(sel.options.some((o) => o.value === 'Unpaid'));
      assert.deepEqual(sel.match('Paid'), { Status: 'Paid' });
    }
    assert.deepEqual(cfg.invoice.tabMatch('Unpaid'), { Status: { $in: [...st.UNPAID_STATUSES] } });
    assert.equal(cfg.invoice.tabMatch('Paid'), null);
  });
});

describe('View all, filtered', () => {
  it('linkToList builds the list address with its query', () => {
    assert.equal(links.linkToList('invoice', { f_customer: 'AB 1' }), '/invoices?f_customer=AB%201');
    assert.equal(links.linkToList('purchase'), '/purchases');
  });

  it('customer, supplier and project pages link to their own rows', () => {
    const rel = (m, key) => cfg[m].page.related.find((r) => r.key === key);
    assert.equal(rel('customer', 'invoices').viewAll({ Code: 'C1', Id: 5 }), '/invoices?f_customer=C1');
    assert.equal(rel('customer', 'quotes').viewAll({ Code: 'C1' }), '/quotes?f_customer=C1');
    assert.equal(rel('customer', 'projects').viewAll({ Code: 'C1' }), '/projects?f_customer=C1');
    assert.equal(rel('supplier', 'purchases').viewAll({ Code: 'S1' }), '/purchases?f_supplier=S1');
    for (const k of ['invoices', 'purchases', 'quotes', 'sites']) {
      assert.match(rel('project', k).viewAll({ Number: 42 }), new RegExp(`^/${k}\\?f_project=42$`));
    }
  });

  it('a key filter finds rows by the parent code or id; unknown finds nothing', async () => {
    const db = { REST: { customer: model([{ Code: 'C1', Id: 5 }]) } };
    const fc = cfg.invoice.filters.find((f) => f.field === 'customer');
    assert.deepEqual(await lc.keyFilter(fc, 'C1', db), { $or: [{ CustomerCode: 'C1' }, { CustomerId: 5 }] });
    // Not in the customer list: still the rows carrying the code itself
    assert.deepEqual(await lc.keyFilter(fc, 'ZZ', db), { CustomerCode: 'ZZ' });
  });

  it('a project key matches the job number on the record or its lines, numbers only', async () => {
    const fc = cfg.purchase.filters.find((f) => f.field === 'project');
    assert.deepEqual(await lc.keyFilter(fc, '42', {}), { $or: [{ ProjectNumber: 42 }, { 'LineItems.ProjectNumber': 42 }] });
    assert.deepEqual(await lc.keyFilter(fc, 'abc', {}), { _id: { $in: [] } });
  });

  it('a site key looks the project up by number and matches its _id', async () => {
    const db = { REST: { project: model([{ Number: 42, _id: 'p42' }], { numberPaths: ['Number'] }) } };
    const fc = cfg.site.filters.find((f) => f.field === 'project');
    assert.deepEqual(await lc.keyFilter(fc, '42', db), { projectId: 'p42' });
    assert.deepEqual(await lc.keyFilter(fc, '9', db), { _id: { $in: [] } });
    assert.deepEqual(await lc.keyFilter(fc, 'x', db), { _id: { $in: [] } });
  });

  it('key filters stay out of the filter panel, like ref filters', () => {
    const table = read('mongoose/views/tailwindcss/partials/listTable.ejs');
    assert.match(table, /f\.type !== 'ref' && f\.type !== 'key'/);
    assert.match(table, /\(f\.type === 'ref' \|\| f\.type === 'key'\) && _rq/);
  });
});

describe('line items and the project page', () => {
  it('invoice and quote pages name the lines\' project and nominal, as purchases do', async () => {
    const db = { REST: {
      project: model([{ uuid: '6f1c2b3a-4d5e-4f60-8a7b-9c0d1e2f3a4b', Number: 42, Name: 'Job' }]),
      nominal: model([{ Code: 9101, Name: 'Sales' }]),
    } };
    const item = { LineItems: [{ ProjectNumber: 42, NominalCode: 9101 }, { ProjectNumber: 0 }] };
    const r = await refs.lineItemRefs(item, { user: { role: 'admin' } }, db);
    assert.equal(r.lineItemProjects[42].name, 'Job');
    assert.equal(r.lineItemProjects[42].href, '/projects/6f1c2b3a-4d5e-4f60-8a7b-9c0d1e2f3a4b');
    assert.equal(r.lineItemNominals[9101], 'Sales');
    const sub = await refs.lineItemRefs(item, { user: { role: 'subcontractor' } }, db);
    assert.equal(sub.lineItemProjects[42].href, null);
    const src = read('mongoose/config/listControllerConfig.js');
    assert.equal((src.match(/\.\.\.\(await lineItemRefs\(item, req\)\)/g) || []).length, 2);
    assert.match(src, /await lineItemRefs\(item, req\);/);
  });

  it('the project page shows its invoices, purchases, quotes and sites', () => {
    const keys = cfg.project.page.related.map((r) => r.key);
    assert.deepEqual(keys, ['invoices', 'purchases', 'quotes', 'sites']);
  });

  it('the customer page reads its projects\' status in words', () => {
    assert.match(read('mongoose/config/listControllerConfig.js'), /relatedProjects: \(relatedProjects \|\| \[\]\)\.map\(withProjectStatus\)/);
  });
});

describe('money', () => {
  it('reads en-GB: thousands separators, minus before the pound sign', () => {
    assert.equal(money.formatCurrency(1200), '£1,200.00');
    assert.equal(money.formatCurrency(1234567.891), '£1,234,567.89');
    assert.equal(money.formatCurrency(-50.1), '-£50.10');
    assert.equal(money.formatCurrency(null), '£0.00');
  });

  it('no page builds its own £ with toFixed(2)', () => {
    const files = [];
    const walk = (dir) => {
      for (const e of fs.readdirSync(path.join(root, dir), { withFileTypes: true })) {
        const p = path.join(dir, e.name);
        if (e.isDirectory()) walk(p);
        else if (/\.(js|ejs)$/.test(e.name)) files.push(p);
      }
    };
    ['mongoose', 'services'].forEach(walk);
    const pattern = /£(\$\{|<%=)[^}%]*toFixed\(2\)|'£' *\+[^;\n]*toFixed\(2\)/;
    assert.deepEqual(files.filter((f) => pattern.test(read(f))), []);
  });
});

describe('Edit CIS Details from a supplier page', () => {
  it('links with the supplier picked, and the form preselects it', async () => {
    const action = cfg.supplier.page.actions.find((a) => a.label === 'Edit CIS Details');
    assert.equal(action.href({ uuid: 'abc' }), '/subcontractor/assign?supplier=abc');
    const html = await ejs.renderFile(path.join(root, 'mongoose/views/tailwindcss/supplier/assignSubcontractor.ejs'), {
      title: 't', csrfToken: 'x', suppliers: [{ uuid: 'u1', Name: 'One', Code: 'A' }, { uuid: 'u2', Name: 'Two', Code: 'B' }], selectedSupplier: 'u2',
    }, { views: [path.join(root, 'mongoose/views')] });
    assert.match(html, /value="u2" selected/);
    assert.doesNotMatch(html, /value="u1" selected/);
  });

  it('saving returns to the supplier page (the fields it writes are cisDetailsOwnership.test.js)', () => {
    const src = read('mongoose/controllers/subcontractorController.js');
    assert.match(src, /res\.redirect\(linkTo\("supplier", \{ uuid: req\.params\.uuid \}\)\)/);
  });
});

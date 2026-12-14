/**
 * tests/labelsAndUuids.test.js
 *
 * 6.199.1:
 *   - Labels: a nested field reads as its own part ("Expiry Date", not
 *     "Right To Work.Expiry Date"), short forms read in capitals ("MOT"), and
 *     fixed choices stored as slugs read as words ("Birth certificate"), in
 *     section pop-ups, on cards and on the generic form.
 *   - Records whose stored uuid isn't a uuid: linkTo never builds a broken
 *     address, the address router finds a record by _id, and a start-up repair
 *     gives each such record a fresh uuid.
 *   - A record's documents are listed from the file store, where uploads go.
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
const VIEWS = path.join(root, 'mongoose', 'views', 'tailwindcss');

let fm; let h; let linkService; let slugService; let repair;
before(async () => {
  fm = await imp('mongoose/services/fieldModelService.js');
  h = await imp('tests/helpers/recordPage.js');
  await h.loadModels();
  linkService = await imp('services/linkService.js');
  slugService = await imp('mongoose/services/slugService.js');
  repair = await imp('mongoose/services/uuidRepairService.js');
});

describe('field labels', () => {
  it('a nested field reads as its own part', () => {
    assert.equal(fm.defaultLabel('rightToWork.expiryDate'), 'Expiry Date');
    assert.equal(fm.defaultLabel('address.line1'), 'Line 1');
    assert.equal(fm.defaultLabel('customDetails.gateCode'), 'Gate Code');
  });

  it('short forms read in capitals, and a link reads as the record', () => {
    assert.equal(fm.defaultLabel('motCertificateNumber'), 'MOT Certificate Number');
    assert.equal(fm.defaultLabel('VATNumber'), 'VAT Number');
    assert.equal(fm.defaultLabel('payroll.niNumber'), 'NI Number');
    assert.equal(fm.defaultLabel('ir35'), 'IR35');
    assert.equal(fm.defaultLabel('projectId', true), 'Project');
    assert.equal(fm.defaultLabel('docId'), 'Doc ID');
  });

  it('fixed choices stored as slugs read as words; ones written for people stay', () => {
    assert.equal(fm.optionLabel('birth-certificate'), 'Birth certificate');
    assert.equal(fm.optionLabel('share-code'), 'Share code');
    assert.equal(fm.optionLabel('in_progress'), 'In progress');
    assert.equal(fm.optionLabel('inApp'), 'In app');
    assert.equal(fm.optionLabel('In Progress'), 'In Progress');
    assert.equal(fm.optionLabel('Paid'), 'Paid');
    assert.deepEqual(fm.optionLabelsFor('kind', ['a-b', null, ''], { optionLabels: { kind: { 'a-b': 'Own words' } } }), { 'a-b': 'Own words' });
  });

  it('no section pop-up anywhere shows a dotted label or a slug choice', async () => {
    const { mdb, sections } = await h.loadModels();
    const bad = [];
    for (const ns of ['INTERNAL', 'REST']) {
      for (const [name, Model] of Object.entries(mdb[ns])) {
        if (!Model?.schema) continue;
        const config = fm.mergedConfigFor(name);
        const { fields } = fm.fieldModel(Model, config);
        for (const s of sections.sectionsOf(Model, config)) {
          for (const k of sections.sectionFieldKeys(Model, config, s)) {
            const d = fields[k];
            if (!d) continue;
            if (/\w\.\w/.test(d.label)) bad.push(`${name}.${k}: ${d.label}`);
            for (const [v, l] of Object.entries(d.optionLabels || {})) if (/^[a-z]+[-_][a-z]/.test(l)) bad.push(`${name}.${k}: ${v} → ${l}`);
          }
        }
      }
    }
    assert.deepEqual(bad, []);
  });

  it("the employee's Right to work pop-up has plain labels and choices", async () => {
    const { mdb } = await h.loadModels();
    const Model = mdb.INTERNAL.employee;
    const { fields } = fm.fieldModel(Model, fm.mergedConfigFor('employee'));
    assert.equal(fields['rightToWork.documentType'].label, 'Document type');
    assert.equal(fields['rightToWork.expiryDate'].label, 'Right to work expires (leave blank if unlimited)');
    const html = await ejs.renderFile(path.join(VIEWS, 'partials', 'section', '_field.ejs'), {
      f: fields['rightToWork.documentType'], value: 'share-code', config: {}, referenceData: {}, fieldErrors: {},
    });
    assert.match(html, /<option value="birth-certificate"\s*>Birth certificate<\/option>/);
    assert.match(html, /<option value="share-code" selected>Share code<\/option>/);
    assert.match(html, />Document type</);
    const shown = await ejs.renderFile(path.join(VIEWS, 'partials', 'section', '_display.ejs'), {
      f: fields['rightToWork.documentType'], value: 'birth-certificate', linkTo: linkService.linkTo,
    });
    assert.equal(shown.trim(), 'Birth certificate');
  });

  it('the generic form shows choice labels too', () => {
    const src = fs.readFileSync(path.join(VIEWS, 'partials', '_formField.ejs'), 'utf8');
    assert.equal((src.match(/field\.optionLabels && field\.optionLabels\[option\]/g) || []).length, 2);
  });

  it('a config may name its choices (optionLabels is a known key)', async () => {
    const src = fs.readFileSync(path.join(root, 'mongoose', 'services', 'configValidatorService.js'), 'utf8');
    assert.equal((src.match(/'optionLabels'/g) || []).length, 2);
  });
});

describe('records whose uuid is not a uuid', () => {
  const U = '0a1b2c3d-1111-4222-8333-444455556666';
  const OID = '64a1b2c3d4e5f60718293a4b';
  const junk = `${String.fromCharCode(26)}${String.fromCharCode(0xfffd)}x`;

  it('linkTo goes by _id, else to the list, never to a broken address', () => {
    const { linkTo } = linkService;
    assert.equal(linkTo('user', U), `/users/${U}`);
    assert.equal(linkTo({ model: 'user', uuid: junk, _id: OID }), `/users/${OID}`);
    assert.equal(linkTo('user', junk), '/users');
    assert.equal(linkTo('user', junk, 'update', { section: 'account' }), '/users');
    assert.doesNotMatch(linkTo('user', junk), /%1A|%EF%BF%BD/);
  });

  it('the address router finds a record by its _id', async () => {
    const calls = [];
    const Model = {
      schema: { path: (p) => (p === 'slug' ? {} : null) },
      findOne: (q) => {
        calls.push(q);
        const row = q._id === OID ? { uuid: junk, slug: null } : null;
        return { lean: async () => row, setOptions() { return this; } };
      },
    };
    const found = await slugService.findByRef(Model, OID);
    assert.equal(found.via, 'id');
    assert.equal(found.item.uuid, junk);
  });

  it('the address router encodes the uuid it rewrites to', () => {
    const src = fs.readFileSync(path.join(root, 'mongoose', 'routes', 'addressRoutes.js'), 'utf8');
    assert.match(src, /`\/\$\{seg\}\/\$\{action\}\/\$\{encodeURIComponent\(uuid\)\}`/);
  });

  it('start-up gives each bad record a fresh uuid, once, and leaves good ones alone', async () => {
    const rows = [
      { _id: 1, uuid: U },
      { _id: 2, uuid: junk },
      { _id: 3 },
      { _id: 4, uuid: '' },
    ];
    const isBad = (r) => !(typeof r.uuid === 'string' && repair.UUID_LIKE.test(r.uuid));
    const collection = {
      find: () => ({ toArray: async () => rows.filter(isBad).map((r) => ({ ...r })) }),
      updateOne: async (q, u) => {
        const r = rows.find((x) => x._id === q._id && isBad(x));
        if (!r) return { modifiedCount: 0 };
        Object.assign(r, u.$set);
        return { modifiedCount: 1 };
      },
    };
    const Model = { collection, schema: { path: (p) => (p === 'uuid' ? { instance: 'String' } : null) } };
    let n = 0;
    const newUuid = () => `00000000-0000-4000-8000-00000000000${++n}`;
    const first = await repair.repairBadUuids({ thing: Model, noUuid: { collection, schema: { path: () => null } } }, { newUuid });
    assert.deepEqual(first, { thing: 3 });
    assert.equal(rows[0].uuid, U);
    assert.ok(rows.every((r) => repair.isUuid(r.uuid)));
    assert.deepEqual(await repair.repairBadUuids({ thing: Model }, { newUuid }), {});
  });

  it('logs a bad value printably', () => {
    assert.equal(repair.describeBadUuid(undefined), '(none)');
    assert.match(repair.describeBadUuid(junk), /\\u001a\\ufffdx/);
  });

  it('runs at start-up before the slug book is filled', () => {
    const src = fs.readFileSync(path.join(root, 'app.js'), 'utf8');
    const a = src.indexOf('repairBadUuids(mdb.INTERNAL)');
    const b = src.indexOf('backfillSlugs(mdb.INTERNAL)');
    assert.ok(a > 0 && b > a);
  });
});

describe('record documents', () => {
  it('are listed from the file store, where uploads go, not public/', () => {
    const src = fs.readFileSync(path.join(root, 'mongoose', 'controllers', 'CRUDController.js'), 'utf8');
    assert.match(src, /fileStorage\.getRecordDir\(modelName, dirName\)/);
    assert.doesNotMatch(src, /"\.\.\/\.\.\/public",\s*\n\s*modelName/);
    assert.match(src, /err\.code !== "ENOENT"/);
  });

  it('a document folder under a bad uuid moves with the repair', async () => {
    const fileStorage = (await imp('services/fileStorage.js')).default;
    const model = `uuidrepairprobe${process.pid}`;
    const dir = fileStorage.getRecordDir(model, 'oldref');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'a.txt'), 'x');
    const rows = [{ _id: 9, uuid: 'oldref' }];
    const collection = {
      find: () => ({ toArray: async () => rows.filter((r) => !repair.isUuid(r.uuid)).map((r) => ({ ...r })) }),
      updateOne: async (q, u) => { Object.assign(rows[0], u.$set); return { modifiedCount: 1 }; },
    };
    const NEW = '00000000-0000-4000-8000-0000000000aa';
    try {
      await repair.repairBadUuids({ [model]: { collection, schema: { path: () => ({ instance: 'String' }) } } }, { newUuid: () => NEW });
      assert.ok(fs.existsSync(path.join(fileStorage.getRecordDir(model, NEW), 'a.txt')));
      assert.ok(!fs.existsSync(dir));
    } finally {
      fs.rmSync(fileStorage.getModelDir(model), { recursive: true, force: true });
    }
  });
});

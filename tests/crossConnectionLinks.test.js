import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { listPathFor } from '../mongoose/services/listPathService.js';
import crudConfig from '../mongoose/config/CRUDControllerConfig.js';

// Some models import the encryption service, which needs a key at load time.
if (!process.env.ENCRYPTION_KEY) process.env.ENCRYPTION_KEY = 'test-key-for-unit-tests-only';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const modelsDir = path.join(root, 'mongoose', 'models', 'mongoose');

async function modelNames(ns) {
  const out = [];
  for (const f of fs.readdirSync(path.join(modelsDir, ns)).filter((x) => x.endsWith('.js'))) {
    const mod = await import(pathToFileURL(path.join(modelsDir, ns, f)).href);
    const m = mod.default ?? mod;
    if (m?.modelName && m?.schema) out.push(m);
  }
  return out;
}

function jsFiles(dir) {
  const out = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) { if (!['node_modules', 'models'].includes(e.name)) out.push(...jsFiles(p)); }
    else if (e.name.endsWith('.js')) out.push(p);
  }
  return out;
}

describe('populate across connections', () => {
  // Each namespace has its own connection, so populating a REST model (supplier,
  // project…) by its ref name from an INTERNAL or PAPERLESS model throws
  // MissingSchemaError. This took /inductions/record, /rams/brief and /daily down
  // with a 500 whenever subcontractors were on the page.
  it('names the model whenever an INTERNAL/PAPERLESS field refers to a REST model', async () => {
    const rest = new Set((await modelNames('REST')).map((m) => m.modelName.toLowerCase()));
    const fields = new Set();
    for (const ns of ['INTERNAL', 'PAPERLESS']) {
      for (const m of await modelNames(ns)) {
        m.schema.eachPath((p, st) => {
          const ref = st.options?.ref ?? st.embeddedSchemaType?.options?.ref;
          if (typeof ref === 'string' && rest.has(ref.toLowerCase())) fields.add(p.split('.').pop());
        });
      }
    }
    assert.ok(fields.has('assignedSubcontractors'), 'expected assignment.assignedSubcontractors to be found');

    const offenders = [];
    for (const file of [...jsFiles(path.join(root, 'mongoose')), ...jsFiles(path.join(root, 'services'))]) {
      const src = fs.readFileSync(file, 'utf8');
      for (const f of fields) {
        const bare = new RegExp(`\\.populate\\(\\s*['"\`]${f}['"\`]`, 'g');
        const obj = new RegExp(`\\.populate\\(\\s*\\{[^}]*path:\\s*['"\`]${f}['"\`][^}]*\\}`, 'g');
        for (const m of src.matchAll(bare)) offenders.push(`${path.relative(root, file)}: ${m[0]}`);
        for (const m of src.matchAll(obj)) if (!/model\s*:/.test(m[0])) offenders.push(`${path.relative(root, file)}: ${m[0]}`);
      }
    }
    assert.deepEqual(offenders, []);
  });
});

describe('list addresses', () => {
  it("keeps the email outbox list off the bell's /notifications page", () => {
    assert.notEqual(listPathFor('notification'), '/notifications');
    assert.equal(listPathFor('notification'), '/admin/notifications');
  });

  it('links an attendance record to its assignment at a route that exists', () => {
    const link = crudConfig.attendance.fieldTransforms.siteAssignmentId.linkTo({ uuid: 'abc' });
    assert.equal(link, '/assignments/abc');
  });
});

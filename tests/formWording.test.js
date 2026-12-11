import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import mongoose from 'mongoose';
import ejs from 'ejs';
import { collapseTickBoxes, createTitle } from '../mongoose/controllers/CRUDController.js';

/**
 * The shared form field speaks to the person filling it in: no "(optional)",
 * no "(default: false)", and a yes/no question is a tick box, not a
 * True/False dropdown. Defaults are simply filled in.
 */

const VIEWS = path.resolve('mongoose/views/tailwindcss');

const render = (field, formData = {}, key = 'thing') => ejs.renderFile(path.join(VIEWS, 'partials/_formField.ejs'), {
  key, field: { label: 'Thing', ...field },
  formData, referenceData: {}, readOnly: false, showTips: true, config: {}, groupPrefix: null,
  fieldErrors: {}, linkTo: () => '#',
});

describe('_formField label wording', () => {
  it('does not mark a field that may be left empty as "(optional)"', async () => {
    const html = await render({ type: 'String' });
    assert.doesNotMatch(html, /\(optional\)/);
  });

  it('still marks a required field with the asterisk', async () => {
    const html = await render({ type: 'String', required: true });
    assert.match(html, /<span[^>]*aria-hidden="true">\*<\/span>/);
  });

  it('does not print the default beside the label', async () => {
    for (const field of [
      { type: 'Boolean', default: false },
      { type: 'Number', default: 0 },
      { type: 'String', default: 'Raised', enum: ['Raised', 'Closed'] },
      { type: 'String', default: '1257L' },
    ]) {
      const html = await render(field);
      assert.doesNotMatch(html, /\(default/i, JSON.stringify(field));
      assert.doesNotMatch(html, /Default:/, JSON.stringify(field));
    }
  });
});

describe('_formField defaults are filled in', () => {
  it('selects the default choice on an empty form', async () => {
    const html = await render({ type: 'String', default: 'Raised', enum: ['Raised', 'Closed'] });
    assert.match(html, /<option value="Raised" selected>/);
  });

  it('keeps a chosen value over the default', async () => {
    const html = await render({ type: 'String', default: 'Raised', enum: ['Raised', 'Closed'] }, { thing: 'Closed' });
    assert.match(html, /<option value="Closed" selected>/);
    assert.doesNotMatch(html, /<option value="Raised" selected>/);
  });

  it('does not bring the default back when the value was cleared', async () => {
    const html = await render({ type: 'String', default: '1257L' }, { thing: '' });
    assert.match(html, /<input[^>]*type="text"[^>]*value=""/s);
  });

  it('fills a text default in as the value', async () => {
    const html = await render({ type: 'String', default: '1257L' });
    assert.match(html, /<input[^>]*type="text"[^>]*value="1257L"/s);
  });

  it('fills a number default in as the value', async () => {
    const html = await render({ type: 'Number', default: 5 });
    assert.match(html, /<input[^>]*type="number"[^>]*value="5"/s);
  });
});

describe('_formField yes/no', () => {
  it('is a tick box when the field has a yes/no default', async () => {
    const html = await render({ type: 'Boolean', default: false });
    assert.match(html, /<input[^>]*type="checkbox"[^>]*id="thing"[^>]*name="thing"[^>]*value="true"/s);
    assert.doesNotMatch(html, /<select/);
    assert.doesNotMatch(html, />\s*(True|False)\s*</);
  });

  it('sends "false" when the box is left unticked', async () => {
    const html = await render({ type: 'Boolean', default: false });
    const hidden = html.indexOf('<input type="hidden" name="thing" value="false">');
    assert.ok(hidden > -1, 'hidden false input present');
    assert.ok(hidden < html.indexOf('type="checkbox"'), 'hidden input comes before the tick box');
  });

  it('is unticked for false and ticked for true', async () => {
    assert.doesNotMatch(await render({ type: 'Boolean', default: false }), /type="checkbox"[^>]*checked/s);
    assert.match(await render({ type: 'Boolean', default: false }, { thing: true }), /type="checkbox"[^>]*checked/s);
    assert.match(await render({ type: 'Boolean', default: false }, { thing: 'true' }), /type="checkbox"[^>]*checked/s);
  });

  it('starts ticked when the default is yes, and stays unticked once saved as no', async () => {
    assert.match(await render({ type: 'Boolean', default: true }), /type="checkbox"[^>]*checked/s);
    assert.doesNotMatch(await render({ type: 'Boolean', default: true }, { thing: false }), /type="checkbox"[^>]*checked/s);
  });

  it('keeps a three-way choice, worded Yes and No, when there is no default', async () => {
    const html = await render({ type: 'Boolean' });
    assert.match(html, /<option value="true"[^>]*>Yes<\/option>/);
    assert.match(html, /<option value="false"[^>]*>No<\/option>/);
    assert.doesNotMatch(html, />\s*(True|False)\s*</);
  });
});

describe('collapseTickBoxes', () => {
  const Model = mongoose.model(`TickBox${Math.random().toString(36).slice(2)}`, new mongoose.Schema({
    done: { type: Boolean, default: false },
    policy: { includes: { type: Boolean, default: true } },
    tags: [String],
  }));

  it('reads a ticked box (hidden "false" then "true") as "true"', () => {
    assert.deepEqual(collapseTickBoxes(Model, { done: ['false', 'true'] }), { done: 'true' });
  });

  it('leaves an unticked box as "false"', () => {
    assert.deepEqual(collapseTickBoxes(Model, { done: 'false' }), { done: 'false' });
  });

  it('handles a tick box inside a group', () => {
    assert.deepEqual(collapseTickBoxes(Model, { policy: { includes: ['false', 'true'] } }), { policy: { includes: 'true' } });
  });

  it('leaves other lists alone', () => {
    assert.deepEqual(collapseTickBoxes(Model, { tags: ['a', 'b'] }), { tags: ['a', 'b'] });
  });
});

describe('createTitle', () => {
  it('uses the action wording a model sets', () => {
    assert.equal(createTitle({ createTitle: 'Record sickness', title: 'Sickness Absence' }, 'absenceRecord'), 'Record sickness');
  });

  it('falls back to "Create" and the singular title', () => {
    assert.equal(createTitle({ title: 'Employees' }, 'employee'), 'Create Employee');
  });
});

describe('every generic form', () => {
  it('has no "(optional)", no printed default and no True/False dropdown on any field', async () => {
    process.env.ENCRYPTION_KEY ||= 'test-key';
    const fm = await import('../mongoose/services/fieldModelService.js');
    const conn = mongoose.createConnection();
    const dir = path.resolve('mongoose/models/mongoose/INTERNAL');
    let fields = 0;
    let tickBoxes = 0;
    for (const f of fs.readdirSync(dir).filter((n) => n.endsWith('.js'))) {
      const { modelName, schema } = (await import(pathToFileURL(path.join(dir, f)).href)).default;
      const config = fm.mergedConfigFor(modelName);
      const formFields = fm.formSchema(conn.model(modelName, schema), config);
      for (const [key, field] of Object.entries(formFields)) {
        if (field.ref || field.isSubdoc) continue; // pickers need live options; not what this guards
        const html = await ejs.renderFile(path.join(VIEWS, 'partials/_formField.ejs'), {
          key, field, formData: {}, referenceData: {}, readOnly: false, showTips: true, config, groupPrefix: null,
          fieldErrors: {}, linkTo: () => '#',
        });
        const where = `${modelName}.${key}`;
        assert.doesNotMatch(html, /\(optional\)/, where);
        assert.doesNotMatch(html, /\(default|Default:/, where);
        assert.doesNotMatch(html, />\s*(True|False)\s*</, where);
        fields += 1;
        if (/type="checkbox"[^>]*value="true"/s.test(html)) tickBoxes += 1;
      }
    }
    assert.ok(fields > 300, `rendered ${fields} fields`);
    assert.ok(tickBoxes > 20, `rendered ${tickBoxes} tick boxes`);
  });

  it('the starter and leaver checklist steps are tick boxes', async () => {
    const fm = await import('../mongoose/services/fieldModelService.js');
    const { default: { schema } } = await import('../mongoose/models/mongoose/INTERNAL/employeeChecklist.js');
    const Model = mongoose.createConnection().model('employeeChecklist', schema);
    const field = fm.formSchema(Model, fm.mergedConfigFor('employeeChecklist')).ppeIssued;
    const html = await render(field, {}, 'ppeIssued');
    assert.match(html, /type="checkbox"[^>]*id="ppeIssued"/s);
    assert.doesNotMatch(html, /<select/);
  });
});

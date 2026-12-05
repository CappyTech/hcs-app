import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import ejs from 'ejs';
import mongoose from 'mongoose';
import {
  describeValidationError,
  validateForForm,
  refModelFor,
  humanName,
} from '../mongoose/controllers/CRUDController.js';
import { pluralTitle } from '../mongoose/controllers/listController.js';

/**
 * Problems found driving every generic create form in a local Docker run:
 * rules and unique indexes that reached the person as a 500 page, list items
 * labelled "0", camelCase refs with no picker, and raw model keys as titles.
 */

const modelFor = (schema) => mongoose.model(`Robust${Math.random().toString(36).slice(2)}`, schema);

describe('describeValidationError: duplicate values', () => {
  it('names the field a unique index refused', () => {
    const err = Object.assign(new Error('E11000 duplicate key'), { code: 11000, keyValue: { phoneNumber: '07700900123' } });
    const { errors, fieldErrors } = describeValidationError(err, { phoneNumber: { label: 'Phone Number' } });
    assert.deepEqual(fieldErrors, { phoneNumber: 'Phone Number is already used by another record. Use a different value.' });
    assert.equal(errors.length, 1);
  });

  it('still says something when the index gives no field', () => {
    const err = Object.assign(new Error('E11000'), { code: 11000 });
    const { errors } = describeValidationError(err, {});
    assert.deepEqual(errors, ['A record with these details already exists.']);
  });
});

describe('describeValidationError: list items', () => {
  it('names the list rather than the item index, keyed by the list field', () => {
    const Model = modelFor(new mongoose.Schema({
      pinned: [{ type: String, validate: { validator: (v) => v.startsWith('/'), message: '{PATH} is invalid ({VALUE}).' } }],
    }));
    const err = new Model({ pinned: ['nope'] }).validateSync();
    const { fieldErrors } = describeValidationError(err, { pinned: { label: 'Pinned' } });
    assert.deepEqual(Object.keys(fieldErrors), ['pinned']);
    assert.match(fieldErrors.pinned, /^Pinned is invalid/);
  });
});

describe('validateForForm', () => {
  it("turns a pre('validate') rule's plain Error into a ValidationError", async () => {
    const schema = new mongoose.Schema({ a: String, b: String });
    schema.pre('validate', function (next) {
      if (this.a && this.b) return next(new Error('Choose a or b, not both.'));
      next();
    });
    const Model = modelFor(schema);
    await assert.rejects(validateForForm(new Model({ a: '1', b: '2' })), (err) => {
      assert.equal(err.name, 'ValidationError');
      assert.deepEqual(describeValidationError(err, {}).errors, ['Choose a or b, not both.']);
      return true;
    });
  });

  it('passes a real ValidationError through unchanged', async () => {
    const Model = modelFor(new mongoose.Schema({ name: { type: String, required: true } }));
    await assert.rejects(validateForForm(new Model({})), (err) => {
      assert.equal(err.name, 'ValidationError');
      assert.ok(err.errors.name);
      return true;
    });
  });

  it('resolves for a valid document', async () => {
    const Model = modelFor(new mongoose.Schema({ name: String }));
    await validateForForm(new Model({ name: 'ok' }));
  });
});

describe('refModelFor', () => {
  const fake = { find() {} };
  const db = { REST: {}, INTERNAL: { payrollRun: fake, employee: { find() {} } }, PAPERLESS: {} };

  it('finds a camelCase model from the lowercased ref the form schema holds', () => {
    assert.equal(refModelFor('payrollrun', db), fake);
  });

  it('prefers an exact match and returns null for an unknown ref', () => {
    assert.equal(refModelFor('employee', db), db.INTERNAL.employee);
    assert.equal(refModelFor('nothing', db), null);
    assert.equal(refModelFor(null, db), null);
  });
});

describe('default titles', () => {
  it('spaces a model key for a form title', () => {
    assert.equal(humanName('AccidentReport'), 'Accident Report');
    assert.equal(humanName('Employee'), 'Employee');
  });

  it('pluralises a model key for a list title', () => {
    assert.equal(pluralTitle('bankMatch'), 'Bank Matches');
    assert.equal(pluralTitle('accidentReport'), 'Accident Reports');
    assert.equal(pluralTitle('gdprRequest'), 'Gdpr Requests');
    assert.equal(pluralTitle('bankSignOff'), 'Bank Sign Offs');
    assert.equal(pluralTitle('policy'), 'Policies');
  });
});

describe('_formField read-only lists', () => {
  const VIEWS = path.resolve('mongoose/views/tailwindcss');
  const renderReadOnly = (key, value, field = {}) => ejs.renderFile(path.join(VIEWS, 'partials/_formField.ejs'), {
    key, field: { label: key, type: 'Array', ...field },
    formData: { [key]: value }, referenceData: {}, readOnly: true, showTips: false, config: {}, groupPrefix: null,
  });

  it('renders a list of words (it threw "_isPlainObjectRow is not defined")', async () => {
    const html = await renderReadOnly('actions', ['open', 'close']);
    assert.match(html, /open/);
  });

  it('renders a list of rows as a table', async () => {
    const html = await renderReadOnly('bankLines', [{ amount: 12.5, description: 'Fuel' }]);
    assert.match(html, /<table/);
    assert.match(html, /Fuel/);
  });
});

describe('_formField placeholder', () => {
  it("doesn't print a default that is a function", async () => {
    const html = await ejs.renderFile(path.resolve('mongoose/views/tailwindcss/partials/_formField.ejs'), {
      key: 'conditions', field: { label: 'Conditions', type: 'Mixed', default: () => ({}) },
      formData: {}, referenceData: {}, readOnly: false, showTips: true, config: {}, groupPrefix: null,
    });
    assert.doesNotMatch(html, /=&gt;|=>/);
  });
});

describe('onlyPages', () => {
  it('drops a page the payroll mode hides (My pay outside Staffology mode)', async () => {
    const { onlyPages } = await import('../services/routeInventoryService.js');
    const { isStaffologyMode } = await import('../services/staffologyModeService.js');
    const kept = onlyPages(['/help', '/my-pay'], {});
    assert.ok(kept.includes('/help'));
    assert.equal(kept.includes('/my-pay'), isStaffologyMode());
  });
});

describe('validateForForm: infrastructure errors', () => {
  it('lets a database failure in a hook through unchanged', async () => {
    const schema = new mongoose.Schema({ a: String });
    schema.pre('validate', function (next) {
      const err = new Error('connection refused');
      err.name = 'MongoNetworkError';
      next(err);
    });
    const Model = modelFor(schema);
    await assert.rejects(validateForForm(new Model({ a: '1' })), { name: 'MongoNetworkError' });
  });
});

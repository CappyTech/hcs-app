// The generic create/update forms: a list of fixed choices (emailType.channels)
// gets tick boxes, and a plain list of strings typed as "a, b" is split.

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import mongoose from 'mongoose';
import { splitListFields } from '../mongoose/controllers/CRUDController.js';

const schema = new mongoose.Schema({
  channels: { type: [{ type: String, enum: ['email', 'sms', 'inApp'] }] },
  tags: { type: [String] },
  refs: { type: [{ type: mongoose.Schema.Types.ObjectId, ref: 'x' }] },
  name: String,
});
const Model = mongoose.models.crudListFieldsTest || mongoose.model('crudListFieldsTest', schema);

test('splitListFields splits a typed plain list on commas and new lines', () => {
  const out = splitListFields(Model, { tags: 'a, b\nc,, ', name: 'x, y' });
  assert.deepEqual(out.tags, ['a', 'b', 'c']);
  assert.equal(out.name, 'x, y');
});

test('splitListFields leaves fixed-choice lists, refs and arrays alone', () => {
  const out = splitListFields(Model, { channels: 'email', refs: 'abc', tags: ['a, b'] });
  assert.equal(out.channels, 'email');
  assert.equal(out.refs, 'abc');
  assert.deepEqual(out.tags, ['a, b']);
});

test('splitListFields drops the empty tick-box marker, so unticking all saves no choices', () => {
  assert.deepEqual(splitListFields(Model, { channels: [''] }).channels, []);
  assert.deepEqual(splitListFields(Model, { channels: ['', 'inApp'] }).channels, ['inApp']);
  assert.deepEqual(splitListFields(Model, { tags: ['', 'a'] }).tags, ['', 'a'], 'only fixed-choice lists');
});

test('the form field partial renders tick boxes for a list of fixed choices', () => {
  const src = fs.readFileSync(new URL('../mongoose/views/tailwindcss/partials/_formField.ejs', import.meta.url), 'utf8');
  assert.match(src, /field\.enum && field\.isArray/);
  assert.match(src, /type="checkbox" name="<%= fieldName %>\[\]"/);
  assert.match(src, /type="hidden" name="<%= fieldName %>\[\]" value=""/, 'empty marker before the boxes');
});

test('a list without a title column links its first column to the record', () => {
  const src = fs.readFileSync(new URL('../mongoose/views/tailwindcss/partials/listTable.ejs', import.meta.url), 'utf8');
  assert.match(src, /const _linkKey = _hdrs\.some\(h => h\.key === _lf\)/);
  assert.doesNotMatch(src.replace(/const _lf = [^\n]*/, ''), /\blinkField\b(?! !== 'undefined')/);
});

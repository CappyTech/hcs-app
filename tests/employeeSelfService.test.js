import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

/**
 * Three things an employee met on a fresh install, found by signing up and
 * using the app as one:
 *
 * 1. A work day with no location or project reached the 500 page: the
 *    attendance model's pre-validate hook throws a plain Error, which the
 *    submit handler did not recognise. It is now refused on the form.
 * 2. The holiday request form showed an employee the approver's fields
 *    (Status, Review Notes) and a picker of every active colleague. The server
 *    already forced the employee and status; it kept their review notes.
 * 3. Nothing an employee could open linked to holiday requests.
 */

process.env.ENCRYPTION_KEY ||= 'test-key';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const imp = (p) => import(pathToFileURL(path.join(root, p)).href);

const employee = { role: 'employee', employeeId: 'emp1' };
const officeManager = { role: 'employee', employeeId: 'emp1', roles: ['officeManager'] };
const admin = { role: 'admin' };

describe('self-service attendance needs a place for work and training', () => {
  it('refuses work and training with no project or location', async () => {
    const { needsPlace } = await imp('mongoose/controllers/attendanceController.js');
    assert.equal(needsPlace({ type: 'work' }), true);
    assert.equal(needsPlace({ type: 'training' }), true);
  });

  it('accepts a project or a location, and any other type without one', async () => {
    const { needsPlace } = await imp('mongoose/controllers/attendanceController.js');
    assert.equal(needsPlace({ type: 'work', locationId: 'l1' }), false);
    assert.equal(needsPlace({ type: 'work', projectId: 'p1' }), false);
    for (const type of ['sick', 'holiday', 'leave', 'off']) {
      assert.equal(needsPlace({ type }), false, type);
    }
  });

  it('the submit form explains an empty project and location list', () => {
    const view = fs.readFileSync(path.join(root, 'mongoose/views/tailwindcss/attendance/submit.ejs'), 'utf8');
    assert.match(view, /!projects\.length && !locations\.length/);
  });
});

describe('an employee\'s own holiday request', () => {
  it('hides the approver\'s fields and the colleague picker from a plain employee', async () => {
    const crudConfig = (await imp('mongoose/config/CRUDControllerConfig.js')).default;
    const { applyFormHide } = await imp('mongoose/controllers/CRUDController.js');
    const schema = () => ({ employeeId: {}, startDate: {}, endDate: {}, daysRequested: {}, status: {}, reason: {}, reviewNotes: {} });

    const own = applyFormHide(schema(), crudConfig.holidayRequest, { user: employee });
    assert.deepEqual(Object.keys(own), ['startDate', 'endDate', 'daysRequested', 'reason']);

    for (const user of [admin, officeManager]) {
      const full = applyFormHide(schema(), crudConfig.holidayRequest, { user });
      assert.ok(full.employeeId && full.status && full.reviewNotes, `${user.roles || user.role} keeps every field`);
    }
  });

  it('leaves a model with no formHideFields alone', async () => {
    const { applyFormHide } = await imp('mongoose/controllers/CRUDController.js');
    const schema = { a: {}, b: {} };
    assert.deepEqual(Object.keys(applyFormHide(schema, {}, { user: employee })), ['a', 'b']);
  });

  it('the server drops review notes and sets who and status, whatever was posted', async () => {
    const crudConfig = (await imp('mongoose/config/CRUDControllerConfig.js')).default;
    const data = { employeeId: 'someone-else', status: 'approved', reviewNotes: 'Approved by myself', reason: 'Trip' };
    await crudConfig.holidayRequest.beforeCreate(data, { user: employee });
    assert.deepEqual(data, { employeeId: 'emp1', status: 'pending', reason: 'Trip' });
  });

  it('an approver\'s own fields are kept', async () => {
    const crudConfig = (await imp('mongoose/config/CRUDControllerConfig.js')).default;
    const data = { employeeId: 'emp2', status: 'approved', reviewNotes: 'Fine' };
    await crudConfig.holidayRequest.beforeCreate(data, { user: admin });
    assert.deepEqual(data, { employeeId: 'emp2', status: 'approved', reviewNotes: 'Fine' });
  });
});

describe('employees can find holiday requests', () => {
  it('Attendance and User show the holiday tiles to employees only', async () => {
    const tiles = (await imp('mongoose/config/dashboardTilesConfig.js')).default;
    const { canUseTile } = await imp('mongoose/controllers/indexController.js');
    for (const key of ['MyHolidayRequest', 'MyHolidayRequests']) {
      const tile = tiles[key];
      assert.ok(tile.department.includes('attendance') && tile.department.includes('user'), key);
      assert.equal(canUseTile(tile, 'employee'), true, `${key}: employee`);
      for (const role of ['subcontractor', 'client', 'accountant', 'admin']) {
        assert.equal(canUseTile(tile, role), false, `${key}: ${role}`);
      }
    }
  });

  it('the tiles point at what an employee may open', async () => {
    const rbac = (await imp('mongoose/config/rolePermissionsConfig.js')).default;
    const access = rbac.canAccess('employee', 'holidayRequest', 'c');
    assert.equal(access.allowed, true);
    assert.equal(rbac.canAccess('employee', 'holidayRequest', 'l').allowed, true);
  });
});

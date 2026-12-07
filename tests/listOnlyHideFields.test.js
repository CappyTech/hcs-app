import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import listConfig from '../mongoose/config/listControllerConfig.js';
import crudConfig from '../mongoose/config/CRUDControllerConfig.js';
import { lockedFields } from '../mongoose/controllers/CRUDController.js';

// hideFields takes a field off the list AND off the create/edit form (it is
// dropped on save). listOnlyHideFields takes it off the list only.
const formLocks = (model) => lockedFields({ ...(listConfig[model] || {}), ...(crudConfig[model] || {}) });

describe('Fields kept off a list stay on the form', () => {
  it('a vehicle VIN, engine and policy numbers, costs and notes can be entered', () => {
    const locked = formLocks('vehicle');
    for (const f of ['vin', 'engineNumber', 'motCertificateNumber', 'insurancePolicyNumber', 'purchasePrice', 'notes']) {
      assert.ok(!locked.includes(f), `${f} is locked on the vehicle form`);
      assert.ok(listConfig.vehicle.listOnlyHideFields.includes(f), `${f} shows on the vehicle list`);
    }
  });

  it('service, fuel and mileage notes and an assignment description can be entered', () => {
    assert.ok(!formLocks('vehicleService').includes('advisories'));
    assert.ok(!formLocks('vehicleFuelLog').includes('notes'));
    assert.ok(!formLocks('vehicleMileageLog').includes('notes'));
    assert.ok(!formLocks('assignment').includes('description'));
  });
});

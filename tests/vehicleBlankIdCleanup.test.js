// Vehicles stored with vin/engineNumber/insurancePolicyNumber null or blank
// collided in the sparse unique index, so a second vehicle without a VIN
// couldn't be created. The start-up step unsets them and rebuilds any
// non-sparse index.
import { describe, it, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import mdb from '../mongoose/services/mongooseDatabaseService.js';
import cleanup, {
  OPTIONAL_UNIQUE_FIELDS, blankFilter, nonSparseIndexes,
} from '../mongoose/services/vehicleBlankIdCleanup.js';

const original = mdb.INTERNAL?.vehicle;
afterEach(() => { if (mdb.INTERNAL) mdb.INTERNAL.vehicle = original; });

function fakeModel({ modified = {}, indexes = [] } = {}) {
  const calls = { updateMany: [], dropIndex: [], createIndexes: 0 };
  return {
    calls,
    collection: {
      updateMany: async (filter, update) => {
        calls.updateMany.push([filter, update]);
        const field = Object.keys(update.$unset)[0];
        return { modifiedCount: modified[field] || 0 };
      },
      indexes: async () => indexes,
      dropIndex: async (name) => { calls.dropIndex.push(name); },
    },
    createIndexes: async () => { calls.createIndexes += 1; },
  };
}

describe('vehicle blank id clean-up', () => {
  it('covers the three optional unique fields', () => {
    assert.deepEqual(OPTIONAL_UNIQUE_FIELDS, ['vin', 'engineNumber', 'insurancePolicyNumber']);
  });

  it('only matches stored empty values, not missing fields', () => {
    assert.deepEqual(blankFilter('vin'), { $and: [{ vin: { $exists: true } }, { vin: { $in: [null, ''] } }] });
  });

  it('picks out unique single-field indexes on those fields that are not sparse', () => {
    const stale = nonSparseIndexes([
      { name: '_id_', key: { _id: 1 } },
      { name: 'vin_1', key: { vin: 1 }, unique: true },
      { name: 'engineNumber_1', key: { engineNumber: 1 }, unique: true, sparse: true },
      { name: 'registrationNumber_1', key: { registrationNumber: 1 }, unique: true },
    ]);
    assert.deepEqual(stale.map((ix) => ix.name), ['vin_1']);
  });

  it('unsets blanks and rebuilds non-sparse indexes', async () => {
    const model = fakeModel({
      modified: { vin: 1 },
      indexes: [{ name: 'vin_1', key: { vin: 1 }, unique: true }],
    });
    mdb.INTERNAL.vehicle = model;
    const result = await cleanup.cleanupVehicleBlankIds();
    assert.deepEqual(result, { unset: 1, rebuilt: 1 });
    assert.equal(model.calls.updateMany.length, 3);
    assert.deepEqual(model.calls.updateMany[0][1], { $unset: { vin: '' } });
    assert.deepEqual(model.calls.dropIndex, ['vin_1']);
    assert.equal(model.calls.createIndexes, 1);
  });

  it('does nothing to indexes when they are already sparse', async () => {
    const model = fakeModel({ indexes: [{ name: 'vin_1', key: { vin: 1 }, unique: true, sparse: true }] });
    mdb.INTERNAL.vehicle = model;
    assert.deepEqual(await cleanup.cleanupVehicleBlankIds(), { unset: 0, rebuilt: 0 });
    assert.equal(model.calls.createIndexes, 0);
  });
});

describe('vehicle schema', () => {
  it('stores a blank VIN, engine number or policy number as no field', async () => {
    const { default: mongoose } = await import('mongoose');
    const { default: vehicleModel } = await import('../mongoose/models/mongoose/INTERNAL/vehicle.js');
    const Vehicle = mongoose.models.vehicleBlankIdTest || mongoose.model('vehicleBlankIdTest', vehicleModel.schema.clone());
    const doc = new Vehicle({ make: 'X', model: 'Y', registrationNumber: 'AB12 CDE', vin: '', engineNumber: null, insurancePolicyNumber: '  ' });
    const obj = doc.toObject();
    assert.equal('vin' in obj, false);
    assert.equal('engineNumber' in obj, false);
    assert.equal('insurancePolicyNumber' in obj, false);
  });
});

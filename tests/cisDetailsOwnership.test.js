import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import ejs from 'ejs';
import schemas from '@cappytech/hcs-schemas';
import { cisDetailsUpdate } from '../mongoose/controllers/subcontractorController.js';

/**
 * Who owns a supplier's CIS rate and references: hcs-app, once someone saves
 * them in Edit CIS Details. The save stamps CISDetailsSetAt; hcs-sync keeps
 * both fields while it is set (syncConfig.appOwned) and fills them from the
 * accounting system while it isn't.
 */

const VIEW = 'mongoose/views/tailwindcss/supplier/changeSupplier.ejs';
const render = (supplier) => ejs.render(fs.readFileSync(VIEW, 'utf8'), { supplier, csrfToken: 't' }, {
  filename: VIEW,
  includer: (orig) => (orig.includes('csrfHidden') ? { template: '' } : undefined),
});

describe('CIS details ownership', () => {
  it('the shared supplier schema has the marker fields', () => {
    assert.equal(schemas.supplier.fields.CISDetailsSetAt, Date);
    assert.equal(schemas.supplier.fields.CISDetailsSetBy, String);
  });

  it('a save sets the values and stamps who set them and when', () => {
    const now = new Date('2026-12-07T10:00:00Z');
    const refs = [{ Name: 'UTR Number', Value: '1234567890' }];
    assert.deepEqual(cisDetailsUpdate({ rate: 20, refs, username: 'tester', now }), {
      $set: { WithholdingTaxRate: 20, WithholdingTaxReferences: refs, CISDetailsSetAt: now, CISDetailsSetBy: 'tester' },
    });
  });

  it('stores no references as null, as before', () => {
    const u = cisDetailsUpdate({ rate: -1, refs: [], username: 'tester' });
    assert.equal(u.$set.WithholdingTaxReferences, null);
    assert.ok(u.$set.CISDetailsSetAt instanceof Date);
  });

  it('handing back to the accounting system clears only the marker', () => {
    assert.deepEqual(cisDetailsUpdate({ rate: 20, refs: [], username: 'tester', handBack: true }), {
      $unset: { CISDetailsSetAt: '', CISDetailsSetBy: '' },
    });
  });

  it('the form says where the values come from', () => {
    const synced = render({ uuid: 'u', Name: 'S', WithholdingTaxRate: 20 });
    assert.match(synced, /currently come from the accounting system/);
    assert.doesNotMatch(synced, /useAccountingValues/);
    const owned = render({ uuid: 'u', Name: 'S', WithholdingTaxRate: 20, CISDetailsSetAt: new Date('2026-12-01'), CISDetailsSetBy: 'tester' });
    assert.match(owned, /Set here by tester on 01\/12\/2026/);
    assert.match(owned, /name="useAccountingValues"/);
  });
});

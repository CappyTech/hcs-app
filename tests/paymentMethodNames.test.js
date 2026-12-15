/**
 * tests/paymentMethodNames.test.js
 *
 * A payment line's Method is a bare provider Id; the payments card shows the
 * method's name from REST.paymentMethod, looked up in the record's own list
 * (invoice or purchase), and never the raw Id.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import ejs from 'ejs';
import { fileURLToPath } from 'node:url';

process.env.ENCRYPTION_KEY ||= 'test-key';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const { paymentMethodNames } = await import('../mongoose/services/paymentMethodNamesService.js');

function fakeDb(rows) {
  const calls = [];
  return {
    calls,
    REST: {
      paymentMethod: {
        find(filter) {
          calls.push(filter);
          const hit = rows.filter((r) => r.Type === filter.Type && filter.Id.$in.includes(r.Id));
          return { select: () => ({ lean: async () => hit }) };
        },
      },
    },
  };
}

describe('paymentMethodNames', () => {
  it('names each Method from the record\'s own list', async () => {
    const db = fakeDb([
      { Type: 'invoice', Id: 11, Name: 'BACS' },
      { Type: 'purchase', Id: 11, Name: 'Card' },
      { Type: 'invoice', Id: 12, Name: 'Cheque' },
    ]);
    const item = { PaymentLines: [{ Method: 11 }, { Method: 12 }, { Method: 11 }, { Method: 0 }, {}] };
    const { paymentMethodNames: names } = await paymentMethodNames(item, 'invoice', db);
    assert.deepEqual(names, { 11: 'BACS', 12: 'Cheque' });
    assert.deepEqual(db.calls, [{ Type: 'invoice', Id: { $in: [11, 12] } }]);
  });

  it('does not query when there are no payments', async () => {
    const db = fakeDb([]);
    assert.deepEqual(await paymentMethodNames({}, 'purchase', db), { paymentMethodNames: {} });
    assert.equal(db.calls.length, 0);
  });
});

describe('payments card', () => {
  const view = path.join(root, 'mongoose/views/tailwindcss/partials/read/_payments-card.ejs');
  const draw = (locals) => ejs.renderFile(view, {
    slimDateTime: () => '1 Dec 2026', formatCurrency: (n) => `£${n}`, ...locals,
  });

  it('shows the method name, not the Id', async () => {
    const html = await draw({ payments: [{ Method: 11, Amount: 5 }], paymentMethodNames: { 11: 'BACS' } });
    assert.match(html, />BACS</);
    assert.doesNotMatch(html, />11</);
  });

  it('says "Unknown method" for an Id it cannot name, and copes with no lookup at all', async () => {
    const html = await draw({ payments: [{ Method: 99, Amount: 5 }] });
    assert.match(html, /Unknown method/);
    assert.doesNotMatch(html, />99</);
  });
});

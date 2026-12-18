import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { scopeFor } from '../mongoose/services/calendarScope.js';

describe('calendar permission checks', () => {
  it('each model is checked once per request, however many times it is asked', async () => {
    const calls = [];
    const check = async (req, model) => { calls.push(model); return model === 'secret' ? null : {}; };
    const req = { user: { role: 'employee' } };
    assert.deepEqual(await scopeFor(req, 'attendance', check), {});
    assert.deepEqual(await scopeFor(req, 'attendance', check), {});
    assert.equal(await scopeFor(req, 'secret', check), null);
    assert.equal(await scopeFor(req, 'secret', check), null);
    assert.deepEqual(calls, ['attendance', 'secret']);
  });

  it('a new request checks again', async () => {
    let n = 0;
    const check = async () => { n += 1; return {}; };
    await scopeFor({ user: {} }, 'attendance', check);
    await scopeFor({ user: {} }, 'attendance', check);
    assert.equal(n, 2);
  });
});

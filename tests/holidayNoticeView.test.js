/**
 * The "you are on holiday" screen prints the dates holidayService.isDateHoliday
 * gives it, which are already words ("21st December 2026"). It once re-parsed
 * them as dates and showed "Invalid date" everywhere.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import ejs from 'ejs';

const view = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'mongoose/views/tailwindcss/holiday.ejs');
const render = (locals) => ejs.renderFile(view, { flash: {}, isAuthenticated: true, cspNonce: 'n', title: 'Holiday Notice', ...locals });

describe('holiday notice view', () => {
  it('shows a shutdown run with its first, last and return days', async () => {
    const html = await render({ reason: 'Christmas Shutdown', startDate: '21st December 2099', endDate: '2nd January 2100', returnDate: '3rd January 2100' });
    assert.ok(!html.includes('Invalid date'));
    assert.match(html, /from <span[^>]*>21st December 2099<\/span>/);
    assert.match(html, /to <span[^>]*>2nd January 2100<\/span>/);
    assert.match(html, /back on <span[^>]*>3rd January 2100<\/span>/);
  });

  it('shows a one-day holiday once', async () => {
    const html = await render({ reason: 'Christmas Day', startDate: '25th December 2099', endDate: '25th December 2099', returnDate: '26th December 2099' });
    assert.ok(!html.includes('Invalid date'));
    assert.ok(!html.includes('from <span'));
    assert.match(html, /back on <span[^>]*>26th December 2099<\/span>/);
  });

  it('sends the CSRF token when dismissing', async () => {
    const html = await render({ reason: 'Christmas Day', startDate: '25th December 2099', endDate: '25th December 2099', returnDate: '26th December 2099' });
    assert.match(html, /'X-CSRF-Token': csrf/);
  });

  it('shows a failed dismiss on the page, not in a browser pop-up', async () => {
    const html = await render({ reason: 'Christmas Day', startDate: '25th December 2099', endDate: '25th December 2099', returnDate: '26th December 2099' });
    assert.ok(!/\balert\(/.test(html));
    assert.match(html, /id="dismissHolidayError"/);
  });
});

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { safeReturnPath, returnTo } from '../services/returnToService.js';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8');

describe('returnTo: where a shared POST sends people back', () => {
  it('follows a same-site path, query included', () => {
    assert.equal(safeReturnPath('/daily/2026-12-07'), '/daily/2026-12-07');
    assert.equal(safeReturnPath('/weekly/2026/49?site=abc'), '/weekly/2026/49?site=abc');
  });

  it('refuses other hosts, odd shapes and anything not a string', () => {
    for (const bad of ['//evil.example', '/\\evil.example', 'https://evil.example/x', 'javascript:alert(1)', 'daily', '/\t/evil.example', '/x\r\nSet-Cookie: a=b', '', '   ', '/' + 'a'.repeat(1001)]) {
      assert.equal(safeReturnPath(bad), '', JSON.stringify(bad));
    }
    for (const bad of [null, undefined, 42, ['/daily'], { $ne: '' }]) assert.equal(safeReturnPath(bad), '');
  });

  it('falls back to the handler page', () => {
    assert.equal(returnTo({ body: { returnTo: '//evil.example' } }, '/daily'), '/daily');
    assert.equal(returnTo({ body: {} }, '/weekly'), '/weekly');
    assert.equal(returnTo({ body: { returnTo: '/weekly-flow/2026/49' } }, '/weekly'), '/weekly-flow/2026/49');
  });

  it("the attendance actions no longer use redirect('back'), which no-referrer turns into the home page", () => {
    const src = read('mongoose/controllers/attendanceController.js');
    assert.doesNotMatch(src, /redirect\(\s*["']back["']\s*\)/);
  });

  it('every form posting to an attendance action sends where it came from', () => {
    const views = ['attendance/daily.ejs', 'attendance/week-flow.ejs', 'attendance/weekly-excel.ejs', 'partials/weeklyTable-excel.ejs'];
    const ACTION = /<form[^>]*action="[^"]*(\/approve|\/reject|\/not-attended|\/confirm|bulk-approve|add-purchase|remove-purchase)"[^>]*>([\s\S]*?)<\/form>/g;
    let forms = 0;
    for (const v of views) {
      for (const m of read(`mongoose/views/tailwindcss/${v}`).matchAll(ACTION)) {
        forms++;
        assert.match(m[2], /_returnTo/, `${v}: form for ${m[1]} has no returnTo`);
      }
    }
    assert.equal(forms, 11);
  });

  it('the bank pages send people back by returnTo, not the Referer the app never gets', () => {
    assert.doesNotMatch(read('mongoose/controllers/bankController.js'), /get\(\s*['"]referer['"]\s*\)/i);
    const ACTION = /<form[^>]*action="\/bank[^"]*(bulk-confirm|\/confirm|\/reject|\/unconfirm|\/generate)"[^>]*>([\s\S]*?)<\/form>/g;
    let forms = 0;
    for (const v of ['account.ejs', 'index.ejs', 'match.ejs']) {
      for (const m of read(`mongoose/views/tailwindcss/bank/${v}`).matchAll(ACTION)) {
        forms++;
        assert.match(m[2], /_returnTo/, `bank/${v}: form for ${m[1]} has no returnTo`);
      }
    }
    assert.equal(forms, 5);
  });
});

describe('returnTo: no handler relies on the Referer', () => {
  it("no controller reads the Referer or redirects to 'back' (the app sends no-referrer)", () => {
    const dir = path.join(ROOT, 'mongoose/controllers');
    for (const f of fs.readdirSync(dir).filter((x) => x.endsWith('.js'))) {
      const src = fs.readFileSync(path.join(dir, f), 'utf8');
      assert.doesNotMatch(src, /get\(\s*['"]referr?er['"]\s*\)|headers\.referr?er|redirect\(\s*(\d+\s*,\s*)?['"]back['"]\s*\)/i, f);
    }
  });

  it('the connection test and task complete forms send where they came from', () => {
    for (const [v, re] of [
      ['admin/configGroup.ejs', /action="\/admin\/connections\/test\/[^"]*"[^>]*>([\s\S]*?)<\/form>/],
      ['partials/listTable.ejs', /action="\/task\/[^"]*\/complete"[^>]*>([\s\S]*?)<\/form>/],
      ['partials/taskCard.ejs', /action="\/task\/[^"]*\/complete"[^>]*>([\s\S]*?)<\/form>/],
    ]) {
      const m = read(`mongoose/views/tailwindcss/${v}`).match(re);
      assert.ok(m, v);
      assert.match(m[1], /_returnTo/, v);
    }
  });
});

/**
 * Buttons and cards (docs/UI-GUIDELINES.md §3, §5, and /settings/system/ui-guidelines):
 * green is the one main action, red is destructive, everything else is the
 * plain bordered button; a card is rounded-2xl with shadow-sm and no coloured
 * strip across its top. Reads the class lists written in the views.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const viewsDir = path.join(root, 'mongoose/views/tailwindcss');

// Printed documents keep their own look.
const PRINTED = new Set([
  'cis/monthlyReturns.ejs', 'cis/monthlyReturnsForAll.ejs', 'cis/monthlyReturnsForOneSubcontractor.ejs',
  'cis/yearlyReturns.ejs', 'cis/yearlyReturnsForAll.ejs', 'company-docs/policy-print.ejs', 'healthSafety/ramsPrint.ejs',
]);

function walk(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) return walk(p);
    return e.name.endsWith('.ejs') ? [p] : [];
  });
}
const rel = (p) => path.relative(viewsDir, p).split(path.sep).join('/');
const views = walk(viewsDir).filter((p) => !PRINTED.has(rel(p)) && !rel(p).startsWith('cis/partials/'));

// Sign-in screens stand alone (no menu, no page header), so they keep their own boxed frame.
const SIGN_IN = new Set([
  'user/login.ejs', 'user/register.ejs', 'user/2fa.ejs', 'user/forgot-password.ejs', 'user/forgot-password-choose.ejs',
  'user/reset-password.ejs', 'user/verify-pending.ejs', 'user/verify-sms-otp.ejs', 'user/verify-totp-reset.ejs',
]);
const src = new Map(views.map((p) => [rel(p), fs.readFileSync(p, 'utf8')]));

// The opening tag of each <button>, <a> and submit <input>, with its literal class list.
function controls(text) {
  const out = [];
  for (const m of text.matchAll(/<(button|a|input)\b[^>]*?\sclass="([^"]*)"[^>]*>/gis)) {
    if (m[1].toLowerCase() === 'input' && !/type="(submit|button)"/i.test(m[0])) continue;
    out.push({ tag: m[0], cls: m[2].replace(/<%[\s\S]*?%>/g, ' ') });
  }
  return out;
}
const OFF_BRAND = /(?:^|\s)bg-(blue|indigo|violet|purple|orange|amber|yellow|sky|teal|cyan|emerald|pink|rose|fuchsia|lime|gray|slate|zinc|neutral|stone)-(500|600|700|800|900)(?:\s|$)/;

describe('buttons', () => {
  it('a solid button is green (main action) or red (destructive), never another colour', () => {
    const offenders = [];
    for (const [file, text] of src) {
      for (const c of controls(text)) {
        if (!/(?:^|\s)text-white(?:\s|$)/.test(c.cls)) continue;
        const m = c.cls.match(OFF_BRAND);
        if (m) offenders.push(`${file}: bg-${m[1]}-${m[2]} in ${c.tag.slice(0, 90)}`);
      }
    }
    assert.deepEqual(offenders, [], 'use hcs-btn-primary, hcs-btn-danger or hcs-btn-secondary');
  });

  it('the button classes exist in the stylesheet source', () => {
    const css = fs.readFileSync(path.join(root, 'assets/tailwind.css'), 'utf8');
    for (const c of ['.hcs-btn ', '.hcs-btn-sm', '.hcs-btn-primary', '.hcs-btn-secondary', '.hcs-btn-danger', '.hcs-card']) {
      assert.ok(css.includes(c), `${c} missing from assets/tailwind.css`);
    }
  });
});

describe('cards', () => {
  // Every literal class list in a view. Dropdowns, popovers and toasts float, and a modal
  // panel is marked by shadow-xl / shadow-2xl, so those keep a deeper shadow.
  const classLists = (text) => [...text.matchAll(/\sclass="([^"]*)"/g)].map((m) => m[1].replace(/<%[\s\S]*?%>/g, ' '));
  const floats = (cls) => /(?:^|\s)(absolute|fixed|sticky|z-\d+|shadow-xl|shadow-2xl)(?:\s|$)/.test(cls);
  const pageViews = () => [...src].filter(([f]) => !SIGN_IN.has(f));

  it('has no coloured strip across the top of a card', () => {
    const offenders = pageViews().filter(([, t]) => /class="h-1(\.5)? [^"]*bg-gradient-to-r/.test(t)).map(([f]) => f);
    assert.deepEqual(offenders, [], 'delete the accent strip');
  });

  it('a white card is rounded-2xl with shadow-sm', () => {
    const offenders = [];
    for (const [file, text] of pageViews()) {
      for (const cls of classLists(text)) {
        if (!/(?:^|\s)bg-white(?:\s|$)/.test(cls) || floats(cls)) continue;
        if (/(?:^|\s)shadow-(md|lg)(?:\s|$)/.test(cls)) offenders.push(`${file}: heavy shadow on "${cls.trim().slice(0, 80)}"`);
        else if (/(?:^|\s)rounded-xl(?:\s|$)/.test(cls) && /(?:^|\s)shadow(-sm)?(?:\s|$)/.test(cls)) offenders.push(`${file}: rounded-xl card "${cls.trim().slice(0, 80)}"`);
      }
    }
    assert.deepEqual(offenders, [], 'use hcs-card (rounded-2xl shadow-sm)');
  });

  it('the sign-in exemption list only names views that exist', () => {
    for (const f of SIGN_IN) assert.ok(src.has(f), `${f} no longer exists; remove it from SIGN_IN`);
  });
});

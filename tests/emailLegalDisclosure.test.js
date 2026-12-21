import { describe, it, beforeEach, afterEach, mock } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import org from '../services/organisationService.js';
import registry from '../services/configRegistry.js';
import configService from '../services/configService.js';
import emailLayout from '../services/emailLayout.js';
import { withLegalText } from '../services/emailService.js';

// UK company law (Companies Act 2006 s.82, Trading Disclosures Regulations
// 2015) requires the registered name, where it is registered, the company
// number and the registered office on every business email and on the website.

const KEYS = ['COMPANY_NAME', 'COMPANY_ADDRESS', 'COMPANY_NUMBER', 'COMPANY_REGISTERED_IN', 'COMPANY_REGISTERED_OFFICE'];
let saved;
beforeEach(() => {
  saved = Object.fromEntries(KEYS.map((k) => [k, process.env[k]]));
  for (const k of KEYS) delete process.env[k];
  mock.method(configService, 'get', (key, defaultValue = undefined) => {
    const v = process.env[key];
    return v !== undefined && v !== '' ? v : defaultValue;
  });
});
afterEach(() => {
  mock.restoreAll();
  for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
});

const acme = (extra = {}) => Object.assign(process.env, {
  COMPANY_NAME: 'Acme Builders LTD', COMPANY_NUMBER: '01234567', COMPANY_REGISTERED_OFFICE: '1 Example St, Town, AB1 2CD', ...extra,
});

describe('legal disclosure — settings', () => {
  it('the registered office and registered-in settings are on the Organisation page', () => {
    assert.equal(registry.findKey('COMPANY_REGISTERED_OFFICE')?.group, 'organisation');
    assert.equal(registry.findKey('COMPANY_REGISTERED_IN')?.group, 'organisation');
  });

  it('works out where the company is registered from its number when unset', () => {
    assert.equal(org.registeredIn(), '', 'no number, no guess');
    process.env.COMPANY_NUMBER = '01234567';
    assert.equal(org.registeredIn(), 'England and Wales');
    process.env.COMPANY_NUMBER = 'SC123456';
    assert.equal(org.registeredIn(), 'Scotland');
    process.env.COMPANY_NUMBER = 'ni123456';
    assert.equal(org.registeredIn(), 'Northern Ireland');
  });

  it('the setting wins over the number', () => {
    process.env.COMPANY_NUMBER = '01234567';
    process.env.COMPANY_REGISTERED_IN = 'scotland';
    assert.equal(org.registeredIn(), 'Scotland');
    process.env.COMPANY_REGISTERED_IN = 'nonsense';
    assert.equal(org.registeredIn(), 'England and Wales', 'an unknown value falls back to the number');
  });

  it('the registered office falls back to the postal address', () => {
    process.env.COMPANY_ADDRESS = '2 Postal Rd';
    assert.equal(org.registeredOffice(), '2 Postal Rd');
    process.env.COMPANY_REGISTERED_OFFICE = '1 Registered St';
    assert.equal(org.registeredOffice(), '1 Registered St');
  });
});

describe('legal disclosure — wording', () => {
  it('names the company, where it is registered, its number and its registered office', () => {
    acme();
    assert.equal(org.legalDisclosure(),
      'Acme Builders LTD is registered in England and Wales, company number 01234567. Registered office: 1 Example St, Town, AB1 2CD.');
  });

  it('leaves out what is not set rather than printing blanks', () => {
    process.env.COMPANY_NAME = 'Acme Builders LTD';
    assert.equal(org.legalDisclosure(), 'Acme Builders LTD.');
    process.env.COMPANY_ADDRESS = '2 Postal Rd.';
    assert.equal(org.legalDisclosure(), 'Acme Builders LTD. Registered office: 2 Postal Rd.');
  });

  it('is empty on a fresh install with no company name', () => {
    process.env.COMPANY_NUMBER = '01234567';
    assert.equal(org.legalDisclosure(), '');
  });
});

describe('legal disclosure — every email', () => {
  it('the email shell carries it, escaped, whatever the content', () => {
    acme({ COMPANY_NAME: 'Acme & Sons <LTD>' });
    const html = emailLayout.renderDocument({ contentHtml: '<p>Hi</p>' });
    assert.match(html, /Acme &amp; Sons &lt;LTD&gt; is registered in England and Wales, company number 01234567\. Registered office: 1 Example St, Town, AB1 2CD\./);
    assert.doesNotMatch(html, /<LTD>/);
  });

  it('it sits below everything a caller adds after the card (branding, unsubscribe)', () => {
    acme();
    const html = emailLayout.renderDocument({ contentHtml: '<p>Hi</p>', afterHtml: '<p>UNSUBSCRIBE</p>' });
    assert.ok(html.indexOf('UNSUBSCRIBE') < html.indexOf('company number 01234567'));
  });

  it('no line at all on a fresh install', () => {
    assert.doesNotMatch(emailLayout.renderDocument({ contentHtml: '<p>Hi</p>' }), /registered in|Registered office/);
  });

  it('the plain-text part gets it too, once', () => {
    acme();
    const out = withLegalText('Hello\n\n');
    assert.match(out, /^Hello\n\n—\nAcme Builders LTD is registered in England and Wales/);
    assert.equal(withLegalText(out), out, 'a replayed message is not given it twice');
    assert.equal(withLegalText(undefined), undefined, 'no text part, none added');
  });

  it('every send goes through the shell and the text helper (no email can skip it)', () => {
    const src = fs.readFileSync(new URL('../services/emailService.js', import.meta.url), 'utf8');
    const body = src.slice(src.indexOf('async function sendMail('));
    assert.match(body.slice(0, 1500), /text = withLegalText\(text\);/);
    assert.match(body.slice(0, 1500), /emailLayout\.renderDocument\(/);
    // The only other document builder is the shell itself: nothing hand-rolls
    // an <html> email that would skip the line.
    for (const f of ['services/notificationService.js', 'services/alertService.js', 'mongoose/services/kashflowProjectService.js', 'mongoose/services/paperless/documentNotifyService.js']) {
      const s = fs.readFileSync(new URL(`../${f}`, import.meta.url), 'utf8');
      assert.doesNotMatch(s, /<!doctype html|<html[\s>]/i, f);
    }
  });
});

describe('legal disclosure — website footer', () => {
  it('the footer shows where the company is registered and its registered office', () => {
    const src = fs.readFileSync(new URL('../mongoose/views/tailwindcss/partials/footer.ejs', import.meta.url), 'utf8');
    assert.match(src, /Registered in <%= registeredIn %>/);
    assert.match(src, /Registered office: <%= registeredOffice %>/);
  });

  it('views receive the values', () => {
    acme();
    const v = org.viewLocals();
    assert.equal(v.registeredIn, 'England and Wales');
    assert.equal(v.registeredOffice, '1 Example St, Town, AB1 2CD');
  });
});

/**
 * organisationService — the company's own wording, read from configuration.
 *
 * hcs-app is deployed per company, so nothing user-facing may carry one
 * company's name, address, contact email or website in code. Every place that
 * used to say "Heron CS" reads one of these instead. The keys live in the
 * Organisation group of the configuration registry, so an admin sets them on
 * Admin → Configuration → Organisation, and the setup wizard seeds the first
 * ones.
 *
 * Each getter has a neutral fallback so a fresh install renders something
 * sensible rather than a blank, and so templates never print "undefined".
 */

import configService from './configService.js';

const str = (key) => String(configService.get(key, '') ?? '').trim();

/** Full legal name, e.g. "Example Construction LTD". */
export function companyName() {
  return str('COMPANY_NAME') || 'This company';
}

/** Short everyday name for subjects, SMS and sender names. Falls back to the full name. */
export function companyShortName() {
  return str('COMPANY_SHORT_NAME') || companyName();
}

/** Postal address on one line, for print footers and legal notices. Empty when unset. */
export function companyAddress() {
  return str('COMPANY_ADDRESS');
}

/** Companies House registration number. Empty when unset. */
export function companyNumber() {
  return str('COMPANY_NUMBER');
}

const REGISTERED_IN = {
  'england-wales': 'England and Wales',
  scotland: 'Scotland',
  'northern-ireland': 'Northern Ireland',
};

/**
 * The part of the UK the company is registered in. The setting wins; unset,
 * it is read from the company number's prefix (Companies House gives Scottish
 * companies SC/SO/SL/SP/SG and Northern Irish ones NI/R/NC/NL); with no number
 * at all it is empty rather than a guess.
 */
export function registeredIn() {
  const set = REGISTERED_IN[str('COMPANY_REGISTERED_IN')];
  if (set) return set;
  const number = companyNumber().toUpperCase().replace(/\s+/g, '');
  if (!number) return '';
  if (/^S[COLPG]/.test(number)) return 'Scotland';
  if (/^(NI|NC|NL|R\d)/.test(number)) return 'Northern Ireland';
  return 'England and Wales';
}

/** Registered office on one line. Falls back to the postal address. Empty when neither is set. */
export function registeredOffice() {
  return str('COMPANY_REGISTERED_OFFICE') || companyAddress();
}

/**
 * The details UK company law (Companies Act 2006 s.82 and the Trading
 * Disclosures Regulations 2015) requires on every business email and on the
 * website: registered name, where it is registered, company number and
 * registered office. Plain text, one sentence per fact; any fact that is not
 * set is left out rather than printed blank. Empty when the company has no
 * name set.
 */
export function legalDisclosure() {
  const name = str('COMPANY_NAME');
  if (!name) return '';
  const where = registeredIn();
  const number = companyNumber();
  const office = registeredOffice();
  let first = name;
  if (where) first += ` is registered in ${where}`;
  if (number) first += `${where ? ',' : ''} company number ${number}`;
  const parts = [`${first}.`];
  if (office) parts.push(`Registered office: ${office.replace(/\.$/, '')}.`);
  return parts.join(' ');
}

/** VAT registration number. Empty when unset. */
export function companyVatNumber() {
  return str('COMPANY_VAT_NUMBER');
}

/** The contact address shown to users and on documents. Empty when unset. */
export function supportEmail() {
  return str('SUPPORTEMAIL');
}

/** The company's public website, with scheme. Empty when unset. */
export function websiteUrl() {
  const raw = str('COMPANY_WEBSITE_URL');
  if (!raw) return '';
  const base = raw.replace(/\/+$/, '');
  return /^https?:\/\//i.test(base) ? base : `https://${base}`;
}

/** Hostname of the public website, for prose such as "published at example.com/blog". */
export function websiteHost() {
  const url = websiteUrl();
  if (!url) return 'the public website';
  try { return new URL(url).host; } catch { return url.replace(/^https?:\/\//i, ''); }
}

/** Display name for the document emails and Discord posts, e.g. "Example | Documents". */
export function documentsSenderName() {
  return str('NOTIFY_SENDER_NAME') || `${companyShortName()} | Documents`;
}

/**
 * Who a document notification is described as going to, for the Discord
 * wording "Emailed invoice to …". Falls back to the configured address, then
 * to a neutral word, so the post never names nobody.
 */
export function notifyRecipientName(kind) {
  const keys = {
    invoice: ['NOTIFY_INVOICE_RECIPIENT_NAME', 'NOTIFY_INVOICE_EMAIL'],
    statement: ['NOTIFY_STATEMENT_RECIPIENT_NAME', 'NOTIFY_STATEMENT_EMAIL'],
    credit_note: ['NOTIFY_CREDIT_NOTE_RECIPIENT_NAME', 'NOTIFY_CREDIT_NOTE_EMAIL'],
  }[kind];
  if (!keys) return 'recipient';
  return str(keys[0]) || str(keys[1]) || 'recipient';
}

/** The values views need, set on res.locals by app.js for every request. */
export function viewLocals() {
  return {
    companyName: str('COMPANY_NAME'),
    companyShortName: companyShortName(),
    companyAddress: companyAddress(),
    companyNumber: companyNumber(),
    companyVatNumber: companyVatNumber(),
    registeredIn: registeredIn(),
    registeredOffice: registeredOffice(),
    contactEmail: supportEmail(),
    websiteUrl: websiteUrl(),
    websiteHost: websiteHost(),
  };
}

export default {
  companyName, companyShortName, companyAddress, companyNumber, companyVatNumber, supportEmail, websiteUrl, websiteHost,
  registeredIn, registeredOffice, legalDisclosure, documentsSenderName, notifyRecipientName, viewLocals,
};

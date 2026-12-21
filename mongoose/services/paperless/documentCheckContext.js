/**
 * What the invoice checks need to know about us: our VAT number and how an
 * invoice should name and address us. Shared by the entry and approval pages.
 */
import entry from './documentEntryService.js';
import * as organisation from '../../../services/organisationService.js';

/** VAT numbers on the document (PDF text layer and OCR text), leaving out our own (printed as the customer's). */
export function supplierVatNumbers(doc) {
  return entry.documentVatNumbers(doc, organisation.companyVatNumber());
}

/** Us, as an invoice should name us: from Admin → Configuration → Organisation. */
export function companyForChecks() {
  const configured = organisation.companyName() !== 'This company';
  return {
    names: configured ? [...new Set([organisation.companyName(), organisation.companyShortName()])] : [],
    address: organisation.companyAddress(),
  };
}

export default { supplierVatNumbers, companyForChecks };

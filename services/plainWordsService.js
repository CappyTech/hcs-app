/**
 * plainWordsService — how a stored code reads for people. No imports, so
 * views (app.locals.plainValue) and the field model share one rule.
 */
// Short forms that read in capitals wherever they appear in a label.
export const ACRONYMS = new Map(["MOT", "VAT", "CIS", "NI", "UTR", "ID", "CSCS", "CPCS", "CDM", "RAMS", "PPE", "URL", "HMRC", "DBS",
  "PAYE", "IBAN", "BIC", "UK", "EU", "NVQ", "SSP", "SMP", "SPP", "IR35", "GDPR", "COSHH", "LOLER", "PAT", "HGV", "MPG", "WHT", "SMS", "MEWP", "TOTP", "SSO", "YTD", "OK", "KIT"]
  .map((a) => [a.toLowerCase(), a]));
export const acronyms = (s) => s.replace(/\b[A-Za-z0-9]+\b/g, (w) => ACRONYMS.get(w.toLowerCase()) || w);

/**
 * How one fixed choice reads: a stored slug or code ("birth-certificate",
 * "shareCode", "in_progress") as words ("Birth certificate"); a choice
 * already written for people ("In Progress", "Paid") as it is.
 */
export function optionLabel(value) {
  if (value === null || value === undefined) return "";
  const s = String(value);
  if (!/^[a-z][a-zA-Z0-9]*([-_][a-zA-Z0-9]+)*$/.test(s)) return s;
  const words = s.replace(/([a-z0-9])([A-Z])/g, "$1 $2").replace(/[-_]+/g, " ").toLowerCase();
  return acronyms(words.charAt(0).toUpperCase() + words.slice(1));
}


export default { ACRONYMS, acronyms, optionLabel };

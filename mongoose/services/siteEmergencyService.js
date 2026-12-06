/**
 * Emergency and welfare details for a site: typed once on /site/:uuid/emergency
 * and reused wherever the site's safety information is shown (the site page
 * now; the RAMS document's Part A later). Pure functions, no database.
 */

export const EMERGENCY_FIELDS = [
  { key: 'aeName', label: 'Nearest A&E', hint: 'The hospital with a 24-hour A&E department, not a minor injuries unit.', max: 160 },
  { key: 'aeAddress', label: 'A&E address and phone', hint: 'Address with postcode, so it can go into a sat-nav.', max: 300, multiline: true },
  { key: 'accessRoute', label: 'Access for emergency services', hint: 'Which gate or entrance, where to meet the ambulance, anything that blocks the way (height barrier, locked gate, soft ground).', max: 1000, multiline: true },
  { key: 'what3words', label: 'what3words', hint: 'Three words for the site entrance, e.g. ///filled.count.soap. Emergency services accept them.', max: 80 },
  { key: 'gridReference', label: 'Grid reference', hint: 'OS grid reference, e.g. SU 12345 67890, for sites with no postcode.', max: 40 },
  { key: 'welfareLocation', label: 'Welfare facilities', hint: 'Where the toilets, washing, drying room and rest area are, or whose facilities we use.', max: 500, multiline: true },
  { key: 'firstAidLocation', label: 'First aid kit', hint: 'Where the first aid kit (and eyewash, defibrillator if any) is kept.', max: 300 },
  { key: 'assemblyPoint', label: 'Assembly point', hint: 'Where everyone gathers if the site is evacuated.', max: 300 },
  { key: 'notes', label: 'Anything else', hint: 'Fire points, site rules on arrival, out-of-hours contact.', max: 1000, multiline: true },
];

/** Fields a RAMS can't go without; the others are filled where they apply. */
export const REQUIRED_KEYS = ['aeName', 'aeAddress', 'accessRoute', 'welfareLocation', 'firstAidLocation', 'assemblyPoint'];

const W3W = /^(?:\/\/\/)?([a-zÀ-ɏ]+)\.([a-zÀ-ɏ]+)\.([a-zÀ-ɏ]+)$/i;
const GRID = /^([A-Z]{2})\s*(\d{2,5})\s*(\d{2,5})$/i;

/** "///a.b.c" from "a.b.c" or "///A.B.C"; null if it isn't three words. */
export function normaliseWhat3words(value) {
  const v = String(value || '').trim();
  if (!v) return '';
  const m = W3W.exec(v);
  return m ? `///${m[1]}.${m[2]}.${m[3]}`.toLowerCase() : null;
}

/** "SU 12345 67890" from "su1234567890"; null if it isn't an OS grid reference. */
export function normaliseGridReference(value) {
  const v = String(value || '').trim();
  if (!v) return '';
  const compact = v.replace(/\s+/g, '');
  const m = /^([A-Z]{2})(\d+)$/i.exec(compact);
  if (m && m[2].length % 2 === 0 && m[2].length >= 4 && m[2].length <= 10) {
    const half = m[2].length / 2;
    return `${m[1].toUpperCase()} ${m[2].slice(0, half)} ${m[2].slice(half)}`;
  }
  const s = GRID.exec(v);
  if (s && s[2].length === s[3].length) return `${s[1].toUpperCase()} ${s[2]} ${s[3]}`;
  return null;
}

/**
 * The emergency details from the form. Returns { emergency, error }: text is
 * trimmed and cut to length; what3words and the grid reference must look
 * right or nothing is saved.
 */
export function parseEmergencyForm(body = {}) {
  const emergency = {};
  for (const f of EMERGENCY_FIELDS) {
    const raw = typeof body[f.key] === 'string' ? body[f.key] : '';
    let v = f.multiline ? raw.replace(/\r\n/g, '\n').trim() : raw.replace(/\s+/g, ' ').trim();
    emergency[f.key] = v.slice(0, f.max);
  }
  const w3w = normaliseWhat3words(emergency.what3words);
  if (w3w === null) return { emergency, error: 'what3words should be three words joined by dots, e.g. ///filled.count.soap.' };
  emergency.what3words = w3w;
  const grid = normaliseGridReference(emergency.gridReference);
  if (grid === null) return { emergency, error: 'The grid reference should be two letters and an even number of digits, e.g. SU 12345 67890.' };
  emergency.gridReference = grid;
  return { emergency, error: null };
}

/** Labels of the required details still blank. */
export function missingEmergency(emergency = {}) {
  return REQUIRED_KEYS.filter((k) => !String(emergency?.[k] || '').trim())
    .map((k) => EMERGENCY_FIELDS.find((f) => f.key === k).label);
}

/** Whether anything at all has been filled in. */
export const emergencyStarted = (emergency) => !!emergency && EMERGENCY_FIELDS.some((f) => String(emergency[f.key] || '').trim());

export default { EMERGENCY_FIELDS, REQUIRED_KEYS, normaliseWhat3words, normaliseGridReference, parseEmergencyForm, missingEmergency, emergencyStarted };

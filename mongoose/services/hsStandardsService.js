import configService from '../../services/configService.js';

/**
 * The company's standard health and safety texts (configRegistry group
 * health-safety-standards), edited on /health-safety/standards and printed
 * on every RAMS. Stored in the config store like any other setting.
 */
export const STANDARDS = [
  {
    key: 'HS_POLICY_STATEMENT', label: 'Health and safety policy statement', multiline: true, max: 5000,
    hint: 'The statement of intent from the company health and safety policy, as signed by the director. Every RAMS prints it.',
  },
  {
    key: 'HS_EMERGENCY_PROCEDURE', label: 'Emergency and accident procedure', multiline: true, max: 5000,
    hint: 'What everyone does in an emergency or after an accident: first aid, calling 999, making the area safe, telling the site manager, recording it in the accident book, RIDDOR reporting. The site\'s own A&E and assembly point are added from the site.',
  },
  {
    key: 'HS_WELFARE_STANDARD', label: 'Welfare standard', multiline: true, max: 5000,
    hint: 'What every site gets as a minimum under CDM 2015 Schedule 2: toilets, washing with hot and cold water, drinking water, somewhere to change, dry clothes and rest. Where each is on a site is recorded on the site.',
  },
  {
    key: 'HS_COMPETENT_PERSON', label: 'Competent person for health and safety advice', multiline: false, max: 300,
    hint: 'Who gives the company competent health and safety advice (Management of Health and Safety at Work Regulations, reg 7): name, in-house or consultant, and phone or email.',
  },
];

/** The four texts as { key: value }, blank where unset. */
export function companyStandards() {
  const out = {};
  for (const s of STANDARDS) out[s.key] = String(configService.get(s.key, '') || '');
  return out;
}

/** Labels of the texts still blank. */
export function missingStandards(values = companyStandards()) {
  return STANDARDS.filter((s) => !String(values[s.key] || '').trim()).map((s) => s.label);
}

/** The form's values, trimmed and cut to length. */
export function parseStandardsForm(body = {}) {
  const out = {};
  for (const s of STANDARDS) {
    const raw = typeof body[s.key] === 'string' ? body[s.key] : '';
    const v = s.multiline ? raw.replace(/\r\n/g, '\n').trim() : raw.replace(/\s+/g, ' ').trim();
    out[s.key] = v.slice(0, s.max);
  }
  return out;
}

export default { STANDARDS, companyStandards, missingStandards, parseStandardsForm };

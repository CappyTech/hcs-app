/**
 * RIDDOR prompts on the quick report (RAMS PR 12), asked only for an injury.
 * Ticking one doesn't decide anything: it tells Health & Safety the injury
 * may need reporting to the HSE, and by when. They decide on the accident
 * book entry (riddorReportable).
 *
 * The Reporting of Injuries, Diseases and Dangerous Occurrences Regulations
 * 2013: specified injuries (reg. 4), over-7-day incapacitation (reg. 4(2)),
 * and members of the public taken to hospital (reg. 5).
 */
export const RIDDOR_PROMPTS = [
  { key: 'fracture', label: 'A broken bone (not a finger, thumb or toe)', deadline: 'specified' },
  { key: 'amputation', label: 'An amputation of an arm, hand, finger, thumb, leg, foot or toe', deadline: 'specified' },
  { key: 'sight', label: 'An injury likely to cause loss of sight, or reduced sight', deadline: 'specified' },
  { key: 'crush', label: 'A crush injury to the head or body causing damage to the brain or internal organs', deadline: 'specified' },
  { key: 'burn', label: 'A serious burn: over 10% of the body, or damaging the eyes, breathing or vital organs', deadline: 'specified' },
  { key: 'scalping', label: 'Scalping that needed hospital treatment', deadline: 'specified' },
  { key: 'unconscious', label: 'Knocked out by a head injury or by lack of air', deadline: 'specified' },
  { key: 'enclosed', label: 'In an enclosed space: heat illness or hypothermia, or needed resuscitation or more than 24 hours in hospital', deadline: 'specified' },
  { key: 'over7', label: 'Likely to be off work, or unable to do their normal work, for more than 7 days', deadline: 'over7' },
  { key: 'public', label: 'A member of the public taken from the site to hospital for treatment', deadline: 'public' },
];

export const RIDDOR_PROMPT_KEYS = RIDDOR_PROMPTS.map((p) => p.key);

export const RIDDOR_DEADLINES = {
  specified: 'A specified injury: report to the HSE without delay, and within 10 days.',
  over7: 'Over 7 days off: report to the HSE within 15 days of the accident.',
  public: 'A member of the public taken to hospital: report to the HSE without delay.',
};

/** The deadlines that apply to these ticked prompts, most urgent first. */
export function riddorDeadlines(keys = []) {
  const kinds = new Set(RIDDOR_PROMPTS.filter((p) => keys.includes(p.key)).map((p) => p.deadline));
  return ['specified', 'public', 'over7'].filter((k) => kinds.has(k)).map((k) => RIDDOR_DEADLINES[k]);
}

export default { RIDDOR_PROMPTS, RIDDOR_PROMPT_KEYS, RIDDOR_DEADLINES, riddorDeadlines };

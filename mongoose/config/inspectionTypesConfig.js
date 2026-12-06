/**
 * Inspection types (RAMS PR 10): what is inspected on a site, how often, the
 * law behind it, and the checklist the inspector confirms. "All OK" confirms
 * every line in one tap; a fail picks the lines that failed.
 *
 * everyDays is how long a passing inspection lasts: 1 = each day the item is
 * used (start of the shift), 7 = weekly. Events (bad weather, alteration, an
 * accidental fall of material) need a fresh inspection whatever the date:
 * the checklist reminds, and the inspector records one there and then.
 *
 * outOfUse: whether a fail takes the item out of use by default (the
 * inspector can untick it).
 */

export const INSPECTION_TYPES = {
  scaffold: {
    label: 'Scaffold',
    everyDays: 7,
    law: 'Work at Height Regulations 2005, reg 12 and Schedule 7: before first use, at least every 7 days, and after anything that could affect its safety (alteration, high winds, damage).',
    outOfUse: true,
    checklist: [
      { key: 'base', label: 'Base plates and sole boards sound, on firm ground' },
      { key: 'standards', label: 'Standards plumb, ledgers and transoms in place, ties and bracing complete' },
      { key: 'boards', label: 'Boards complete, secure and not damaged' },
      { key: 'edges', label: 'Guardrails, toe boards and brick guards in place' },
      { key: 'access', label: 'Access ladder or stair secure and fit to use' },
      { key: 'loading', label: 'Not overloaded; materials stacked safely' },
      { key: 'altered', label: 'No unauthorised alterations; tag shows it is safe to use' },
    ],
  },
  excavation: {
    label: 'Excavation',
    everyDays: 1,
    law: 'CDM 2015, reg 22: at the start of every shift, and after any event likely to affect its strength or stability, or a fall of rock, earth or other material.',
    outOfUse: true,
    checklist: [
      { key: 'sides', label: 'Sides supported, battered or stepped; no signs of collapse' },
      { key: 'edges', label: 'Edge protection and barriers in place' },
      { key: 'spoil', label: 'Spoil, materials and plant kept back from the edge' },
      { key: 'access', label: 'Safe way in and out' },
      { key: 'water', label: 'No water building up' },
      { key: 'services', label: 'Buried services located, marked and protected' },
      { key: 'nearby', label: 'Nearby structures and roads not undermined' },
      { key: 'air', label: 'Air safe to breathe (deep or confined excavations)' },
    ],
  },
  ladder: {
    label: 'Ladder or stepladder',
    everyDays: 1,
    law: 'Work at Height Regulations 2005, reg 12: a pre-use check each day it is used, by the user.',
    outOfUse: true,
    checklist: [
      { key: 'stiles', label: 'Stiles straight, not bent, split or cracked' },
      { key: 'rungs', label: 'Rungs or treads secure, not bent or missing' },
      { key: 'feet', label: 'Feet present and in good condition' },
      { key: 'locks', label: 'Locking bars and hinges work (stepladders)' },
      { key: 'clean', label: 'Free of paint, oil, mud and other slippery substances' },
      { key: 'label', label: 'Label or tag legible' },
    ],
  },
  mewp: {
    label: 'MEWP (powered access)',
    everyDays: 1,
    law: 'PUWER 1998 and LOLER 1998: a pre-use check each day it is used. The thorough examination (every 6 months) is separate.',
    outOfUse: true,
    checklist: [
      { key: 'exam', label: 'Thorough examination in date (within 6 months)' },
      { key: 'controls', label: 'Ground and platform controls and emergency stops work' },
      { key: 'lowering', label: 'Emergency lowering works' },
      { key: 'platform', label: 'Guardrails, gate and platform floor sound' },
      { key: 'chassis', label: 'Tyres, outriggers and chassis sound; no hydraulic leaks' },
      { key: 'harness', label: 'Harness and lanyard checked (boom types)' },
      { key: 'ground', label: 'Ground firm and level; no overhead hazards' },
    ],
  },
  plant: {
    label: 'Plant (pre-use)',
    everyDays: 1,
    law: 'PUWER 1998, reg 6 (and LOLER for lifting): a pre-use check each day it is used, as the manufacturer sets out.',
    outOfUse: true,
    checklist: [
      { key: 'daily', label: "Manufacturer's daily checks done (fluids, levels)" },
      { key: 'warnings', label: 'Lights, beacon, horn and reversing alarm work' },
      { key: 'guards', label: 'Guards, mirrors and cameras in place' },
      { key: 'leaks', label: 'No leaks or visible damage' },
      { key: 'running', label: 'Tyres or tracks sound' },
      { key: 'seat', label: 'Seat belt and ROPS/FOPS sound' },
      { key: 'hitch', label: 'Attachments and quick hitch locked (safety pin in)' },
      { key: 'operator', label: 'Operator holds a card for this machine' },
    ],
  },
};

export const INSPECTION_TYPE_KEYS = Object.keys(INSPECTION_TYPES);

export default { INSPECTION_TYPES, INSPECTION_TYPE_KEYS };

/**
 * Starter toolbox talks (RAMS PR 11). Added on request from /toolbox-talks
 * ("Add the starter talks") as Drafts, for Health & Safety to read, change
 * to fit the company and publish. Each is added once (starterKey), so a
 * starter that was deleted or retired isn't added back by pressing it again.
 *
 *   matchWords  words looked for in a site's approved RAMS (titles, scope,
 *               hazards, tasks, plant): a match suggests the talk there
 *   months      1-12 when it is in season (empty: all year)
 *   keyPoints   the few things everyone must take away, read out at the end
 */

const p = (...lines) => lines.map((l) => `<p>${l}</p>`).join('');
const ul = (...items) => `<ul>${items.map((i) => `<li>${i}</li>`).join('')}</ul>`;
const h = (t) => `<h3>${t}</h3>`;

export const STARTER_TALKS = [
  {
    starterKey: 'working-at-height',
    title: 'Working at height',
    summary: 'Falls from height are the biggest killer in construction. Plan it, use the right kit, never take a chance.',
    matchWords: ['height', 'scaffold', 'roof', 'mewp', 'cherry picker', 'platform', 'fall', 'edge'],
    months: [],
    keyPoints: ['Avoid work at height if you can; if not, use the right access for the job', 'Never work at height without the edge protection or harness the RAMS sets out', 'Check your access kit before you use it, every time'],
    contentHtml: h('Why it matters') + p('Falls from height cause more deaths in construction than anything else, and most happen from low heights: a ladder, a van, a trestle.')
      + h('What we do') + ul('Avoid working at height where the job can be done from the ground.', 'Where we can\'t, use access that stops a fall: scaffold, podium or MEWP with guardrails, before harnesses or nets.', 'Only use scaffold that has a tag showing it was inspected in the last 7 days.', 'Keep edges protected and openings covered and marked.', 'Don\'t overload platforms or leave materials where they can fall.')
      + h('Stop if') + p('the access isn\'t right, the weather turns (wind, ice, heavy rain), or the guardrails or tag are missing. Tell the supervisor.'),
  },
  {
    starterKey: 'ladders',
    title: 'Ladders and stepladders',
    summary: 'Ladders are for short, light work. Check it, set it up right, keep three points of contact.',
    matchWords: ['ladder', 'stepladder', 'steps'],
    months: [],
    keyPoints: ['Only for short jobs (about 30 minutes) and light work', 'Pre-use check every day: stiles, rungs, feet, locks', 'Three points of contact; never overreach'],
    contentHtml: h('When a ladder is right') + p('For short duration (around 30 minutes in one position), light work where you can keep a hand free to hold on. Otherwise use a podium, tower or MEWP.')
      + h('Before you climb') + ul('Check it: stiles straight and sound, rungs tight, feet present, stepladder locks working, nothing slippery on it.', 'Stand it on firm, level ground; lean ladders at 1 in 4 and tie or foot them.', 'Extend at least 1 m above where you step off.')
      + h('On it') + ul('Face the ladder and keep three points of contact.', 'Keep your belt buckle between the stiles: don\'t overreach.', 'Don\'t stand on the top three rungs of a ladder or the top step of a stepladder unless it is built for it.'),
  },
  {
    starterKey: 'manual-handling',
    title: 'Manual handling',
    summary: 'Use aids first. When you do lift: plan it, get a good grip, lift with your legs, get help.',
    matchWords: ['manual handling', 'lifting', 'carry', 'heavy', 'blocks', 'kerbs', 'slabs'],
    months: [],
    keyPoints: ['Use a trolley, hoist or second person before you lift alone', 'Plan the route before you pick it up', 'Bend your knees, keep it close, don\'t twist'],
    contentHtml: h('Why it matters') + p('Back and joint injuries from lifting put more people off work than any other injury, and they often last.')
      + h('What we do') + ul('Use mechanical aids first: telehandler, hoist, trolley, vacuum lifter.', 'Order materials in smaller units where we can.', 'Get help for anything heavy or awkward.')
      + h('Lifting well') + ul('Plan: where is it going, is the route clear?', 'Feet apart, bend the knees, get a firm grip.', 'Keep the load close to your waist; don\'t twist, turn your feet.', 'Put it down, then adjust.'),
  },
  {
    starterKey: 'slips-trips',
    title: 'Slips, trips and housekeeping',
    summary: 'A tidy site is a safer site. Clear as you go, keep walkways free, report what you can\'t fix.',
    matchWords: [],
    months: [],
    keyPoints: ['Clear as you go', 'Keep walkways, stairs and exits clear', 'Fix it or report it'],
    contentHtml: h('Why it matters') + p('Slips and trips are the most common cause of injury on site, and almost all of them could have been prevented by tidying up.')
      + h('What we do') + ul('Clear your waste as you go, into the right skip.', 'Keep walkways, stairs and fire exits clear of materials and cables.', 'Route cables and hoses overhead or along edges.', 'Deal with mud, ice and spills straight away, or cordon them off.', 'Keep lighting working in stairways and walkways.')
      + h('If you see it') + p('fix it if it is safe to; if not, report it to the supervisor.'),
  },
  {
    starterKey: 'excavations',
    title: 'Excavations',
    summary: 'Excavations collapse without warning. Supported, protected, inspected every shift.',
    matchWords: ['excavat', 'trench', 'dig', 'groundwork', 'footing', 'foundation'],
    months: [],
    keyPoints: ['Never enter an unsupported trench deeper than knee height without the RAMS saying it is safe', 'Spoil, materials and plant stay back from the edge', 'It is inspected at the start of every shift'],
    contentHtml: h('Why it matters') + p('A cubic metre of soil weighs over a tonne. Trench collapses kill and injure people every year, often in shallow trenches.')
      + h('What we do') + ul('Support, batter or step the sides as the RAMS says.', 'Keep spoil, materials and plant back from the edge.', 'Put edge protection or barriers round it.', 'Give a safe way in and out: a secured ladder or steps.', 'Inspect it at the start of every shift and after anything that could weaken it (rain, a fall of material).')
      + h('Stop if') + p('you see cracks near the edge, water coming in, or the support moving. Get out and tell the supervisor.'),
  },
  {
    starterKey: 'buried-services',
    title: 'Buried services',
    summary: 'Find them before you dig: plans, scan, then hand dig near them.',
    matchWords: ['services', 'cable', 'dig', 'excavat', 'cat scan', 'cat and genny', 'utilities'],
    months: [],
    keyPoints: ['Plans checked and the area scanned before any digging', 'Mark what you find', 'Hand dig within half a metre of a service'],
    contentHtml: h('Why it matters') + p('Striking a live cable can kill or cause serious burns; striking a gas main can cause an explosion. Services are often not where the plans say.')
      + h('What we do') + ul('Get the service plans and check them before work starts.', 'Scan the area with a cable locator (CAT and Genny) and mark what is found.', 'Hand dig trial holes to find them; hand dig within 500 mm of a service.', 'Treat every service as live.')
      + h('If you strike one') + p('stop, keep everyone away, don\'t touch it, and tell the supervisor straight away.'),
  },
  {
    starterKey: 'plant-and-people',
    title: 'Plant and people',
    summary: 'Keep people and moving plant apart. Eye contact, exclusion zones, banksmen.',
    matchWords: ['plant', 'excavator', 'digger', 'dumper', 'telehandler', 'reversing', 'vehicle', 'tracked'],
    months: [],
    keyPoints: ['Stay out of the plant\'s working area unless the operator knows you\'re there', 'Get eye contact before you approach', 'Only trained operators with the right card'],
    contentHtml: h('Why it matters') + p('Being struck by moving plant is one of the main causes of death on site. Operators can\'t see everything.')
      + h('What we do') + ul('Separate pedestrians and plant with barriers and marked routes.', 'Set exclusion zones round working plant.', 'Use a trained banksman for reversing and lifting where the RAMS says.', 'Only operators with the right card for the machine.', 'Do the daily pre-use check before using plant.')
      + h('On foot') + p('Never walk behind reversing plant. Get the operator\'s attention and eye contact before you go near, and wait for them to stop.'),
  },
  {
    starterKey: 'dust-silica',
    title: 'Dust and silica',
    summary: 'Cutting, grinding and drilling make dust that damages lungs for good. Control it at source.',
    matchWords: ['dust', 'silica', 'cutting', 'grinding', 'disc cutter', 'drilling', 'chasing', 'concrete', 'stone'],
    months: [],
    keyPoints: ['Water suppression or extraction on the tool', 'The right mask (FFP3), fit tested, worn properly', 'Clean up with a vacuum, never dry sweep'],
    contentHtml: h('Why it matters') + p('Silica dust from concrete, stone, brick and blocks causes lung disease and cancer. The damage builds up over years and can\'t be undone.')
      + h('What we do') + ul('Use water suppression or on-tool extraction when cutting, grinding or chasing.', 'Wear the mask the RAMS sets out (usually FFP3), face fit tested, clean shaven where it seals.', 'Clean up with an H or M class vacuum, not a brush.', 'Keep others away from dusty work.'),
  },
  {
    starterKey: 'noise-vibration',
    title: 'Noise and vibration',
    summary: 'Loud and vibrating tools damage hearing and hands for good. Limit exposure, wear protection.',
    matchWords: ['noise', 'vibration', 'breaker', 'hav', 'hand-arm', 'compactor', 'chainsaw', 'kango'],
    months: [],
    keyPoints: ['Hearing protection where signs say, and with loud tools', 'Keep to the trigger times for vibrating tools', 'Report tingling or numbness in your fingers'],
    contentHtml: h('Why it matters') + p('Noise-induced hearing loss and hand-arm vibration syndrome (white finger) are permanent and very common in construction.')
      + h('What we do') + ul('Choose quieter, low-vibration tools and keep them maintained.', 'Keep to the trigger times the RAMS sets for vibrating tools; rotate the work.', 'Wear hearing protection in marked zones and with loud tools.', 'Keep warm: cold hands make vibration damage worse.')
      + h('Tell us') + p('if you notice tingling, numbness or white fingers, or ringing in your ears.'),
  },
  {
    starterKey: 'trees-chainsaws',
    title: 'Trees and chainsaws',
    summary: 'Felling and chainsaw work only by trained, carded operators, with a plan for where it falls and how to escape.',
    matchWords: ['tree', 'fell', 'chainsaw', 'chipper', 'arb', 'climbing', 'stump'],
    months: [],
    keyPoints: ['Only carded operators use chainsaws', 'Full chainsaw PPE, every time', 'Exclusion zone of twice the tree height when felling'],
    contentHtml: h('Why it matters') + p('Chainsaws, falling timber and chippers cause serious and fatal injuries every year.')
      + h('What we do') + ul('Only operators with the right chainsaw card do the work.', 'Full chainsaw PPE: helmet, visor, ear defenders, gloves, chainsaw trousers and boots.', 'Plan the felling direction and escape routes before cutting.', 'Keep an exclusion zone of at least twice the tree height.', 'Never feed a chipper past the safety bar; keep loose clothing away.')
      + h('Stop if') + p('the wind picks up, the tree is hung up, or anyone comes into the zone.'),
  },
  {
    starterKey: 'cold-weather',
    title: 'Cold weather',
    summary: 'Ice, short days and cold hands. Dress for it, watch your footing, take warm breaks.',
    matchWords: [],
    months: [11, 12, 1, 2],
    keyPoints: ['Layers, gloves and a hat under the helmet', 'Grit and check for ice before you walk or climb', 'Warm breaks and hot drinks'],
    contentHtml: h('Why it matters') + p('In winter, slips on ice, poor light and cold hands lead to more accidents, and cold makes vibration damage worse.')
      + h('What we do') + ul('Wear layers, gloves and a thermal hat under your helmet.', 'Grit walkways and check ladders, scaffold boards and steps for ice before use.', 'Make sure work areas are well lit as days get shorter.', 'Take warm breaks in the welfare cabin with hot drinks.', 'Stop work at height in ice, high winds or heavy snow.'),
  },
  {
    starterKey: 'sun-and-heat',
    title: 'Sun and heat',
    summary: 'Sunburn, skin cancer and heat stress. Cover up, drink water, take shade breaks.',
    matchWords: [],
    months: [5, 6, 7, 8],
    keyPoints: ['Keep your top on; sunscreen on exposed skin', 'Drink water through the day', 'Shade breaks in the hottest part of the day'],
    contentHtml: h('Why it matters') + p('Outdoor workers get more skin cancer than anyone. Heat also causes exhaustion, dizziness and mistakes.')
      + h('What we do') + ul('Keep your top on and use a helmet brim or neck flap.', 'Use SPF 30 or higher on exposed skin.', 'Drink water regularly, before you feel thirsty.', 'Take breaks in the shade; plan heavy work for cooler times.')
      + h('Watch for') + p('headache, dizziness, cramps or confusion in yourself or others. Get them into the shade, give them water, and tell the supervisor.'),
  },
];

export default { STARTER_TALKS };

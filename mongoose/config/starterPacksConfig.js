/**
 * Starter packs — ready-made company setups a new company switches on, then
 * adjusts in Customise mode (phase 4c).
 *
 * A pack is a versioned bundle of the company config format
 * (companyConfigLayer): module switches, names and addresses, sections and
 * their order, custom details, reminder rules, the built-in saved views it
 * offers and job role changes. Applying packs writes the "starter pack" layer,
 * which sits between the code defaults and the company's own changes
 * (code < starter pack < company), so a company's changes always win and are
 * never overwritten by applying, re-applying or upgrading a pack.
 *
 * Fields:
 *   id, version   bump `version` whenever `layer` changes: companies on an
 *                 older version are offered the update, with a plain diff
 *   kind          'base' (a company has exactly one) or 'add-on' (any number)
 *   label, summary, explain   plain words for the Starter packs page
 *   includes      plain lines: what it gives you, in the owner's words
 *   requires      packs this one can't work without; they are switched on
 *                 with it and can't be taken off while it is on
 *   needsModules  modules that must be allowed by the licence for the pack's
 *                 parts to work (a warning, not a refusal)
 *   layer         the config it contributes (companyConfigLayer format)
 *
 * Order matters when packs are combined: base first, then add-ons in the
 * order listed here, each laid over the one before.
 *
 * Generic only: no company names, people or numbers.
 */

// Every optional module on: the code default, written out so the preview can
// say what the pack switches on.
const CONSTRUCTION_MODULES = { fleet: true, 'job-register': true, payroll: true, documents: true, website: true, finance: true, bank: true };

export default [
  {
    id: 'construction',
    version: 1,
    kind: 'base',
    label: 'Construction',
    icon: 'bi-cone-striped',
    summary: 'For building contractors and trades who work on sites with subcontractors.',
    explain: 'Sets the app up the way a construction company works: jobs run on sites, people sign in and are inducted on site, subcontractors are paid under CIS, and the safety paperwork the law asks for (CDM 2015, RAMS, inspections) is kept with each site.',
    includes: [
      'Sites, with CDM 2015, RAMS and emergency details on every site',
      'Site inductions, toolbox talks, inspections and the accident book',
      'Subcontractors and CIS deductions and returns',
      'Fleet: vans, MOTs, insurance and servicing',
      'Attendance, holiday and HR for your own people',
      'The Job Register, documents and payroll, if your licence includes them',
    ],
    requires: ['site-safety', 'cis'],
    needsModules: [],
    layer: {
      modules: CONSTRUCTION_MODULES,
    },
  },
  {
    id: 'general',
    version: 1,
    kind: 'base',
    label: 'General business',
    icon: 'bi-briefcase',
    summary: 'For service and office businesses with staff and vehicles, but no building sites.',
    explain: 'Keeps the parts every employer needs (people, HR, holiday, attendance, tasks and fleet) and leaves out the construction parts: no CIS, no CDM, no site safety paperwork. The places you send people are called jobs.',
    includes: [
      'People, HR, holiday and attendance',
      'Tasks and reminders',
      'Fleet: vans, MOTs, insurance and servicing',
      'Jobs (the places your people work), without the construction safety parts',
    ],
    requires: [],
    needsModules: [],
    layer: {
      modules: { fleet: true, cis: false, cdm: false, 'health-safety': false, 'job-register': false },
      models: {
        site: { one: 'Job', many: 'Jobs' },
      },
      views: { 'my-live-sites': false, 'sites-nobody-in-charge': false, 'sites-past-end': false },
      roles: {
        contractsManager: { disabled: true },
        quantitySurveyor: { disabled: true },
        siteManager: { disabled: true },
        supervisor: { disabled: true },
        healthSafetyAdvisor: { disabled: true },
        fleetManager: { label: 'Fleet Manager' },
      },
      reminders: [
        { id: 'pack-general-vehicle-driver', model: 'vehicle', missing: 'employeeId', who: 'fleetManager', day: 'mon', on: true },
      ],
    },
  },
  {
    id: 'site-safety',
    version: 1,
    kind: 'add-on',
    label: 'Site safety (CDM 2015)',
    icon: 'bi-clipboard-check',
    summary: 'For any company that does building work, even now and then.',
    explain: 'Switches on the health and safety part of the app and the CDM 2015 details on each site, so the inductions, RAMS, toolbox talks, inspections and accident book the law asks for are kept in one place.',
    includes: [
      'CDM 2015 and emergency details on every site',
      'RAMS, site inductions, toolbox talks and inspections',
      'Training records and cards, the accident book and health surveillance',
    ],
    requires: [],
    needsModules: [],
    layer: {
      modules: { 'health-safety': true, cdm: true },
    },
  },
  {
    id: 'cis',
    version: 1,
    kind: 'add-on',
    label: 'Construction Industry Scheme',
    icon: 'bi-bank',
    summary: 'For contractors who pay subcontractors under CIS.',
    explain: 'Switches on CIS: subcontractor deduction rates, HMRC verification, the CIS dashboard and the monthly return. It works from the purchases in your accounts, so it needs the Finance part of the app.',
    includes: [
      'Subcontractor rates and HMRC verification',
      'The CIS dashboard and monthly returns',
    ],
    requires: [],
    needsModules: ['finance'],
    layer: {
      modules: { cis: true },
    },
  },
];

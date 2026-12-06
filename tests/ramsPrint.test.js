import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import mongoose from 'mongoose';
import ejs from 'ejs';
import {
  requiredTraining, personKey, cardState, checkCards, planPeople, unsignedPeople, versionIds,
} from '../mongoose/services/ramsPrintService.js';
import { canViewRams } from '../mongoose/controllers/ramsPrintController.js';
import { fullChecklist, withRisk, highestResidual } from '../mongoose/services/ramsBuilderService.js';
import { LIKELIHOOD, SEVERITY, risk } from '../mongoose/services/ramsTaskService.js';
import { EMERGENCY_FIELDS } from '../mongoose/services/siteEmergencyService.js';
import { assessCdm } from '../mongoose/services/cdmService.js';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const view = path.join(root, 'mongoose/views/tailwindcss/healthSafety/ramsPrint.ejs');
const oid = () => new mongoose.Types.ObjectId();
const now = new Date('2026-12-06T12:00:00Z');
const past = new Date('2026-01-01');
const future = new Date('2028-01-01');

describe('RAMS print: cards', () => {
  it('collects the training the tasks need, once each', () => {
    assert.deepEqual(requiredTraining([{ requiredTraining: ['IPAF', 'PASMA'] }, { requiredTraining: ['IPAF'] }, {}]), ['IPAF', 'PASMA']);
  });

  it('keys a person by employee, firm, or firm and operative name', () => {
    const e = oid(); const s = oid();
    assert.equal(personKey({ employeeId: e }), `e:${e}`);
    assert.equal(personKey({ employeeId: { _id: e, name: 'X' } }), `e:${e}`);
    assert.equal(personKey({ subcontractorId: s }), `s:${s}`);
    assert.equal(personKey({ subcontractorId: s, personName: '  Ann   LEE ' }), `s:${s}:ann lee`);
    assert.equal(personKey({}), '');
  });

  it('a card is expired, unchecked or ok', () => {
    assert.equal(cardState({ expiryDate: past, checkedDate: past }, now), 'expired');
    assert.equal(cardState({ expiryDate: future }, now), 'unchecked');
    assert.equal(cardState({ expiryDate: null, checkedDate: past }, now), 'ok');
  });

  it('flags missing, expired and unchecked training, and no site card', () => {
    const r = checkCards([
      { type: 'IPAF', expiryDate: past, checkedDate: past },
      { type: 'PASMA', expiryDate: future },
      { type: 'Manual Handling', checkedDate: past },
    ], ['IPAF', 'PASMA', 'Chainsaw (NPTC/Lantra)'], now);
    assert.deepEqual(r.problems, ['IPAF expired 01/01/2026', 'PASMA not checked', 'No Chainsaw (NPTC/Lantra) on record', 'No site card on record']);
    assert.equal(r.firstAider, false);
    // Courses the work doesn't need aren't listed.
    assert.deepEqual(r.cards.map((c) => c.type), ['IPAF', 'PASMA']);
  });

  it('a good card beats an expired one of the same type; an expired card held is flagged', () => {
    const r = checkCards([
      { type: 'CSCS card', cardNumber: '1', expiryDate: past, checkedDate: past },
      { type: 'CSCS card', cardNumber: '2', expiryDate: future, checkedDate: past },
      { type: 'CPCS card', cardNumber: '3', expiryDate: past, checkedDate: past },
      { type: 'First Aid at Work', expiryDate: future, checkedDate: past },
    ], [], now);
    assert.deepEqual(r.problems, ['CPCS card expired 01/01/2026']);
    assert.equal(r.firstAider, true);
  });
});

describe('RAMS print: people', () => {
  const emp = oid(); const sub = oid(); const gone = oid();
  const assignments = [
    { assignedEmployees: [{ _id: emp, name: 'Zed Worker' }], assignedSubcontractors: [{ _id: sub, Name: 'Trees Ltd' }] },
    { assignedEmployees: [{ _id: emp, name: 'Zed Worker' }], assignedSubcontractors: [] },
  ];
  const rams = { version: 2, tasks: [{ requiredTraining: ['IPAF'] }] };

  it('lists planned people, briefed people and named operatives, with signing status', () => {
    const briefings = [
      { employeeId: { _id: emp, name: 'Zed Worker' }, ramsVersion: 2, date: new Date('2026-12-01') },
      { employeeId: { _id: gone, name: 'Gone Away' }, ramsVersion: 1, date: new Date('2026-10-01') },
      { subcontractorId: sub, personName: 'Ann Lee', ramsVersion: 2, date: new Date('2026-12-02') },
    ];
    const records = [
      { employeeId: emp, type: 'IPAF', expiryDate: future, checkedDate: past },
      { employeeId: emp, type: 'CSCS card', cardNumber: 'C1', expiryDate: future, checkedDate: past },
      { subcontractorId: sub, personName: 'ann lee', type: 'CSCS card', cardNumber: 'A1', expiryDate: future, checkedDate: past },
      { subcontractorId: sub, type: 'IPAF', expiryDate: future, checkedDate: past },
    ];
    const people = planPeople({ assignments, briefings, records, rams, firmNames: new Map([[String(sub), 'Trees Ltd']]), now });
    assert.deepEqual(people.map((p) => [p.name, p.kind]), [
      ['Ann Lee', 'operative'], ['Gone Away', 'employee'], ['Trees Ltd', 'subcontractor'], ['Zed Worker', 'employee'],
    ]);
    const [ann, goneP, firm, zed] = people;
    assert.equal(ann.firm, 'Trees Ltd');
    assert.deepEqual(ann.cards.map((c) => c.cardNumber), ['A1']);
    assert.deepEqual(ann.problems, ['No IPAF on record']);
    assert.ok(ann.signed);
    assert.equal(goneP.signed, null);
    assert.equal(goneP.signedOlder, 1);
    assert.deepEqual(firm.problems, ['No site card on record']);
    assert.deepEqual(zed.problems, []);
    assert.deepEqual(unsignedPeople(people).map((p) => p.name), ['Gone Away', 'Trees Ltd']);
  });
});

describe('RAMS print: access', () => {
  const site = oid();
  const req = (roles, siteIds = []) => ({ user: { _id: oid(), role: 'employee', roles }, _projectScope: Promise.resolve({ siteIds }) });

  it('Health & Safety sees every site; a Site Manager only their own', async () => {
    assert.equal(await canViewRams({ user: { _id: oid(), role: 'admin' } }, site), true);
    assert.equal(await canViewRams({}, site), false);
    assert.equal(await canViewRams(req(['siteManager'], [site]), site), true);
    assert.equal(await canViewRams(req(['siteManager'], [oid()]), site), false);
    assert.equal(await canViewRams(req([]), site), false);
  });
});

describe('RAMS print page', () => {
  const base = () => {
    const hazardRows = [{ hazard: 'Falling branches', whoAtRisk: 'Ground crew', likelihoodBefore: 4, severityBefore: 4, controls: 'Exclusion zone', likelihoodAfter: 2, severityAfter: 3 }];
    return {
      title: 't', cspNonce: 'n',
      rams: { uuid: 'r1', title: 'Hedge cutting', version: 2, status: 'Approved', approvedDate: past, reviewDate: future, builder: true,
        tasks: [{ title: 'Hedge cutting', version: 3, plant: 'Hedge trimmer' }], plant: [{ label: 'Van AB12 CDE' }],
        linkedAssessments: ['Manual handling'], selfApprovalReason: 'Only admin on holiday cover', sequence: ['Arrive', 'Cut', 'Leave'] },
      built: true,
      site: { title: 'Site A', location: '1 Road', startDate: past, endDate: future, cdm: { principalContractorName: 'Big Co' } },
      project: { Number: 12, Name: 'Hedges', CustomerName: 'Client Ltd' },
      cdm: assessCdm({ clientType: 'commercial', contractors: 'one', durationDays: 5, peakWorkers: 3, weDesign: false }),
      emergency: { aeName: 'General Hospital', aeAddress: 'A Street', accessRoute: 'Main gate', firstAidLocation: 'Van', assemblyPoint: 'Gate', welfareLocation: 'Client toilets' },
      emergencyFields: EMERGENCY_FIELDS,
      standards: { HS_POLICY_STATEMENT: 'We care.', HS_EMERGENCY_PROCEDURE: 'Call 999.', HS_WELFARE_STANDARD: 'Toilets and hot water.', HS_COMPETENT_PERSON: 'A. Adviser' },
      letterhead: { companyName: 'Our Firm' },
      checklist: fullChecklist([{ key: 'asbestos', answer: 'no' }]),
      hazardRows: withRisk(hazardRows), residual: highestResidual(hazardRows),
      likelihood: LIKELIHOOD, severity: SEVERITY, risk,
      substances: ['Petrol'], ppe: ['Gloves'], sequence: ['Arrive', 'Cut', 'Leave'],
      people: [
        { name: 'Zed Worker', kind: 'employee', cards: [{ type: 'CSCS card', cardNumber: 'C1', expiryDate: future }], problems: [], firstAider: true, signed: past },
        { name: 'Ann Lee', kind: 'operative', firm: 'Trees Ltd', cards: [], problems: ['No site card on record'], firstAider: false, signed: null, signedOlder: 1 },
      ],
      required: ['IPAF'], firstAiders: ['Zed Worker'],
      preparedByName: 'author', approvedByName: 'approver', printedAt: now,
    };
  };

  it('prints Parts A to L from the RAMS, site and company standards', async () => {
    const html = await ejs.renderFile(view, base(), { async: true });
    for (const part of 'abcdefghijkl') assert.match(html, new RegExp(`id="part-${part}"`));
    assert.match(html, /Client Ltd/);
    assert.match(html, /Big Co/);
    assert.match(html, /We care\./);
    assert.match(html, /Call 999\./);
    assert.match(html, /Toilets and hot water\./);
    assert.match(html, /Client toilets/);
    assert.match(html, /A\. Adviser/);
    assert.match(html, /Only admin on holiday cover/);
    assert.match(html, /General Hospital/);
    assert.match(html, /Van AB12 CDE/);
    assert.match(html, /16 High/);
    assert.match(html, /6 Medium/);
    assert.match(html, /No site card on record/);
    assert.match(html, /Only v1/);
    assert.match(html, /Trees Ltd/);
    assert.match(html, /x-data="printPage"/);
    assert.doesNotMatch(html, /id="rams-draft-banner"/);
    assert.doesNotMatch(html, /<script/);
    assert.doesNotMatch(html, / style="/);
  });

  it('marks a draft not for use and flags missing site details', async () => {
    const locals = base();
    locals.rams.status = 'Draft';
    locals.emergency = {};
    locals.cdm = null;
    locals.firstAiders = [];
    const html = await ejs.renderFile(view, locals, { async: true });
    assert.match(html, /id="rams-draft-banner"/);
    assert.match(html, /CDM section hasn't been filled in/);
    assert.match(html, /Not recorded for this site/);
    assert.match(html, /No one planned here holds an in-date first aid certificate/);
  });

  it('prints a hand-written RAMS with its own text in place of the builder parts', async () => {
    const locals = base();
    Object.assign(locals, { built: false, people: [], firstAiders: [] });
    Object.assign(locals.rams, { builder: false, scope: 'Cut the hedge', hazards: 'Sharp blades', controls: 'Guards on' });
    const html = await ejs.renderFile(view, locals, { async: true });
    assert.match(html, /Cut the hedge/);
    assert.match(html, /Sharp blades/);
    assert.doesNotMatch(html, /id="part-b"/);
    assert.match(html, /Nobody is planned on this site/);
  });
});

describe('RAMS print: earlier versions', () => {
  it('walks back through the versions a RAMS replaced, stopping at a loop', async () => {
    const [a, b, c] = [oid(), oid(), oid()];
    const docs = new Map([[String(b), { supersedes: c }], [String(c), { supersedes: b }]]);
    const db = { INTERNAL: { rams: { findById: (id) => ({ select: () => ({ lean: async () => docs.get(String(id)) || null }) }) } } };
    const ids = await versionIds({ _id: a, supersedes: b }, db);
    assert.deepEqual(ids.map(String), [a, b, c].map(String));
    assert.deepEqual((await versionIds({ _id: a }, db)).map(String), [String(a)]);
  });
});

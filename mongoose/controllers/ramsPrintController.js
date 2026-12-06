import path from 'path';
import mdb from '../services/mongooseDatabaseService.js';
import rbac from '../config/rolePermissionsConfig.js';
import projectScope from '../services/projectScopeService.js';
import { assessCdm } from '../services/cdmService.js';
import { EMERGENCY_FIELDS } from '../services/siteEmergencyService.js';
import { companyStandards } from '../services/hsStandardsService.js';
import { loadPeople } from '../services/ramsPrintService.js';
import {
  fullChecklist, withRisk, highestResidual, substancesOf, requiredPpe,
} from '../services/ramsBuilderService.js';
import { LIKELIHOOD, SEVERITY, risk } from '../services/ramsTaskService.js';

/**
 * GET /rams/:uuid/print — the RAMS as one printable document (Parts A–L),
 * saved as PDF from the browser. Health & Safety at view on every site, or
 * a Site Manager / Supervisor on their own site.
 */

const view = path.join('tailwindcss', 'healthSafety', 'ramsPrint');
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

/** May this viewer read RAMS on this site? */
export async function canViewRams(req, siteId, db = mdb) {
  const user = req?.user;
  if (!user) return false;
  if (rbac.hasGroup(user, 'healthSafety', 'view')) return true;
  if (!rbac.hasGroup(user, 'healthSafety', 'view', { project: true })) return false;
  const scope = await projectScope.forRequest(req, db);
  return (scope.siteIds || []).some((s) => String(s) === String(siteId));
}

const notFound = () => Object.assign(new Error('RAMS not found'), { statusCode: 404 });

/**
 * Everything the RAMS document (ramsPrint.ejs) needs, for the print page and
 * for the worker's own copy on their phone (ramsSignController, `worker`).
 */
export async function printLocals(rams) {
  const site = await mdb.INTERNAL.site.findById(rams.siteId).lean();
  const ids = [rams.preparedBy, rams.approvedBy].filter(Boolean);
  const [letterhead, users, project, partF] = await Promise.all([
    mdb.INTERNAL.letterhead.findOne().select('-logoData').lean(),
    ids.length ? mdb.INTERNAL.user.find({ _id: { $in: ids } }).select('username').lean() : [],
    site?.projectId && mdb.REST?.project ? mdb.REST.project.findById(site.projectId).select('Number Name CustomerName').lean() : null,
    loadPeople(rams),
  ]);
  const names = new Map(users.map((u) => [String(u._id), u.username]));
  const tasks = rams.tasks || [];
  return {
    title: `${rams.title} — RAMS`,
    rams,
    built: !!rams.builder,
    site: site || {},
    project,
    cdm: site?.cdm ? assessCdm(site.cdm) : null,
    emergency: site?.emergency || {},
    emergencyFields: EMERGENCY_FIELDS,
    standards: companyStandards(),
    letterhead: letterhead || {},
    checklist: fullChecklist(rams.checklist || []),
    risk,
    hazardRows: withRisk(rams.hazardRows || []),
    residual: highestResidual(rams.hazardRows || []),
    likelihood: LIKELIHOOD,
    severity: SEVERITY,
    substances: substancesOf(tasks),
    ppe: rams.builder ? [...new Set([...requiredPpe(tasks), ...(rams.ppe || [])])] : (rams.ppe || []),
    sequence: rams.sequence || [],
    ...partF,
    preparedByName: rams.preparedBy ? names.get(String(rams.preparedBy)) || '' : '',
    approvedByName: rams.approvedBy ? names.get(String(rams.approvedBy)) || '' : '',
    printedAt: new Date(),
  };
}

export const getPrint = async (req, res, next) => {
  try {
    const uuid = String(req.params.uuid || '');
    if (!UUID.test(uuid)) return next(notFound());
    const rams = await mdb.INTERNAL.rams.findOne({ uuid }).lean();
    if (!rams) return next(notFound());
    if (!(await canViewRams(req, rams.siteId))) {
      return next(Object.assign(new Error("You can't see RAMS on this site."), { statusCode: 403 }));
    }
    res.render(view, await printLocals(rams));
  } catch (err) {
    next(err);
  }
};

export default { getPrint, canViewRams, printLocals };

/**
 * lineItemRefsService — the names (and links) behind a synced invoice's,
 * quote's or purchase's line items: each line's ProjectNumber and NominalCode,
 * so the items card shows "#99001 Project name · Nominal name (9101)" rather
 * than bare codes. One lookup per kind, shared by every money record page.
 */
import mdb from './mongooseDatabaseService.js';
import { linkTo } from '../../services/linkService.js';

// Who may open a project page. Others (a subcontractor reading their own
// purchase) get the name without a link that would 403.
const PROJECT_READERS = ['admin', 'accountant'];

/** { lineItemProjects: { [Number]: { uuid, Number, name, href } }, lineItemNominals: { [Code]: name } } */
export async function lineItemRefs(item, req, db = mdb) {
  const lines = Array.isArray(item?.LineItems) ? item.LineItems : [];
  const projectNumbers = [...new Set(lines.map((li) => li?.ProjectNumber).filter((n) => n != null && n !== 0 && n !== ''))]
    .map(Number).filter(Number.isFinite);
  const nominalCodes = [...new Set(lines.map((li) => li?.NominalCode).filter((n) => n != null && n !== ''))]
    .map(Number).filter(Number.isFinite);
  const lineItemProjects = {};
  const lineItemNominals = {};
  if (projectNumbers.length && db.REST?.project) {
    const canRead = PROJECT_READERS.includes(req?.user?.role);
    const projects = await db.REST.project.find({ Number: { $in: projectNumbers } }).select('uuid Number Name').lean();
    for (const p of projects) {
      lineItemProjects[p.Number] = {
        uuid: canRead ? p.uuid : null,
        Number: p.Number,
        name: p.Name,
        href: canRead ? linkTo('project', p) : null,
      };
    }
  }
  if (nominalCodes.length && db.REST?.nominal) {
    const nominals = await db.REST.nominal.find({ Code: { $in: nominalCodes } }).select('Code Name').lean();
    for (const n of nominals) lineItemNominals[n.Code] = n.Name;
  }
  return { lineItemProjects, lineItemNominals };
}

export default { lineItemRefs };

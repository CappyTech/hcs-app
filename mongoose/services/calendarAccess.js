/**
 * Who may open the calendar at all. One rule, used by the page, the header
 * link and page search, so search never offers a page that then refuses.
 * Anyone with a real job role may; otherwise everyone but role none and HMRC.
 */
import rbac from '../config/rolePermissionsConfig.js';

const NO_CALENDAR = new Set(['none', 'hmrc']);

export function canOpenCalendar(user) {
  if (!user) return false;
  if (rbac.jobRolesOf(user).length) return true;
  return !NO_CALENDAR.has(user.role || 'none');
}

export default { canOpenCalendar };

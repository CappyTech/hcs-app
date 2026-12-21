/**
 * Admin → Licence: what this deployment's licence covers, when it ends, how
 * the last check-in with hcs-control went, and a place to paste a licence.
 *
 * Both POSTs stay open while the app is read-only (licenceService), because
 * this is how a lapsed deployment is brought back.
 */

import path from 'path';
import licenceService from '../../services/licenceService.js';
import moduleService from '../../services/moduleService.js';
import checkIn from '../services/licenceCheckInService.js';

const STATE_LABELS = {
  unenforced: 'Not enforced on this deployment',
  missing: 'No licence installed',
  invalid: 'Licence could not be checked',
  valid: 'Licensed',
  expiring: 'Licence expiring soon',
  grace: 'Licence expired (grace period)',
  lapsed: 'Licence lapsed (read-only)',
};

/** GET /admin/licence */
export const getLicence = (req, res) => {
  const s = licenceService.status();
  const modules = moduleService.MODULES.map((m) => ({
    id: m.id,
    label: m.label,
    licensed: !!m.licensed,
    // A module that needs a paid add-on (CIS needs Finance) comes with it.
    via: (m.requires || []).map((r) => moduleService.MODULES.find((x) => x.id === r)).find((r) => r?.licensed)?.label || null,
    included: !m.licensed || !s.enforced || !!s.licence?.modules.includes(m.id),
    enabled: moduleService.isEnabled(m.id),
    reason: moduleService.offReason(m.id),
  }));
  res.render(path.join('tailwindcss', 'admin', 'licence'), {
    title: 'Licence',
    status: s,
    stateLabel: STATE_LABELS[s.state] || s.state,
    modules,
    checkInConfigured: checkIn.isConfigured(),
    lastCheckIn: checkIn.lastResult(),
  });
};

/** POST /admin/licence — install a pasted licence. */
export const postLicence = async (req, res) => {
  const token = String(req.body.licence || '').replace(/\s+/g, '');
  if (!token) {
    req.flash('error', 'Paste a licence key first.');
    return res.redirect('/admin/licence');
  }
  if (!licenceService.isEnforced()) {
    req.flash('error', 'Licensing is not enforced on this deployment (no LICENCE_PUBLIC_KEY), so there is nothing to check a licence against.');
    return res.redirect('/admin/licence');
  }
  try {
    const changed = await checkIn.acceptLicence(token, req.user?.username || null);
    req.flash('success', changed ? 'Licence installed.' : 'That licence is already installed.');
  } catch (err) {
    req.flash('error', 'Licence not installed: ' + err.message);
  }
  res.redirect('/admin/licence');
};

/** POST /admin/licence/check-in — check in with hcs-control now. */
export const postCheckIn = async (req, res) => {
  if (!checkIn.isConfigured()) {
    req.flash('error', 'This deployment is not connected to hcs-control.');
    return res.redirect('/admin/licence');
  }
  const r = await checkIn.checkIn({ throwOnFailure: false });
  if (r.ok) req.flash('success', r.renewed ? 'Checked in with hcs-control and installed a renewed licence.' : 'Checked in with hcs-control. The licence is up to date.');
  else req.flash('error', 'Check-in failed: ' + r.error);
  res.redirect('/admin/licence');
};

export default { getLicence, postLicence, postCheckIn };

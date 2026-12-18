import express from 'express';
import authService from '../../services/authService.js';
import ctrl from '../controllers/alertsController.js';

/**
 * Settings → System → Alerts. The GETs are served at /settings/system/alerts…
 * (settingsAreasConfig moves them); forms post to these /admin addresses.
 * System at manage only: admins, or a job role given it.
 */
const router = express.Router();
const guard = authService.ensureGroup('system', 'manage');

router.get('/admin/alerts', guard, ctrl.getIndex);
router.get('/admin/alerts/history', guard, ctrl.getHistory);
router.get('/admin/alerts/destinations/new', guard, ctrl.getNew);
router.get('/admin/alerts/destinations/:uuid/edit', guard, ctrl.getEdit);
router.post('/admin/alerts/destinations', guard, ctrl.postCreate);
router.post('/admin/alerts/destinations/:uuid', guard, ctrl.postUpdate);
router.post('/admin/alerts/destinations/:uuid/delete', guard, ctrl.postDelete);
router.post('/admin/alerts/destinations/:uuid/test', guard, ctrl.postTest);
router.post('/admin/alerts/rules', guard, ctrl.postRules);

export default router;

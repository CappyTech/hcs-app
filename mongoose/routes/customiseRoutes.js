import express from 'express';
import authService from '../../services/authService.js';
import customise from '../controllers/customiseController.js';

/**
 * Customise mode (company owners shape the app on its real pages) and its two
 * settings pages. Every route: signed in, and the company owner (admin role
 * or the Director job role) — customiseController.ensureCustomise.
 */
const router = express.Router();
const guard = [authService.ensureAuthenticated, customise.ensureCustomise];

router.post('/customise/mode', ...guard, customise.postMode);
router.get('/customise/page/:model', ...guard, customise.getPage);
router.post('/customise/preview', ...guard, customise.postPreview);
router.post('/customise/change', ...guard, customise.postChange);
router.post('/customise/undo', ...guard, customise.postUndo);
router.post('/customise/restore', ...guard, customise.postRestore);

router.get('/settings/customise', ...guard, customise.getSettings);
router.get('/settings/reminders', ...guard, customise.getReminders);

export default router;

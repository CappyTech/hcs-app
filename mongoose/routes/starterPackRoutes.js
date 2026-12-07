import express from 'express';
import authService from '../../services/authService.js';
import customise from '../controllers/customiseController.js';
import starterPacks from '../controllers/starterPackController.js';

/**
 * The Starter packs settings page's forms (phase 4c). Every route: signed in, and the
 * company owner (admin role or the Director job role), as for Customise mode.
 */
const router = express.Router();
const guard = [authService.ensureAuthenticated, customise.ensureCustomise];

// GET /settings/starter-packs is the settings area itself (settingsAreaRoutes).
router.post('/settings/starter-packs/apply', ...guard, starterPacks.postApply);
router.post('/settings/starter-packs/undo', ...guard, starterPacks.postUndo);

export default router;

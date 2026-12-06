import express from 'express';
const router = express.Router();
import authService from '../../services/authService.js';
import ctrl from '../controllers/hsStandardsController.js';

// Company health and safety standards: Health & Safety at view reads them,
// at manage edits them.
router.get('/health-safety/standards', authService.ensureGroup('healthSafety', 'view'), ctrl.getStandards);
router.post('/health-safety/standards', authService.ensureGroup('healthSafety', 'manage'), ctrl.postStandards);

export default router;

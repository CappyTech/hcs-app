import express from 'express';
const router = express.Router();
import authService from '../../services/authService.js';
import ctrl from '../controllers/checklistController.js';

// Tick or untick a hand step on a starter or leaver checklist. Same access
// as editing the checklist itself.
router.post('/employeechecklists/:uuid/steps/:step', authService.ensureModelAccess('employeeChecklist', 'u'), ctrl.postStep);

export default router;

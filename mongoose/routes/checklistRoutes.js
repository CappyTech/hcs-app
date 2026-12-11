import express from 'express';
const router = express.Router();
import authService from '../../services/authService.js';
import ctrl from '../controllers/checklistController.js';

// Tick or untick a hand step on a starter or leaver checklist. Same access
// as editing the checklist itself.
router.post('/employeechecklists/:uuid/steps/:step', authService.ensureModelAccess('employeeChecklist', 'u'), ctrl.postStep);

// One more keeping-in-touch day on a family leave record. Same access as editing it.
router.post('/familyleaves/:uuid/kit-day', authService.ensureModelAccess('familyLeave', 'u'), ctrl.postKitDay);

export default router;

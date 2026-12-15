import express from 'express';
const router  = express.Router();
import authService from '../../services/authService.js';
import learningController from '../controllers/learningController.js';

// Fixed paths first, so a job page (/learning/:jobId) never shadows them.
router.get('/learning', authService.ensureAnyRole(), learningController.getIndex);
router.get('/learning/guide', authService.ensureAnyRole(), learningController.getGuide);
router.post('/learning/mode', authService.ensureAnyRole(), learningController.postMode);
router.post('/learning/mode/:userUuid', authService.ensureRole('admin'), learningController.postModeFor);
router.post('/learning/step', authService.ensureAnyRole(), learningController.postStep);
router.post('/learning/stop', authService.ensureAnyRole(), learningController.postStop);
router.post('/learning/tips/:tipId/dismiss', authService.ensureAnyRole(), learningController.postDismissTip);

router.get('/learning/:jobId', authService.ensureAnyRole(), learningController.getJob);
router.post('/learning/:jobId/start', authService.ensureAnyRole(), learningController.postStart);

export default router;

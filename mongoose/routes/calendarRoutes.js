import express from 'express';
import authService from '../../services/authService.js';
import { getCalendar } from '../controllers/calendarController.js';

// The company calendar. Every signed-in person may open it (bar role none and
// HMRC); what each sees is decided per record in calendarService.
const router = express.Router();

router.get('/calendar', authService.ensureAuthenticated, getCalendar);

export default router;

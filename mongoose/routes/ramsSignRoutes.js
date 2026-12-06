import express from 'express';
import rateLimit from 'express-rate-limit';
import sign from '../controllers/ramsSignController.js';

const router = express.Router();

// Worker sign-off: the person briefed confirms on their own phone.
// /my-rams: anyone signed in; the controller shows only briefings for the
// user's linked employee (or a subcontractor account's own firm).
router.get('/my-rams', sign.getMine);
router.get('/my-rams/:uuid', sign.getMineOne);
router.post('/my-rams/:uuid', sign.postMineOne);
// /sign-rams: a one-time link, no sign-in (authService PUBLIC_PATHS). The
// token is the only key, so a tight per-IP limit stops guessing on top of
// the global limiter.
const signLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 40,
  standardHeaders: true,
  legacyHeaders: false,
  message: 'Too many requests, please try again later.',
});
router.get('/sign-rams', signLimiter, sign.getLink);
router.post('/sign-rams', signLimiter, sign.postLink);

export default router;

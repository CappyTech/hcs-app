/**
 * learningController — the /learning pages (jobs taught step by step) and the
 * progress routes the in-page guide calls.
 *
 * Every job, step and tip id in a request is checked against what this person
 * may see (learningService) before anything is stored; anything else is a 404.
 * Progress POSTs answer JSON to the guide script (XHR / Accept: json) and
 * redirect plain forms.
 */
import config from '../config/learningConfig.js';
import accessGroups from '../config/accessGroupsConfig.js';
import learning from '../services/learningService.js';
import prefs from '../services/learningPreferenceService.js';
import mdb from '../services/mongooseDatabaseService.js';
import { returnTo } from '../../services/returnToService.js';

const notFound = (message = 'Not found.') => ({ statusCode: 404, name: 'NotFoundError', message });

const BASE_LABELS = {
  admin: 'Admin',
  accountant: 'Accountant',
  employee: 'Employee',
  subcontractor: 'Subcontractor',
  client: 'Client',
  hmrc: 'HMRC',
};

/** A role slug in words: a job role's own label, else the base role's name. */
function roleLabel(slug) {
  return accessGroups.jobRoles[slug]?.label || BASE_LABELS[slug] || slug;
}

/** Who does a step, in words: its roles bar admin (admin does every step), unless only admin does it. */
export function whoDoes(roles = []) {
  const named = roles.filter((r) => r !== 'admin');
  const list = (named.length ? named : roles).map(roleLabel);
  if (list.length <= 1) return list[0] || '';
  return `${list.slice(0, -1).join(', ')} or ${list[list.length - 1]}`;
}

/** Who does a step, in words, from its access (job roles as rbac knows them now). */
const stepWho = (step) => whoDoes(learning.doersOf(step));

/** Adds `who` to each step, and to the job (everyone who does an in-app step). */
function withWho(job) {
  const all = [...new Set(job.steps.filter((s) => !s.offApp).flatMap((s) => learning.doersOf(s)))];
  return { ...job, who: whoDoes(all), steps: job.steps.map((s) => ({ ...s, who: stepWho(s) })) };
}

/**
 * When the job passes to someone else before this step: the other people's
 * in-app steps between the person's previous own step and this one, as one
 * line ("Before this, the job passes on: Plan the week (Accountant, ...)."),
 * or null when there are none.
 */
export function handoffBefore(job, stepIndex) {
  const prev = learning.nextMine(job, stepIndex, -1);
  const others = job.steps.slice(prev + 1, stepIndex).filter((s) => !s.mine && !s.offApp);
  if (!others.length) return null;
  const parts = others.map((s) => `${s.title} (${stepWho(s) || 'someone else'})`);
  return `Before this, the job passes to someone else: ${parts.join('; ')}.`;
}

const wantsJson = (req) => !!req.xhr || /application\/json/.test(req.get?.('accept') || '');

/** The step as the guide script sees it. `index` is 1-based among the person's own in-app steps. */
function stepView(job, stepIndex) {
  const step = job.steps[stepIndex];
  const mine = job.steps.filter((s) => s.mine && !s.offApp);
  return {
    id: step.id,
    title: step.title,
    text: step.text,
    targets: step.targets || [],
    index: mine.findIndex((s) => s.id === step.id) + 1,
    ofMine: mine.length,
    open: step.open || null,
    handoff: handoffBefore(job, stepIndex),
  };
}

export async function getIndex(req, res, next) {
  try {
    const jobs = learning.visibleJobs(req.user).map(withWho);
    const pref = await prefs.get(req.user?._id);
    const areas = config.AREAS.filter((a) => jobs.some((j) => j.area === a.id));
    res.render('tailwindcss/learning/index', { title: 'Learning', areas, jobs, pref });
  } catch (err) {
    next(err);
  }
}

export async function getJob(req, res, next) {
  try {
    const job = learning.jobFor(req.user, req.params.jobId);
    if (!job) return next(notFound('Learning job not found.'));
    const pref = await prefs.get(req.user?._id);
    const area = config.AREAS.find((a) => a.id === job.area) || null;
    res.render('tailwindcss/learning/job', { title: job.title, job: withWho(job), area, pref });
  } catch (err) {
    next(err);
  }
}

const isOn = (value) => value === 'on' || value === true || value === 'true';

export async function postMode(req, res, next) {
  try {
    const enabled = isOn(req.body?.enabled);
    await prefs.setEnabled(req.user._id, enabled);
    if (wantsJson(req)) return res.json({ enabled });
    req.flash?.('success', enabled ? 'Learning mode is on.' : 'Learning mode is off.');
    res.redirect(returnTo(req, '/learning'));
  } catch (err) {
    next(err);
  }
}

export async function postModeFor(req, res, next) {
  try {
    const Users = mdb.INTERNAL?.user;
    const person = Users
      ? await Users.findOne({ uuid: String(req.params.userUuid || '') }, { _id: 1 }, { sanitizeFilter: true }).lean()
      : null;
    if (!person) return next(notFound('User not found.'));
    const enabled = isOn(req.body?.enabled);
    await prefs.setEnabled(person._id, enabled);
    req.flash?.('success', enabled ? 'Learning mode switched on for this person.' : 'Learning mode switched off for this person.');
    res.redirect(returnTo(req, '/learning'));
  } catch (err) {
    next(err);
  }
}

export async function postStart(req, res, next) {
  try {
    const job = learning.jobFor(req.user, req.params.jobId);
    const first = job ? learning.nextMine(job, -1, 1) : -1;
    if (first < 0) return next(notFound('Learning job not found.'));
    const step = job.steps[first];
    await prefs.start(req.user._id, job.id, step.id);
    const open = step.open || `/learning/${job.id}`;
    if (wantsJson(req)) return res.json({ step: stepView(job, first), open, done: false });
    res.redirect(open);
  } catch (err) {
    next(err);
  }
}

const DIRS = new Set(['next', 'back', 'skip']);

export async function postStep(req, res, next) {
  try {
    const dir = String(req.body?.dir || '');
    if (!DIRS.has(dir)) return next({ statusCode: 400, name: 'BadRequestError', message: 'Unknown step direction.' });
    const cur = await prefs.current(req.user);
    if (!cur) return next(notFound('No learning job is active.'));
    const { job, stepIndex } = cur;

    let to;
    if (dir === 'back') {
      const back = learning.nextMine(job, stepIndex, -1);
      to = back < 0 ? stepIndex : back;
    } else {
      to = learning.nextMine(job, stepIndex, 1);
      if (to < 0) {
        await prefs.complete(req.user._id, job.id);
        if (wantsJson(req)) return res.json({ step: null, open: null, done: true });
        req.flash?.('success', `Job done: ${job.title}.`);
        return res.redirect(`/learning/${job.id}`);
      }
    }
    const step = job.steps[to];
    if (to !== stepIndex) await prefs.moveTo(req.user._id, step.id);
    const open = step.open || null;
    if (wantsJson(req)) return res.json({ step: stepView(job, to), open, done: false });
    res.redirect(open || returnTo(req, `/learning/${job.id}`));
  } catch (err) {
    next(err);
  }
}

export async function postStop(req, res, next) {
  try {
    await prefs.stop(req.user._id);
    if (wantsJson(req)) return res.json({ stopped: true });
    res.redirect(returnTo(req, '/learning'));
  } catch (err) {
    next(err);
  }
}

export async function postDismissTip(req, res, next) {
  try {
    const tip = config.TIPS.find((t) => t.id === req.params.tipId);
    if (!tip) return next(notFound('Tip not found.'));
    await prefs.dismissTip(req.user._id, tip.id);
    if (wantsJson(req)) return res.json({ dismissed: tip.id });
    res.redirect(returnTo(req, '/learning'));
  } catch (err) {
    next(err);
  }
}

/** What the guide box shows on a page: `{ on: false }` when learning is off. */
export async function getGuide(req, res, next) {
  try {
    const pref = await prefs.get(req.user?._id);
    if (!pref.enabled) return res.json({ on: false });
    const path = String(req.query?.path || '');
    const tips = learning.tipsFor(req.user, path, pref.dismissedTips)
      .map(({ id, target, text }) => ({ id, target, text }));
    const cur = pref.activeJob ? await prefs.current(req.user) : null;
    if (!cur) return res.json({ on: true, job: null, step: null, tips });
    const { job, stepIndex, step } = cur;
    const here = learning.stepsMatching(path).some((h) => h.jobId === job.id && h.stepId === step.id);
    const view = { ...stepView(job, stepIndex), here };
    // Not on the step's page, but on the page it's reached from: show the way in.
    const wayIn = step.wayIn;
    if (!here && wayIn?.route?.path && learning.patternToRegExp(wayIn.route.path).test(path.split(/[?#]/)[0])) {
      Object.assign(view, { way: true, targets: wayIn.targets || [] });
    }
    res.json({
      on: true,
      job: { id: job.id, title: job.title },
      step: view,
      tips,
    });
  } catch (err) {
    next(err);
  }
}

export default {
  getIndex, getJob, postMode, postModeFor, postStart, postStep, postStop, postDismissTip, getGuide, whoDoes, handoffBefore,
};

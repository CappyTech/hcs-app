import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import config from '../mongoose/config/learningConfig.js';
import accessGroups from '../mongoose/config/accessGroupsConfig.js';
import learning from '../mongoose/services/learningService.js';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const sitemap = JSON.parse(fs.readFileSync(path.join(root, 'docs', 'sitemap.json'), 'utf8'));
const viewsDir = path.join(root, 'mongoose', 'views', 'tailwindcss');

const baseRole = (r) => String(r).split('+')[0];
const findRoute = (method, p) => sitemap.routes.find((r) => r.method === method && r.path === p);

function readViews(dir) {
  let out = '';
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out += readViews(full);
    else out += fs.readFileSync(full, 'utf8') + '\n';
  }
  return out;
}

const allSteps = config.JOBS.flatMap((job) => job.steps.map((step) => ({ job, step })));

// Reserved job ids, unique ids, known areas, and the business-data guard are
// already asserted over the whole config in tests/learningService.test.js.
describe('learning config: ids', () => {
  it('has unique ids for jobs, steps within a job, and tips; areas are known', () => {
    const jobIds = config.JOBS.map((j) => j.id);
    assert.equal(new Set(jobIds).size, jobIds.length);
    for (const job of config.JOBS) {
      const stepIds = job.steps.map((s) => s.id);
      assert.equal(new Set(stepIds).size, stepIds.length, job.id);
    }
    const tipIds = config.TIPS.map((t) => t.id);
    assert.equal(new Set(tipIds).size, tipIds.length);
    const areaIds = new Set(config.AREAS.map((a) => a.id));
    for (const job of config.JOBS) assert.ok(areaIds.has(job.area), job.id);
  });
});

describe('learning config: routes and roles', () => {
  it('every guided step is a GET route that exists in the sitemap', () => {
    for (const { job, step } of allSteps) {
      if (step.offApp) continue;
      const key = `${job.id}/${step.id}`;
      assert.equal(step.route?.method, 'GET', key);
      assert.ok(findRoute('GET', step.route.path), `${key}: ${step.route?.path} not in sitemap`);
    }
  });

  // A step's access must be a subset of its route guard: primary roles the
  // route lets in, and group grants the route takes (same group, a level at
  // least the route's, project-scoped only where the route accepts it).
  const LEVELS = accessGroups.LEVELS;
  const isPrimary = (r) => !accessGroups.jobRoles[baseRole(r)];
  const primaryRolesOf = (route) => new Set(route.roles.map(baseRole).filter(isPrimary));

  function checkAccess(key, access, route) {
    const primary = primaryRolesOf(route);
    for (const role of access.roles || []) {
      assert.ok(primary.has(role), `${key}: primary role ${role} cannot open ${route.path}`);
    }
    for (const g of access.groups || []) {
      const ok = (route.groups || []).some((rg) => rg.group === g.group
        && LEVELS.indexOf(g.level) >= LEVELS.indexOf(rg.level)
        && (!g.project || !!rg.project));
      assert.ok(ok, `${key}: ${g.group} ${g.level}${g.project ? ' (project)' : ''} is not a grant ${route.path} takes`);
    }
  }

  it('every step\'s access is within its route\'s guard (roles and groups)', () => {
    for (const { job, step } of allSteps) {
      if (step.offApp) continue;
      const route = findRoute('GET', step.route.path);
      assert.ok(route, `${job.id}/${step.id}`);
      assert.ok(step.access, `${job.id}/${step.id}: no access`);
      checkAccess(`${job.id}/${step.id}`, step.access, route);
    }
  });

  it('every tip\'s access is within its route\'s guard', () => {
    for (const tip of config.TIPS) {
      const route = findRoute('GET', tip.path);
      assert.ok(route, tip.id);
      checkAccess(tip.id, tip.access, route);
    }
  });

  it('names no job role in access.roles (job roles are read from rbac at run time)', () => {
    for (const { job, step } of allSteps) {
      for (const r of step.access?.roles || []) assert.ok(isPrimary(r), `${job.id}/${step.id}: ${r}`);
    }
    for (const tip of config.TIPS) for (const r of tip.access?.roles || []) assert.ok(isPrimary(r), `${tip.id}: ${r}`);
  });

  it('adminOnly steps list only admin', () => {
    for (const { job, step } of allSteps) {
      if (step.adminOnly) assert.deepEqual(step.access, { roles: ['admin'] }, `${job.id}/${step.id}`);
    }
  });

  it('every step action is a route that exists in the sitemap', () => {
    for (const { job, step } of allSteps) {
      for (const a of step.actions || []) {
        assert.ok(findRoute(a.method, a.path), `${job.id}/${step.id}: ${a.method} ${a.path} not in sitemap`);
      }
    }
  });

  it('every tip path is a GET route in the sitemap', () => {
    for (const tip of config.TIPS) {
      assert.ok(findRoute('GET', tip.path), `${tip.id}: ${tip.path} not in sitemap`);
    }
  });
});

describe('learning config: ways in', () => {
  it('every in-app step has targets, and one with no open link has a way in from a sitemap page', () => {
    for (const job of config.JOBS) {
      job.steps.forEach((step, i) => {
        const key = `${job.id}/${step.id}`;
        if (step.offApp) return;
        assert.ok((step.targets || []).length, `${key}: no targets, so the guide highlights nothing`);
        // A link that lands on another page (a list, for a record's page) needs a way in there.
        if (step.open && step.route?.path && !learning.patternToRegExp(step.route.path).test(step.open.split('?')[0])) {
          assert.ok(step.wayIn?.targets?.length, `${key}: its link opens ${step.open}, not the step's page, and nothing there is highlighted`);
          assert.ok(learning.patternToRegExp(step.wayIn.route.path).test(step.open.split('?')[0]), `${key}: way in is not on ${step.open}`);
          return;
        }
        if (step.open) return;
        const prev = job.steps[i - 1];
        if (prev && prev.route?.path === step.route?.path) return; // already on its page
        assert.ok(step.wayIn?.targets?.length, `${key}: no open link and no way in, so nothing shows how to get there`);
        assert.ok(findRoute('GET', step.wayIn.route.path), `${key}: way in ${step.wayIn.route.path} not in sitemap`);
      });
    }
  });
});

describe('learning config: view markers', () => {
  it('every target and tip target appears as data-learn in a view', () => {
    const views = readViews(viewsDir);
    const names = new Set();
    for (const { step } of allSteps) for (const t of [...(step.targets || []), ...(step.wayIn?.targets || [])]) names.add(t);
    for (const tip of config.TIPS) names.add(tip.target);
    // Set on the tag itself, or through a page-header action's `learn` option.
    const missing = [...names].filter((n) => !views.includes(`data-learn="${n}"`) && !views.includes(`learn: '${n}'`));
    assert.deepEqual(missing, []);
  });
});

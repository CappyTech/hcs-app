import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import config from '../mongoose/config/learningConfig.js';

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

  it('every step role (bar admin) may open the step route', () => {
    for (const { job, step } of allSteps) {
      if (step.offApp) continue;
      const route = findRoute('GET', step.route.path);
      if (!route) continue;
      const allowed = new Set(route.roles.map(baseRole));
      for (const role of step.roles) {
        if (role === 'admin') continue;
        assert.ok(allowed.has(role), `${job.id}/${step.id}: ${role} cannot open ${step.route.path}`);
      }
    }
  });

  it('adminOnly steps list only admin', () => {
    for (const { job, step } of allSteps) {
      if (step.adminOnly) assert.deepEqual(step.roles, ['admin'], `${job.id}/${step.id}`);
    }
  });

  it('every tip path is a GET route in the sitemap', () => {
    for (const tip of config.TIPS) {
      assert.ok(findRoute('GET', tip.path), `${tip.id}: ${tip.path} not in sitemap`);
    }
  });
});

describe('learning config: view markers', () => {
  it('every target and tip target appears as data-learn in a view', { todo: 'markers land in Task 7' }, () => {
    const views = readViews(viewsDir);
    const names = new Set();
    for (const { step } of allSteps) for (const t of step.targets || []) names.add(t);
    for (const tip of config.TIPS) names.add(tip.target);
    const missing = [...names].filter((n) => !views.includes(`data-learn="${n}"`));
    assert.deepEqual(missing, []);
  });
});

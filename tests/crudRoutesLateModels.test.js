import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import mongoose from 'mongoose';
import express from 'express';

process.env.ENCRYPTION_KEY ||= 'test-key';

/**
 * 6.166.9 made indexController import canUseAction from CRUDRoutes.js, so the
 * CRUD routes and controller were loaded during app.js's top-level imports,
 * before mdb.connect() put any models on `mdb`. No handlers were built, so no
 * read/update/delete routes existed and every record link from a list page
 * (/purchase/read/<uuid>, /employee/read/<uuid>, ...) was the generic 404.
 * The routes must appear once the models do, whenever the modules were loaded.
 */

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const imp = (p) => import(pathToFileURL(path.join(root, p)).href);
const UUID = '0b7d7c1e-5a4f-4b8e-9f3a-2d6c1e8a9b70';

let mdb, routes, server, base;

/** Puts one real model on `mdb` the way mdb.connect() does, with no database behind it. */
async function loadModel(ns, file) {
  const conn = mdb[ns].connection || mongoose.createConnection();
  const { modelName, schema } = (await import(pathToFileURL(path.join(root, 'mongoose/models/mongoose', ns, file)).href)).default;
  const Model = conn.model(modelName, schema);
  Model.findOne = () => { const q = { setOptions: () => q, lean: async () => null }; return q; }; // record not found
  mdb[ns][modelName] = Model;
  mdb[ns].connection = conn;
}

before(async () => {
  mdb = (await imp('mongoose/services/mongooseDatabaseService.js')).default;
  // Load the routes first, with nothing on mdb: as app.js now does via indexController.
  assert.equal(Object.keys(mdb.REST).length, 0, 'mdb starts empty');
  routes = (await imp('mongoose/routes/CRUDRoutes.js')).default;

  // Then the database "connects".
  assert.ok(fs.existsSync(path.join(root, 'mongoose/models/mongoose/REST/purchase.js')));
  await loadModel('REST', 'purchase.js');
  await loadModel('REST', 'invoice.js');
  await loadModel('INTERNAL', 'employee.js');

  const app = express();
  app.use((req, res, next) => {
    req.user = { role: 'admin' };
    res.render = (view, locals) => res.json({ view, message: locals?.error?.message });
    next();
  });
  app.use('/', routes);
  app.use((req, res) => res.status(404).json({ generic404: true }));
  app.use((err, req, res, next) => res.status(err.statusCode || 500).json({ error: err.message }));
  server = app.listen(0);
  await new Promise((r) => server.once('listening', r));
  base = `http://127.0.0.1:${server.address().port}`;
});

after(() => server?.close());

describe('CRUD routes when the models load after the routes module', () => {
  for (const [model, label] of [['purchase', 'Purchase'], ['invoice', 'Invoice'], ['employee', 'Employee']]) {
    it(`/${model}/read/:uuid reaches the read handler`, async () => {
      const res = await fetch(`${base}/${model}/read/${UUID}`);
      const body = await res.json();
      assert.notEqual(body.generic404, true, `/${model}/read/:uuid has no route`);
      assert.equal(res.status, 404);
      assert.equal(body.message, `${label} not found.`);
    });
  }

  it('makes the update and delete routes too', async () => {
    const paths = routes.stack.filter((l) => l.route).map((l) => l.route.path);
    assert.ok(paths.includes('/employee/update/:uuid'));
    assert.ok(paths.includes('/employee/delete/:uuid'));
    assert.ok(paths.includes('/employee/create'));
  });

  it('routes each handler once, however many requests arrive', async () => {
    await fetch(`${base}/employee/read/${UUID}`);
    const reads = routes.stack.filter((l) => l.route?.path === '/employee/read/:uuid');
    assert.equal(reads.length, 1);
  });
});

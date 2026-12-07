import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { canOpenRoute, canUseTile, viewerOpens } from '../mongoose/services/tileAccessService.js';
import { canUseTile as dashboardCanUseTile } from '../mongoose/controllers/indexController.js';
import { listPages } from '../mongoose/services/pageSearchService.js';
import tiles from '../mongoose/config/dashboardTilesConfig.js';

/**
 * One answer to "may this person open that page?" for the dashboards, page
 * search / the site map and a user's Accessible Pages. Page search used to keep
 * its own copy that let admin through everything, so admin was offered
 * /attendance/submit, which is employee/subcontractor only and answers 403.
 */

const asRole = (role) => ({ user: { role, customPermissions: {} } });
const allTiles = () => Object.values(tiles).filter((t) => t && typeof t === 'object');
const submitTile = () => allTiles().find((t) => t && t.link === '/attendance/submit');

describe('tileAccessService', () => {
  it('says admin may not open the employee-only attendance submit page', () => {
    assert.equal(canOpenRoute('admin', '/attendance/submit'), false);
    assert.equal(canOpenRoute('employee', '/attendance/submit'), true);
    assert.equal(canOpenRoute('subcontractor', '/attendance/submit'), true);
  });

  it('lets admin in where they also hold an allowed role', () => {
    assert.equal(canOpenRoute(['admin', 'employee'], '/attendance/submit'), true);
  });

  it('still lets admin open ordinary routes', () => {
    assert.equal(canOpenRoute('admin', '/weekly-flow'), true);
  });

  it('hides the submit-attendance tile from admin on the dashboard and in page search', () => {
    const tile = submitTile();
    assert.ok(tile, 'the tile exists');
    assert.equal(dashboardCanUseTile(tile, 'admin'), false);
    assert.equal(canUseTile(tile, 'admin', { departmentFallback: true }), false);
  });

  it('keeps the submit-attendance tile for an employee', () => {
    assert.equal(dashboardCanUseTile(submitTile(), 'employee'), true);
  });

  it('leaves /attendance/submit out of admin search and the site map', () => {
    const hrefs = listPages(asRole('admin')).map((p) => p.href);
    assert.ok(!hrefs.includes('/attendance/submit'));
    assert.ok(hrefs.length > 0);
  });

  it('gives the dashboard and page search the same answer for every tile and role', () => {
    for (const role of ['admin', 'employee', 'subcontractor', 'accountant']) {
      for (const tile of allTiles()) {
        if (!tile || typeof tile !== 'object' || !tile.link) continue;
        // Page search also asks the tile's departments where routeAccess has
        // no opinion; where it does, the two must agree.
        if (canOpenRoute(role, tile.link) === null) continue;
        assert.equal(
          canUseTile(tile, role, { departmentFallback: true }),
          dashboardCanUseTile(tile, role),
          `${role} ${tile.link}`,
        );
      }
    }
  });

  describe('viewerOpens', () => {
    it('links only the pages the viewer can open', () => {
      const pages = ['/attendance/submit', '/weekly'];
      assert.deepEqual(viewerOpens({ role: 'admin' }, pages), ['/weekly']);
      assert.deepEqual(viewerOpens({ role: 'employee' }, pages), pages);
    });

    it('links nothing without a viewer', () => {
      assert.deepEqual(viewerOpens(null, ['/weekly']), []);
    });
  });
});

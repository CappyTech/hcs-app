import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import tiles from '../mongoose/config/dashboardTilesConfig.js';
import tileMeta from '../mongoose/config/dashboardTileMetaConfig.js';

/**
 * /admin was 18 tiles in one unordered list, five of them with the generic
 * table icon. Every admin tile now sits under a heading and has its own icon,
 * and a new admin tile that skips either fails here instead of landing in an
 * unnamed "General" bucket at the bottom.
 */
describe('admin dashboard tiles', () => {
  const adminKeys = Object.entries(tiles)
    .filter(([, t]) => t.department?.includes('admin'))
    .map(([k]) => k);

  it('puts every admin tile (and Users) under a named group', () => {
    for (const key of [...adminKeys, 'user']) {
      const g = tileMeta.groupFor('admin', key);
      assert.notEqual(g, tileMeta.DEFAULT_GROUP, `${key} has no admin group`);
      assert.ok(tileMeta.tileGroupOrder.admin.includes(g), `${key}'s group "${g}" is not in the heading order`);
    }
  });

  it('gives every admin tile its own icon', () => {
    for (const key of adminKeys) {
      assert.notEqual(tileMeta.iconFor(key), tileMeta.DEFAULT_ICON, `${key} uses the default icon`);
    }
  });

  it('every admin tile has a description to show', () => {
    for (const key of adminKeys) assert.ok(tiles[key].description, `${key} has no description`);
  });
});

describe('sortByGroup', () => {
  it('orders tiles by the heading order, keeping order within a group', () => {
    const input = [
      { tileKey: 'a', group: 'Reference' },
      { tileKey: 'b', group: 'Settings' },
      { tileKey: 'c', group: 'People & access' },
      { tileKey: 'd', group: 'Settings' },
      { tileKey: 'e', group: 'Somewhere else' },
    ];
    assert.deepEqual(tileMeta.sortByGroup('admin', input).map((t) => t.tileKey), ['c', 'b', 'd', 'a', 'e']);
  });

  it('leaves departments without a heading order alone', () => {
    const input = [{ group: 'B' }, { group: 'A' }];
    assert.equal(tileMeta.sortByGroup('finance', input), input);
  });
});

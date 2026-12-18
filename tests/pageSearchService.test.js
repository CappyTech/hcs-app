import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createPageList, listPages, matchPages, groupPages, PAGE_LIMIT, SITE_MAP_PAGE, OTHER_PAGES, DEPARTMENT_AREAS } from '../mongoose/services/pageSearchService.js';
import { createSearch } from '../mongoose/services/searchService.js';
import registry from '../mongoose/config/overviews/index.js';

/**
 * Search finds pages as well as records: a word that names a place in the app
 * lists the pages the person can open, and only those.
 */

const hrefs = (pages) => pages.map((p) => p.href);
const asRole = (role) => ({ user: { role, customPermissions: {} } });

describe('pageSearchService', () => {
  describe('real configuration', () => {
    it('finds the weekly attendance pages for a term that names no record', () => {
      const found = hrefs(matchPages(listPages(asRole('admin')), 'weekly'));
      assert.ok(found.includes('/overview/weekly'));
      assert.ok(found.includes('/weekly-flow'));
      assert.ok(found.includes('/weekly'));
    });

    it('lists only what the role can open', () => {
      const found = hrefs(matchPages(listPages(asRole('employee')), 'weekly'));
      assert.ok(found.includes('/weekly'));
      assert.ok(!found.includes('/weekly-flow'));
      assert.ok(!found.includes('/overview/weekly'));
    });

    it('lists nothing without a signed-in user', () => {
      assert.deepEqual(listPages({}), []);
    });

    it('finds the site map for "sitemap" and "site map", for every role', () => {
      for (const role of ['admin', 'employee', 'subcontractor']) {
        for (const term of ['sitemap', 'site map']) {
          assert.ok(hrefs(matchPages(listPages(asRole(role)), term)).includes('/sitemap'), `${role}: ${term}`);
        }
      }
    });

    it('files every in-app dashboard tile under an area or a department section', () => {
      const pages = listPages(asRole('admin'));
      // The site map and the calendar span every area, so have none of their own.
      assert.deepEqual(pages.filter((p) => !p.area && !['/sitemap', '/calendar'].includes(p.href)).map((p) => p.href), []);
    });

    it('maps departments only to areas that exist', () => {
      const ids = new Set(registry.listAreas().map((a) => a.id));
      for (const id of Object.values(DEPARTMENT_AREAS)) assert.ok(ids.has(id), id);
    });

    it('puts a model overview under its area', () => {
      const weekly = listPages(asRole('admin')).find((p) => p.href === '/overview/weekly');
      assert.ok(weekly && weekly.area, 'weekly overview has an area');
    });

    it('lists each page once', () => {
      const all = hrefs(listPages(asRole('admin')));
      assert.equal(new Set(all).size, all.length);
    });
  });

  describe('createPageList', () => {
    const hierarchy = {
      listAreas: () => [{ id: 'a', path: '/overview/a', label: 'Area A', description: 'First', actions: [{ label: 'Do it', href: '/do', route: '/do' }] }],
      listNodes: () => [
        { id: 'n', label: { one: 'Node', many: 'Nodes' }, overview: {}, overviewPath: '/overview/n' },
        { id: 'h', label: 'Hidden', hidden: true, overview: {}, overviewPath: '/overview/h' },
        { id: 'l', label: 'List only', overviewPath: '/overview/l' },
      ],
    };
    const access = {
      rolesOf: (u) => [u.role],
      matchRoutePattern: (l) => (l === '/ruled' ? '/ruled' : null),
      canAccessRoute: () => false,
      canAccessDepartment: (roles, d) => d === 'ok',
    };
    const canOpen = (req, p) => p !== '/do';
    const req = asRole('employee');

    it('uses plural labels, skips hidden and overview-less nodes, and gates actions', () => {
      const pages = createPageList({ hierarchy, tileConfig: {}, access, canOpen })(req);
      assert.deepEqual(hrefs(pages), ['/overview/a', '/overview/n', '/calendar', '/sitemap']);
      assert.equal(pages[1].title, 'Nodes');
    });

    it('gates tiles by route rule, else department, and skips outside or empty links', () => {
      const tileConfig = {
        ruled: { title: 'Ruled', link: '/ruled', department: ['ok'] },
        dept: { title: 'Dept', link: '/dept', department: ['ok'] },
        other: { title: 'Other', link: '/other', department: ['no'] },
        ext: { title: 'Ext', link: 'https://example.test', department: ['ok'] },
        none: { title: 'None', link: '', department: ['ok'] },
      };
      const none = { listAreas: () => [], listNodes: () => [] };
      assert.deepEqual(hrefs(createPageList({ hierarchy: none, tileConfig, access, canOpen })(req)), ['/dept', '/calendar', '/sitemap']);
    });
  });

  describe('area of a page', () => {
    const hierarchy = {
      listAreas: () => [{ id: 'a', path: '/overview/a', label: 'Area A' }],
      listNodes: () => [
        { id: 'group', label: 'Group', parents: ['a'], overview: {}, overviewPath: '/overview/group' },
        { id: 'child', label: 'Child', parents: ['group'], overview: {}, overviewPath: '/overview/child' },
        { id: 'orphan', label: 'Orphan', parents: ['nowhere'], overview: {}, overviewPath: '/overview/orphan' },
      ],
      getArea: (id) => (id === 'a' ? { id: 'a' } : null),
      getNode: (id) => (id === 'group' ? { id: 'group', parents: ['a'] } : null),
    };
    const pages = createPageList({ hierarchy, tileConfig: {}, access: {}, canOpen: () => true })(asRole('admin'));
    const areaOf = (href) => pages.find((p) => p.href === href).area;

    it('follows primary parents up to the area', () => {
      assert.equal(areaOf('/overview/a'), 'a');
      assert.equal(areaOf('/overview/group'), 'a');
      assert.equal(areaOf('/overview/child'), 'a');
      assert.equal(areaOf('/overview/orphan'), null);
    });

    it('always ends with the site map', () => {
      assert.equal(pages[pages.length - 1].href, SITE_MAP_PAGE.href);
    });
  });

  describe('groupPages', () => {
    const areas = [
      { id: 'a', path: '/overview/a', label: 'Area A', icon: 'bi-a' },
      { id: 'b', path: '/overview/b', label: { one: 'B', many: 'Bees' } },
      { id: 'c', path: '/overview/c', label: 'Empty' },
    ];
    const pages = [
      { title: 'Tile', subtitle: '', href: '/tile', area: null },
      { title: 'Bee page', subtitle: '', href: '/b1', area: 'b' },
      { title: 'Area A', subtitle: '', href: '/overview/a', area: 'a' },
      { title: 'A page', subtitle: '', href: '/a1', area: 'a' },
      { title: 'Lost', subtitle: '', href: '/lost', area: 'gone' },
    ];

    it('files tiles by department and leaves the site map off its own page', () => {
      const sections = groupPages([
        { title: 'Me', subtitle: '', href: '/me', area: 'dept:user' },
        { title: 'Site map', subtitle: '', href: '/sitemap', area: null },
      ], areas);
      assert.deepEqual(sections.map((s) => s.label), ['Your account']);
    });

    it('keeps area order, links headings to area pages, drops empty areas, and puts the rest last', () => {
      const sections = groupPages(pages, areas);
      assert.deepEqual(sections.map((s) => s.label), ['Area A', 'Bees', OTHER_PAGES]);
      assert.equal(sections[0].href, '/overview/a');
      assert.deepEqual(hrefs(sections[0].pages), ['/a1']);
      assert.equal(sections[1].href, null);
      assert.deepEqual(hrefs(sections[2].pages), ['/tile', '/lost']);
    });
  });

  describe('matchPages', () => {
    const pages = [
      { title: 'Projects', subtitle: 'Weekly assignments', href: '/p' },
      { title: 'Weekly attendance', subtitle: '', href: '/w' },
    ];

    it('ignores case and puts title matches first', () => {
      assert.deepEqual(hrefs(matchPages(pages, 'WEEKLY')), ['/w', '/p']);
    });

    it('matches keywords after titles', () => {
      const withKeywords = [...pages, { title: 'Site map', subtitle: '', href: '/sitemap', keywords: 'sitemap' }];
      assert.deepEqual(hrefs(matchPages(withKeywords, 'sitemap')), ['/sitemap']);
    });

    it('treats the term as plain text and caps the group', () => {
      assert.deepEqual(matchPages(pages, '.*'), []);
      const many = Array.from({ length: PAGE_LIMIT + 3 }, (_, i) => ({ title: `Page ${i}`, subtitle: '', href: `/${i}` }));
      assert.equal(matchPages(many, 'page').length, PAGE_LIMIT);
    });
  });

  describe('in search', () => {
    const access = { canAccess: () => ({ allowed: false }), canAccessDepartment: () => false };
    const search = (pages) => createSearch({ db: {}, access, scopeQuery: async () => ({}), logger: { warn() {} }, entities: [], pages }).search;
    const req = asRole('admin');
    const page = { title: 'Weekly attendance', subtitle: '', href: '/w' };

    it('adds a Pages group ahead of the records', async () => {
      const { groups } = await search(() => [page])(req, 'weekly');
      assert.equal(groups[0].key, 'page');
      assert.deepEqual(groups[0].items, [page]);
    });

    it('leaves pages out of a search within one type', async () => {
      const { groups } = await search(() => [page])(req, 'weekly', { type: 'invoice' });
      assert.deepEqual(groups, []);
    });

    it('still answers when the page list fails', async () => {
      const { groups } = await search(() => { throw new Error('boom'); })(req, 'weekly');
      assert.deepEqual(groups, []);
    });
  });
});

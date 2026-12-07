import path from 'path';
import searchService from '../services/searchService.js';
import { listPages, groupPages } from '../services/pageSearchService.js';
import registry from '../config/overviews/index.js';
import logger from '../../services/loggerService.js';
import savedViews from '../services/savedViewService.js';

/**
 * GET /search?q=term            every entity the person may list, a few hits each
 * GET /search?q=term&type=key   one entity, up to TYPE_LIMIT hits
 */
const view = path.join('tailwindcss', 'search', 'index');

export const getSearch = async (req, res, next) => {
  try {
    const q = searchService.normaliseQuery(req.query.q);
    const typeRaw = typeof req.query.type === 'string' ? req.query.type.trim() : '';
    const type = searchService.ENTITIES.some((e) => e.key === typeRaw) ? typeRaw : null;
    const entity = type ? searchService.ENTITIES.find((e) => e.key === type) : null;
    const result = await searchService.search(req, q, {
      type,
      limit: type ? searchService.TYPE_LIMIT : searchService.DEFAULT_LIMIT,
    });
    // Saved views whose name matches, after the pages and before the records:
    // a view opens its list already narrowed (and the list's guards apply).
    if (!type && !result.tooShort && result.q) {
      const matched = await savedViews.match(req, result.q).catch(() => []);
      if (matched.length) {
        const at = result.groups[0]?.key === 'page' ? 1 : 0;
        result.groups.splice(at, 0, {
          key: 'view', label: 'Saved views', more: false,
          items: matched.map((v) => ({ title: v.name, subtitle: [v.listLabel, v.description].filter(Boolean).join(' · '), href: v.href })),
        });
      }
    }
    const hits = result.groups.reduce((n, g) => n + g.items.length, 0);
    if (q) logger.info(`[search] ${req.user ? req.user.username : '-'} searched (${q.length} chars${type ? ', ' + type : ''}): ${result.groups.length} group(s), ${hits} hit(s)`);
    res.render(view, {
      title: type ? `Search ${entity.label.toLowerCase()}` : 'Search',
      q: result.q,
      type,
      typeLabel: entity ? entity.label : '',
      groups: result.groups,
      hits,
      tooShort: result.tooShort,
      minLength: searchService.MIN_QUERY_LENGTH,
      maxLength: searchService.MAX_QUERY_LENGTH,
    });
  } catch (err) {
    next(err);
  }
};

/**
 * GET /sitemap   every page this person can open, grouped by area: the same
 * list the search box finds pages in, so the two never disagree.
 */
const siteMapView = path.join('tailwindcss', 'search', 'sitemap');

export const getSiteMap = (req, res, next) => {
  try {
    const sections = groupPages(listPages(req), registry.listAreas());
    res.render(siteMapView, {
      title: 'Site map',
      sections,
      // What's on the page: each area heading that links somewhere, and each page under one
      total: sections.reduce((n, s) => n + s.pages.length + (s.href ? 1 : 0), 0),
    });
  } catch (err) {
    next(err);
  }
};

export default { getSearch, getSiteMap };

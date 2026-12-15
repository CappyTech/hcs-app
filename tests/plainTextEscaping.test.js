// Plain text is stored as typed and escaped once, on output.
//
// The request sanitiser used to entity-encode `<` and `>` in every field, and
// EJS encoded them again, so "barrier < 2.1m" showed as "barrier &lt; 2.1m".
// These cover: the sanitiser leaves plain text alone but still filters the
// HTML fields; a <script> typed into a plain field renders escaped; the views
// that print raw output escape what they print; and the start-up step that
// decodes values stored encoded before the change.
import { describe, it, before, after, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import ejs from 'ejs';
import { fileURLToPath } from 'node:url';
import { xssSanitize } from '../services/securityService.js';
import mdb from '../mongoose/services/mongooseDatabaseService.js';
import logger from '../services/loggerService.js';
import {
  decodeText, decodeValue, decodeDocument, isHtmlKey, decodeStoredPlainText, JOB_NAME, SKIP_MODELS,
} from '../mongoose/services/plainTextDecodeMigration.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const VIEWS = path.join(__dirname, '..', 'mongoose', 'views', 'tailwindcss');

function sanitize(req) {
  const full = { body: {}, query: {}, params: {}, ...req };
  let called = false;
  xssSanitize(full, {}, () => { called = true; });
  assert.ok(called, 'next() must be called');
  return full;
}

describe('xssSanitize: plain text is stored as typed', () => {
  it('keeps <, > and & in plain body fields', () => {
    const typed = 'Height barrier < 2.1m, use gate > B & ring ahead';
    const req = sanitize({ body: { accessRoute: typed, standards: { notes: '5 < 6 > 4' } } });
    assert.equal(req.body.accessRoute, typed);
    assert.equal(req.body.standards.notes, '5 < 6 > 4');
  });

  it('keeps arrays of plain strings as typed', () => {
    const req = sanitize({ body: { ppe: ['Gloves <EN388>', 'Hat & boots'] } });
    assert.deepEqual(req.body.ppe, ['Gloves <EN388>', 'Hat & boots']);
  });

  it('keeps query and params as typed', () => {
    const req = sanitize({ query: { search: 'A & B <ltd>' }, params: { id: 'x<y' } });
    assert.equal(req.query.search, 'A & B <ltd>');
    assert.equal(req.params.id, 'x<y');
  });

  it('leaves a <script> in a plain field for the view to escape', () => {
    const req = sanitize({ body: { name: '<script>alert(1)</script>' } });
    assert.equal(req.body.name, '<script>alert(1)</script>');
  });

  it('still filters Quill rich text (contentHtml)', () => {
    const req = sanitize({ body: { contentHtml: '<p class="ql-align-center">Hi</p><img src=x onerror="alert(1)"><script>x()</script>' } });
    assert.match(req.body.contentHtml, /<p class="ql-align-center">Hi<\/p>/);
    assert.ok(!req.body.contentHtml.includes('onerror'));
    assert.ok(!req.body.contentHtml.includes('<script>'));
  });

  it('still filters email HTML (headerHtml / footerHtml)', () => {
    const req = sanitize({ body: { headerHtml: '<td style="color:red" onclick="x()">Hi</td><a href="javascript:alert(1)">l</a>', footerHtml: '<script>x</script>' } });
    assert.ok(!req.body.headerHtml.includes('onclick'));
    assert.ok(!req.body.headerHtml.includes('javascript:'));
    assert.ok(!req.body.footerHtml.includes('<script>'));
  });

  it('preserves non-string values and missing parts', () => {
    const req = sanitize({ body: { count: 42, active: true, tags: null } });
    assert.deepEqual(req.body, { count: 42, active: true, tags: null });
    const bare = { body: undefined, query: undefined, params: undefined };
    xssSanitize(bare, {}, () => {});
    assert.equal(bare.body, undefined);
  });
});

describe('Output escaping', () => {
  it('<%= %> escapes a stored <script> exactly once', () => {
    const html = ejs.render('<p><%= v %></p>', { v: '<script>alert(1)</script> & < 2.1m' });
    assert.equal(html, '<p>&lt;script&gt;alert(1)&lt;/script&gt; &amp; &lt; 2.1m</p>');
  });

  it('the CIS print footer cannot be closed by a value holding </style>', () => {
    const file = path.join(VIEWS, 'cis', 'partials', '_printFooter.ejs');
    const html = ejs.render(fs.readFileSync(file, 'utf8'), {
      footerTitle: 'CIS Yearly Return',
      footerParts: ['A </style><script>alert(1)</script>'],
      companyName: 'Co </style><img src=x onerror=alert(1)>',
      cspNonce: 'n',
    }, { filename: file });
    const style = html.slice(html.indexOf('<style'), html.indexOf('</style>') + 8);
    assert.ok(!/<script|<img/i.test(style), 'no markup inside the style block');
    assert.equal(html.match(/<\/style>/g).length, 1, 'only the real closing tag');
  });

  it('the print styles escape the company name for CSS', () => {
    const file = path.join(VIEWS, 'cis', 'partials', '_printStyles.ejs');
    const html = ejs.render(fs.readFileSync(file, 'utf8'), { companyName: 'X</style><script>alert(1)</script>', cspNonce: 'n' }, { filename: file });
    assert.ok(!html.includes('<script>'));
  });

  // A view printing data raw with <%- %> must escape it itself, now that
  // request text isn't pre-encoded. This flags the simplest unsafe shape: a
  // bare variable or property (optionally `|| fallback`), which is how the
  // profile page printed employee fields. Names that are HTML built in the
  // view or in code (not user text) are listed.
  const RAW_HTML_NAMES = new Set(['body', 'label', '_a11y', '_inv', '_cssFooter', 'dash']);
  // Per file: website/_field.ejs prints `v` raw only in its richtext branch,
  // whose fields (contentHtml) are filtered by the rich-text whitelist.
  // partials/_page-header.ejs prints titleHtml/introHtml raw by contract: the
  // calling view builds them and escapes any data in them (see its comment).
  const RAW_HTML_IN_FILE = new Set(['website/_field.ejs: v', 'partials/_page-header.ejs: _ph.titleHtml', 'partials/_page-header.ejs: _ph.introHtml']);
  it('no view prints a bare data property with <%- %>', () => {
    const offenders = [];
    (function walk(dir) {
      for (const f of fs.readdirSync(dir)) {
        const p = path.join(dir, f);
        if (fs.statSync(p).isDirectory()) { walk(p); continue; }
        if (!p.endsWith('.ejs')) continue;
        for (const m of fs.readFileSync(p, 'utf8').matchAll(/<%-([\s\S]*?)-?%>/g)) {
          const expr = m[1].trim();
          const bare = expr.match(/^([\w$.]+)(\s*\|\|\s*(?:[\w$.]+|'[^']*'|"[^"]*"))?$/);
          const rel = path.relative(VIEWS, p).split(path.sep).join('/');
          if (bare && !RAW_HTML_NAMES.has(bare[1]) && !RAW_HTML_IN_FILE.has(`${rel}: ${bare[1]}`) && !/contentHtml$/.test(bare[1])) {
            offenders.push(`${rel}: <%- ${expr} %>`);
          }
        }
      }
    })(VIEWS);
    assert.deepEqual(offenders, [], 'escape these with <%= %> or an escape helper');
  });

  it('the profile page escapes employee text', () => {
    const src = fs.readFileSync(path.join(VIEWS, 'user', '_card-linked.ejs'), 'utf8');
    const helpers = src.match(/const _esc = [^\n]+\n\s*const orDash = [^\n]+/);
    assert.ok(helpers, 'orDash helper present');
    // eslint-disable-next-line no-new-func
    const orDash = new Function(`const dash = '-'; ${helpers[0]}; return orDash;`)();
    assert.equal(orDash('<b>Site lead</b> & co'), '&lt;b&gt;Site lead&lt;/b&gt; &amp; co');
    assert.equal(orDash(''), '-');
  });

  it('weekly attendance builds its site and location options with <%= %>', () => {
    const src = fs.readFileSync(path.join(VIEWS, 'attendance', 'weekly-excel.ejs'), 'utf8');
    assert.ok(!/<%-[^%]*'<option/.test(src), 'no raw-built <option> lists');
    for (const id of ['attendance-locations-json', 'attendance-sites-json']) {
      const line = src.split('\n').find((l) => l.includes(id));
      assert.ok(line.includes(".replace(/</g, '\\\\u003c')"), `${id} escapes < inside <script>`);
    }
  });
});

describe('plainTextDecodeMigration (pure)', () => {
  it('decodes only what filterXSS produced', () => {
    assert.equal(decodeText('barrier &lt; 2.1m, gate &gt; B'), 'barrier < 2.1m, gate > B');
    assert.equal(decodeText('A &amp; B'), 'A &amp; B', '&amp; was never produced, so left alone');
  });

  it('treats keys ending in html as HTML', () => {
    assert.ok(isHtmlKey('contentHtml'));
    assert.ok(isHtmlKey('headerHtml'));
    assert.ok(isHtmlKey('html'));
    assert.ok(!isHtmlKey('accessRoute'));
  });

  it('walks nested objects and arrays, skipping HTML keys and non-plain values', () => {
    const date = new Date('2026-12-06');
    const id = { _bsontype: 'ObjectId', toString: () => 'abc' };
    const { value, changed } = decodeValue({
      emergency: { accessRoute: 'h &lt; 2.1m', contentHtml: '<p>&lt;b&gt;</p>' },
      list: ['x &gt; y', 'plain', 3],
      at: date,
      ref: id,
    });
    assert.equal(changed, true);
    assert.equal(value.emergency.accessRoute, 'h < 2.1m');
    assert.equal(value.emergency.contentHtml, '<p>&lt;b&gt;</p>');
    assert.deepEqual(value.list, ['x > y', 'plain', 3]);
    assert.equal(value.at, date);
    assert.equal(value.ref, id);
  });

  it('returns the changed top-level fields only, or null', () => {
    assert.deepEqual(
      decodeDocument({ _id: 1, title: 'a &lt; b', notes: 'fine', contentHtml: '&lt;x&gt;', cdm: { notes: 'n &gt; 1', ok: true } }),
      { title: 'a < b', cdm: { notes: 'n > 1', ok: true } },
    );
    assert.equal(decodeDocument({ _id: 1, title: 'fine' }), null);
  });
});

describe('plainTextDecodeMigration (start-up)', () => {
  let saved;
  let savedInfo;
  before(() => { saved = { INTERNAL: mdb.INTERNAL, PAPERLESS: mdb.PAPERLESS, WEB: mdb.WEB }; savedInfo = logger.info; logger.info = () => {}; });
  afterEach(() => { Object.assign(mdb, saved); });
  after(() => { logger.info = savedInfo; });

  function fakeCollection(docs) {
    const writes = [];
    return {
      writes,
      find: () => ({ async *[Symbol.asyncIterator]() { yield* docs; } }),
      bulkWrite: async (ops) => { writes.push(...ops); return {}; },
    };
  }
  function fakeJobState(initial = null) {
    const state = { doc: initial, recorded: [] };
    return {
      state,
      findOne: () => ({ lean: async () => state.doc }),
      findOneAndUpdate: (_q, update) => ({ lean: async () => { state.recorded.push(update); state.doc = update; return update; } }),
    };
  }

  it('decodes stored records once and records the run', async () => {
    const site = fakeCollection([
      { _id: 1, emergency: { accessRoute: 'Height barrier &lt; 2.1m, use gate &gt; B' } },
      { _id: 2, title: 'Clean' },
    ]);
    const audit = fakeCollection([{ _id: 9, before: { title: '&lt;x&gt;' } }]);
    const doc = fakeCollection([{ _id: 3, notes: 'a &gt; b' }]);
    const jobState = fakeJobState();
    mdb.INTERNAL = { connection: {}, site: { collection: site }, auditLog: { collection: audit }, jobState };
    mdb.PAPERLESS = { connection: {}, OcrDocument: { collection: doc } };
    mdb.WEB = { connection: {} };

    const fixed = await decodeStoredPlainText();
    assert.deepEqual(fixed, { 'INTERNAL.site': 1, 'PAPERLESS.OcrDocument': 1 });
    assert.deepEqual(site.writes, [{ updateOne: { filter: { _id: 1 }, update: { $set: { emergency: { accessRoute: 'Height barrier < 2.1m, use gate > B' } } } } }]);
    assert.equal(audit.writes.length, 0, 'the audit log is history and is skipped');
    assert.ok(SKIP_MODELS.has('auditLog'));
    assert.equal(jobState.state.recorded.length, 1);
    assert.equal(jobState.state.recorded[0].lastOutcome, 'ok');

    // Second start: already done, nothing read or written.
    site.writes.length = 0;
    assert.equal(await decodeStoredPlainText(), null);
    assert.equal(site.writes.length, 0);
  });

  it('runs when the job state names another outcome', async () => {
    const site = fakeCollection([{ _id: 1, title: 'a &lt; b' }]);
    mdb.INTERNAL = { connection: {}, site: { collection: site }, jobState: fakeJobState({ name: JOB_NAME, lastOutcome: 'error' }) };
    mdb.PAPERLESS = undefined;
    mdb.WEB = undefined;
    assert.deepEqual(await decodeStoredPlainText(), { 'INTERNAL.site': 1 });
  });
});

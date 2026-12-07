import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

/**
 * A section drawn by a card of its own (config `sections[].card`) must take its
 * heading from the section's label, not write it out: Customise mode renames a
 * section, and a written-out heading would keep the old name on the page while
 * the chip and history show the new one.
 */

process.env.ENCRYPTION_KEY ||= 'test-key';
const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const imp = (p) => import(pathToFileURL(path.join(root, p)).href);

const sectionCards = async () => {
  const crud = (await imp('mongoose/config/CRUDControllerConfig.js')).default;
  const list = (await imp('mongoose/config/listControllerConfig.js')).default;
  const out = [];
  for (const cfg of [crud, list]) {
    for (const [model, c] of Object.entries(cfg || {})) {
      for (const s of c?.sections || []) if (s.card) out.push({ model, key: s.key, label: s.label, card: s.card });
    }
  }
  return out;
};

describe('section cards name themselves from the section label', () => {
  it('finds the section cards in config', async () => {
    const cards = await sectionCards();
    assert.ok(cards.some((c) => c.model === 'site' && c.key === 'links'), 'the site’s linked records card');
  });

  it('no section card writes its heading out', async () => {
    const problems = [];
    for (const c of await sectionCards()) {
      const file = path.join(root, 'mongoose', 'views', `${c.card}.ejs`);
      const src = fs.readFileSync(file, 'utf8');
      const h2 = src.match(/<h2[^>]*>([\s\S]*?)<\/h2>/);
      if (!h2) { problems.push(`${c.card}: no <h2> heading`); continue; }
      const text = h2[1].replace(/<%[\s\S]*?%>/g, '').replace(/<[^>]+>/g, '').trim();
      if (!/<%=\s*[^%]*\s*%>/.test(h2[1])) problems.push(`${c.card}: heading is not drawn from the section label`);
      if (text) problems.push(`${c.card}: heading writes out “${text}”`);
    }
    assert.deepEqual(problems, []);
  });
});

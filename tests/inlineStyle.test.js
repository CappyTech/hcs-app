import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * The CSP's style-src-attr blocks inline style="" attributes, so they never
 * apply: style="display:none" hides nothing and style="min-height:..." sizes
 * nothing. Use a class instead (Tailwind, an @layer components class in
 * assets/tailwind.css, or x-cloak for Alpine), and toggle visibility with
 * classList. Setting element.style from a script is allowed.
 */

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const views = path.join(root, 'mongoose', 'views', 'tailwindcss');

const ejsFiles = (dir) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
  const p = path.join(dir, e.name);
  if (e.isDirectory()) return ejsFiles(p);
  return e.name.endsWith('.ejs') ? [p] : [];
});

describe('views use no inline style attributes', () => {
  it('no style="..." attribute in any view', () => {
    const problems = [];
    for (const file of ejsFiles(views)) {
      // EJS comments may mention style="" when explaining why it is not used.
      const src = fs.readFileSync(file, 'utf8').replace(/<%#[\s\S]*?%>/g, (m) => m.replace(/[^\n]/g, ' '));
      src.split(/\r?\n/).forEach((line, i) => {
        if (/\sstyle\s*=\s*["']/i.test(line)) problems.push(`${path.relative(root, file)}:${i + 1}`);
      });
    }
    assert.deepEqual(problems, []);
  });
});

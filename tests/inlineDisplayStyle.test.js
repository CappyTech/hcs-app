import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * The CSP's style-src-attr blocks inline style="" attributes, so
 * style="display:none" never hides anything: the element shows on load and
 * scripts that read element.style.display get it backwards. Hide with the
 * `hidden` class (or x-cloak for Alpine) and toggle it with classList.
 */

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const views = path.join(root, 'mongoose', 'views', 'tailwindcss');

const ejsFiles = (dir) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
  const p = path.join(dir, e.name);
  if (e.isDirectory()) return ejsFiles(p);
  return e.name.endsWith('.ejs') ? [p] : [];
});

describe('views do not hide things with an inline style', () => {
  it('no style="display:..." attribute in any view', () => {
    const problems = [];
    for (const file of ejsFiles(views)) {
      const lines = fs.readFileSync(file, 'utf8').split(/\r?\n/);
      lines.forEach((line, i) => {
        if (/\sstyle\s*=\s*["']\s*display\s*:/i.test(line)) problems.push(`${path.relative(root, file)}:${i + 1}`);
      });
    }
    assert.deepEqual(problems, []);
  });
});

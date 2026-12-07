/**
 * permissionWordsService — a role's data access in words, for people.
 *
 * rolePermissionsConfig stores access as letter codes per model: 'crudl',
 * 'r,l', 'r:own,u:own' (c = create, r = read, u = update, d = delete,
 * l = list; ':own' = only their own records, ':project' = only their sites).
 * A page never shows those codes: each letter becomes its word.
 */
const WORDS = Object.freeze({ c: 'Create', r: 'Read', u: 'Update', d: 'Delete', l: 'List' });

/** 'crudl' / 'r:own,l' → [{ label: 'Create', ownOnly, sitesOnly }, …], one per letter. */
export function operationsOf(perms) {
  const out = [];
  for (const entry of String(perms || '').split(',')) {
    const [codes = '', scope] = entry.trim().split(':');
    for (const code of codes.trim()) {
      const label = WORDS[code.toLowerCase()];
      if (!label || out.some((o) => o.label === label && o.scope === scope)) continue;
      out.push({ label, scope, ownOnly: scope === 'own', sitesOnly: scope === 'project' });
    }
  }
  return out.map(({ scope, ...o }) => o);
}

/** A model key as a heading: '_wildcard' (admin) → 'All records', 'holidayRequest' → 'Holiday request'. */
export function modelWords(model) {
  if (model === '_wildcard' || model === '*') return 'All records';
  const s = String(model || '').replace(/([a-z0-9])([A-Z])/g, '$1 $2').toLowerCase();
  return s.charAt(0).toUpperCase() + s.slice(1);
}

export default { operationsOf, modelWords };

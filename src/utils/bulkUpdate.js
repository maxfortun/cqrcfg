import { matchesFilter, getNestedValue } from '../storage/interface.js';

// Upper bound on paths per request. Each request is one commit, so this also
// bounds the commit size. Clients are expected to send batches of ~50.
export const MAX_BULK_PATHS = 100;

const PRIMITIVE = (v) => ['string', 'number', 'boolean'].includes(typeof v);

/**
 * Set an existing dotted-path property. Returns false (and changes nothing)
 * when the property does not exist: bulk update never creates properties.
 */
export function setNestedValue(obj, key, value) {
  const parts = key.split('.');
  let current = obj;
  for (const part of parts.slice(0, -1)) {
    if (current === null || typeof current !== 'object' || !Object.hasOwn(current, part)) return false;
    current = current[part];
  }
  const last = parts[parts.length - 1];
  if (current === null || typeof current !== 'object' || !Object.hasOwn(current, last)) return false;
  current[last] = value;
  return true;
}

/**
 * Keep the existing value's type when the new value is text that fits it
 * (e.g. "8080" replaces the number 80 with the number 8080).
 */
export function coerceValue(original, value) {
  if (typeof value !== 'string') return value;
  if (typeof original === 'number' && value.trim() !== '' && Number.isFinite(Number(value))) {
    return Number(value);
  }
  if (typeof original === 'boolean' && (value === 'true' || value === 'false')) {
    return value === 'true';
  }
  return value;
}

function isPlainObject(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

function hasUnsafeSegment(path) {
  return path.includes('\0') || path.includes('\\') ||
    path.split('/').slice(1).some((seg) => seg === '' || seg === '.' || seg === '..');
}

/**
 * Validate a bulk-update request body.
 * @returns {{ error: string } | { paths: string[], filters: Object, set: Object }}
 */
export function parseBulkUpdateBody(body, basePath) {
  if (!isPlainObject(body)) return { error: 'Request body must be a JSON object' };
  const { paths, filters, set } = body;

  if (!Array.isArray(paths) || paths.length === 0) {
    return { error: '"paths" must be a non-empty array' };
  }
  if (paths.length > MAX_BULK_PATHS) {
    return { error: `"paths" may contain at most ${MAX_BULK_PATHS} entries per request` };
  }
  for (const p of paths) {
    if (typeof p !== 'string' || !p.startsWith('/') || hasUnsafeSegment(p)) {
      return { error: `Invalid path: ${JSON.stringify(p)}` };
    }
    if (p !== basePath && !p.startsWith(basePath + '/')) {
      return { error: `Path ${p} is not under ${basePath}` };
    }
  }

  if (!isPlainObject(filters) || Object.keys(filters).length === 0 ||
      !Object.values(filters).every(PRIMITIVE)) {
    return { error: '"filters" must be a non-empty object of property: value pairs' };
  }
  if (!isPlainObject(set) || Object.keys(set).length === 0 ||
      !Object.values(set).every(PRIMITIVE)) {
    return { error: '"set" must be a non-empty object of property: new value pairs (string, number or boolean)' };
  }

  const stringFilters = Object.fromEntries(
    Object.entries(filters).map(([k, v]) => [k, String(v)]),
  );
  return { paths: [...new Set(paths)], filters: stringFilters, set };
}

/**
 * Build the per-document transform handed to the storage layer. It runs under
 * the storage lock against the freshly read document, so the filter check and
 * the write cannot be interleaved with another writer.
 * Returns the updated data, or null to skip the document (no match, a property
 * to set is absent, or nothing would change).
 */
export function buildBulkTransform(filters, set) {
  return (data) => {
    if (!matchesFilter(data, filters)) return null;

    let changed = false;
    for (const [key, value] of Object.entries(set)) {
      const current = getNestedValue(data, key);
      if (current === undefined) return null;
      const next = coerceValue(current, value);
      if (current !== next) {
        setNestedValue(data, key, next);
        changed = true;
      }
    }
    return changed ? data : null;
  };
}

import { Collector } from '../collector.js';
import type { DecisionIssue, Path } from '../issues.js';
import { maxNesting, type RuleLimits, resolveLimits } from '../limits.js';
import { checkPlainData } from '../plain.js';

export interface CanonicalOptions {
  /** Limits on the document, as for validation: strings, nesting and `maxDefinitionBytes`. */
  limits?: Partial<RuleLimits>;
}

export type CanonicalResult = { ok: true; json: string } | { ok: false; issues: DecisionIssue[] };

/** A UTF-16 surrogate without its pair. I-JSON, and so RFC 8785, has no way to write one. */
const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;

/**
 * The canonical JSON text of a definition (ADR 0005 section 3, RFC 8785 JCS): object keys
 * sorted by UTF-16 code units, no whitespace, numbers and strings as ECMAScript's
 * `JSON.stringify` writes them (`-0` as `0`). The value must first pass the plain-data
 * check every definition passes, and hold no lone surrogate; otherwise the issues are
 * returned and no text is. Never throws.
 */
export function canonicalJson(value: unknown, options: CanonicalOptions = {}): CanonicalResult {
  const issues = new Collector();
  const limits = typeof options === 'object' && options !== null ? resolveLimits(options.limits) : undefined;
  if (!limits) {
    issues.add('invalid_input', 'invalid_options');
    return { ok: false, issues: issues.issues };
  }
  try {
    const plain = { maxStringLength: limits.maxStringLength, maxNesting: maxNesting(limits), maxBytes: limits.maxDefinitionBytes };
    if (!checkPlainData(value, [], plain, (code, reason, path) => issues.add(code, reason, path), 'invalid_definition')) {
      return { ok: false, issues: issues.issues };
    }
    const json = write(value, [], issues);
    return issues.count === 0 ? { ok: true, json } : { ok: false, issues: issues.issues };
  } catch {
    return { ok: false, issues: [{ code: 'invalid_definition', reason: 'unexpected_error' }] };
  }
}

/** Writes checked plain data. Its depth is bounded by `maxNesting`, so recursion is safe. */
function write(value: unknown, path: Path, issues: Collector): string {
  if (typeof value === 'string' && LONE_SURROGATE.test(value)) issues.definition('lone_surrogate', path);
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return '[' + value.map((item, index) => write(item, [...path, index], issues)).join(',') + ']';
  const object = value as Record<string, unknown>;
  // The default sort compares UTF-16 code units, as RFC 8785 requires.
  const keys = Object.keys(object).sort();
  const members = keys.map((key) => {
    if (LONE_SURROGATE.test(key)) issues.definition('lone_surrogate', [...path, key]);
    return JSON.stringify(key) + ':' + write(object[key], [...path, key], issues);
  });
  return '{' + members.join(',') + '}';
}

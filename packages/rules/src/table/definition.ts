import { checkKeys, Collector, DOCUMENT_ID } from '../collector.js';
import { checkHeader, checkOutput, checkResolved, type CheckedDefinition, checkVersions, ConditionChecker } from '../definition.js';
import { type RuleLimits, resolveLimits } from '../limits.js';
import { isPlainObject } from '../plain.js';
import { validateInputSchema, validateValueSchema } from '../schema.js';
import type { DecisionTableDefinition, HitPolicy, ResolvedDecisionTable, TableLimits, TableValidationResult } from './types.js';

export const TABLE_SCHEMA = 'draflow.decisionTable';

export const DEFAULT_TABLE_LIMITS: Readonly<TableLimits> = Object.freeze({ maxRows: 256 });

export interface TableValidationOptions {
  /** Limits for the table's conditions, input and outputs. */
  limits?: Partial<RuleLimits>;
  tableLimits?: Partial<TableLimits>;
}

const HIT_POLICIES: readonly string[] = ['first', 'unique'] satisfies HitPolicy[];
const TOP_LEVEL = [
  'schema', 'schemaVersion', 'id', 'revision', 'semanticsVersion', 'title', 'description', 'metadata',
  'hitPolicy', 'inputSchema', 'outputSchema', 'rows', 'default',
] as const;
const REQUIRED = ['schema', 'schemaVersion', 'id', 'revision', 'semanticsVersion', 'hitPolicy', 'inputSchema', 'outputSchema', 'rows'] as const;
const ROW = ['id', 'when', 'then'] as const;

/**
 * Checks every part of a resolved decision table before anything is evaluated: each
 * row's condition against the input schema, and each row's output and the default
 * against the output schema. Collects all issues (up to a cap) in document order.
 */
export function validateDecisionTable(resolved: ResolvedDecisionTable, options: TableValidationOptions = {}): TableValidationResult {
  const issues = new Collector();
  const limits = resolveTableOptions(options);
  if (!limits) {
    issues.add('invalid_input', 'invalid_options');
    return { ok: false, issues: issues.issues };
  }
  try {
    return checkTable(resolved, limits.rule, limits.table, issues) ? { ok: true } : { ok: false, issues: issues.issues };
  } catch {
    return { ok: false, issues: [{ code: 'invalid_definition', reason: 'unexpected_error' }] };
  }
}

/** Merges host overrides over the defaults; `undefined` when an override is not a positive safe integer. */
export function resolveTableOptions(options: unknown): { rule: RuleLimits; table: TableLimits } | undefined {
  if (typeof options !== 'object' || options === null) return undefined;
  const { limits, tableLimits } = options as TableValidationOptions;
  const rule = resolveLimits(limits);
  if (!rule) return undefined;
  const table: TableLimits = { ...DEFAULT_TABLE_LIMITS };
  if (tableLimits !== undefined) {
    if (typeof tableLimits !== 'object' || tableLimits === null) return undefined;
    for (const key of Object.keys(tableLimits)) {
      if (!Object.hasOwn(DEFAULT_TABLE_LIMITS, key)) return undefined;
      const value = (tableLimits as Record<string, unknown>)[key];
      if (value === undefined) continue;
      if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1) return undefined;
      table[key as keyof TableLimits] = value;
    }
  }
  return { rule, table };
}

/** Checks a resolved decision table, adding what is wrong to `issues`; the checked parts, or `undefined`. */
export function checkTable(
  resolved: unknown,
  limits: RuleLimits,
  tableLimits: TableLimits,
  issues: Collector,
): CheckedDefinition<DecisionTableDefinition> | undefined {
  return checkResolved<DecisionTableDefinition>(resolved, limits, issues, (definition) => validateTable(definition, limits, tableLimits, issues));
}

function validateTable(definition: unknown, limits: RuleLimits, tableLimits: TableLimits, issues: Collector): void {
  if (!isPlainObject(definition) || definition['schema'] !== TABLE_SCHEMA) {
    issues.definition('not_a_decision_table', isPlainObject(definition) ? ['schema'] : []);
    return;
  }
  if (!checkVersions(definition, issues)) return;
  checkKeys(definition, TOP_LEVEL, REQUIRED, [], issues);
  checkHeader(definition, issues);
  if (Object.hasOwn(definition, 'hitPolicy')) {
    const policy = definition['hitPolicy'];
    if (typeof policy !== 'string' || !HIT_POLICIES.includes(policy)) issues.definition('unknown_hit_policy', ['hitPolicy']);
  }

  const fields = Object.hasOwn(definition, 'inputSchema')
    ? validateInputSchema(definition['inputSchema'], ['inputSchema'], limits, issues)
    : undefined;
  const schema = Object.hasOwn(definition, 'outputSchema')
    ? validateValueSchema(definition['outputSchema'], ['outputSchema'], 'root', 1, limits, issues)
    : undefined;

  if (Object.hasOwn(definition, 'rows')) {
    const rows = definition['rows'];
    if (!Array.isArray(rows)) issues.definition('invalid_type', ['rows']);
    else if (rows.length === 0) issues.definition('no_rows', ['rows']);
    else if (rows.length > tableLimits.maxRows) issues.add('limit_exceeded', 'too_many_rows', ['rows']);
    else {
      // One checker for the whole table, so `maxConditions` counts every row's conditions.
      const conditions = new ConditionChecker(fields, limits, issues);
      const seen = new Set<string>();
      rows.forEach((row: unknown, index) => {
        const path = ['rows', index];
        if (!isPlainObject(row)) {
          issues.definition('invalid_type', path);
          return;
        }
        checkKeys(row, ROW, ROW, path, issues);
        if (Object.hasOwn(row, 'id')) {
          const id = row['id'];
          if (typeof id !== 'string') issues.definition('invalid_type', [...path, 'id']);
          else if (!DOCUMENT_ID.test(id)) issues.definition('invalid_id', [...path, 'id']);
          else if (seen.has(id)) issues.definition('duplicate_id', [...path, 'id']);
          else seen.add(id);
        }
        if (Object.hasOwn(row, 'when')) conditions.check(row['when'], [...path, 'when'], 1);
        if (Object.hasOwn(row, 'then')) checkOutput(row['then'], schema, [...path, 'then'], limits, issues);
      });
    }
  }

  if (Object.hasOwn(definition, 'default')) {
    const fallback = definition['default'];
    if (!isPlainObject(fallback)) issues.definition('invalid_type', ['default']);
    else {
      checkKeys(fallback, ['then'], ['then'], ['default'], issues);
      if (Object.hasOwn(fallback, 'then')) checkOutput(fallback['then'], schema, ['default', 'then'], limits, issues);
    }
  }
}

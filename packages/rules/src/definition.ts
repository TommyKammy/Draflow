import { checkKeys, Collector, DOCUMENT_ID, isRevision } from './collector.js';
import type { DecisionIssue, Path } from './issues.js';
import { maxNesting, type RuleLimits, resolveLimits } from './limits.js';
import { checkPlainData, isPlainObject } from './plain.js';
import { checkConstant, validateInputSchema, validateValueSchema } from './schema.js';
import type { FieldSchema, JsonValue, Operator, ResolvedRuleDefinition, RuleDefinition } from './types.js';

export const RULE_SCHEMA = 'draflow.rule';
export const SEMANTICS_STRICT_1 = 'strict/1';

export interface ValidationOptions {
  /** Host-set limits. A definition can never change them. */
  limits?: Partial<RuleLimits>;
}

export type ValidationResult = { ok: true } | { ok: false; issues: DecisionIssue[] };

const TOP_LEVEL = [
  'schema', 'schemaVersion', 'id', 'revision', 'semanticsVersion',
  'title', 'description', 'metadata', 'inputSchema', 'outputSchema', 'when', 'then',
] as const;
const REQUIRED = ['schema', 'schemaVersion', 'id', 'revision', 'semanticsVersion', 'inputSchema', 'when'] as const;

const OPERATORS: readonly Operator[] = ['eq', 'neq', 'gt', 'gte', 'lt', 'lte', 'in', 'hasField', 'isMissing', 'isNull', 'isNotNull'];
const ORDER = new Set<Operator>(['gt', 'gte', 'lt', 'lte']);
const PRESENCE = new Set<Operator>(['hasField', 'isMissing', 'isNull', 'isNotNull']);

/**
 * Checks every part of a resolved definition before anything is evaluated, so an
 * invalid branch cannot hide behind short-circuiting. Collects all issues (up to
 * a cap) in document order; the same definition always yields the same list.
 */
export function validateRuleDefinition(resolved: ResolvedRuleDefinition, options: ValidationOptions = {}): ValidationResult {
  const issues = new Collector();
  const limits = resolveLimits(options.limits);
  if (!limits) {
    issues.add('invalid_input', 'invalid_options');
    return { ok: false, issues: issues.issues };
  }
  return checkResolved(resolved, limits, issues) ? { ok: true } : { ok: false, issues: issues.issues };
}

/** A resolved definition that passed every check, with its digest read once. */
export interface CheckedDefinition {
  definition: RuleDefinition;
  contentDigest: string;
}

/**
 * Checks a resolved definition against `limits`, adding what is wrong to `issues`.
 * Reads the wrapper's own data properties only, so no getter runs. Returns the
 * checked parts, or `undefined` when anything is wrong.
 */
export function checkResolved(resolved: unknown, limits: RuleLimits, issues: Collector): CheckedDefinition | undefined {
  const before = issues.count;
  if (!isPlainObject(resolved)) {
    issues.definition('not_plain_data');
    return undefined;
  }
  const contentDigest = ownData(resolved, 'contentDigest');
  if (typeof contentDigest !== 'string' || contentDigest === '') issues.definition('invalid_digest');
  const dependencies = ownData(resolved, 'dependencies');
  if (!Array.isArray(dependencies) || dependencies.length !== 0) issues.definition('unsupported_dependency');

  const definition = ownData(resolved, 'definition');
  const plain = { maxStringLength: limits.maxStringLength, maxNesting: maxNesting(limits), maxBytes: limits.maxDefinitionBytes };
  if (!checkPlainData(definition, [], plain, (code, reason, path) => issues.add(code, reason, path), 'invalid_definition')) {
    return undefined;
  }
  validateDocument(definition, limits, issues);
  return issues.count === before ? { definition: definition as RuleDefinition, contentDigest: contentDigest as string } : undefined;
}

/** An own data property's value; `undefined` for an accessor or an absent key. */
function ownData(value: object, key: string): unknown {
  const descriptor = Object.getOwnPropertyDescriptor(value, key);
  return descriptor && 'value' in descriptor ? descriptor.value : undefined;
}

function validateDocument(definition: unknown, limits: RuleLimits, issues: Collector): void {
  if (!isPlainObject(definition) || definition['schema'] !== RULE_SCHEMA) {
    issues.definition('not_a_rule', isPlainObject(definition) ? ['schema'] : []);
    return;
  }
  // An unknown format or semantics may mean anything; report it alone rather than guess.
  if (definition['schemaVersion'] !== 1) {
    issues.add('unsupported_version', 'unsupported_schema_version', ['schemaVersion']);
    return;
  }
  if (definition['semanticsVersion'] !== SEMANTICS_STRICT_1) {
    issues.add('unsupported_version', 'unsupported_semantics', ['semanticsVersion']);
    return;
  }
  checkKeys(definition, TOP_LEVEL, REQUIRED, [], issues);

  const id = definition['id'];
  if (Object.hasOwn(definition, 'id')) {
    if (typeof id !== 'string') issues.definition('invalid_type', ['id']);
    else if (!DOCUMENT_ID.test(id)) issues.definition('invalid_id', ['id']);
  }
  if (Object.hasOwn(definition, 'revision') && !isRevision(definition['revision'])) issues.definition('invalid_revision', ['revision']);
  for (const key of ['title', 'description']) {
    if (Object.hasOwn(definition, key) && typeof definition[key] !== 'string') issues.definition('invalid_type', [key]);
  }
  if (Object.hasOwn(definition, 'metadata') && !isPlainObject(definition['metadata'])) issues.definition('invalid_type', ['metadata']);

  const fields = Object.hasOwn(definition, 'inputSchema')
    ? validateInputSchema(definition['inputSchema'], ['inputSchema'], limits, issues)
    : undefined;

  const hasOutput = Object.hasOwn(definition, 'outputSchema');
  const hasThen = Object.hasOwn(definition, 'then');
  if (hasThen && !hasOutput) issues.definition('then_without_output_schema', ['then']);
  if (hasOutput && !hasThen) issues.definition('output_schema_without_then', ['outputSchema']);
  if (hasOutput) {
    const schema = validateValueSchema(definition['outputSchema'], ['outputSchema'], 'root', 1, limits, issues);
    if (schema && hasThen) checkConstant(definition['then'] as JsonValue, schema, ['then'], issues);
  }
  if (hasThen) {
    // The definition already passed the plain-data check, so this walk can only find the output too large.
    const plain = { maxStringLength: limits.maxStringLength, maxNesting: maxNesting(limits), maxBytes: limits.maxOutputBytes };
    checkPlainData(definition['then'], ['then'], plain, (code, reason, path) => issues.add(code, reason, path), 'invalid_definition');
  }

  if (Object.hasOwn(definition, 'when')) {
    new ConditionChecker(fields, limits, issues).check(definition['when'], ['when'], 1);
  }
}

class ConditionChecker {
  #count = 0;
  #stopped = false;

  constructor(
    /** Valid input fields, or `undefined` when the schema could not be read (then references are not checked). */
    readonly fields: Map<string, FieldSchema> | undefined,
    readonly limits: RuleLimits,
    readonly issues: Collector,
  ) {}

  check(value: unknown, path: Path, depth: number): void {
    if (this.#stopped) return;
    if (++this.#count > this.limits.maxConditions) {
      this.issues.add('limit_exceeded', 'too_many_conditions', path);
      this.#stopped = true;
      return;
    }
    if (!isPlainObject(value)) {
      this.issues.definition('invalid_condition', path);
      return;
    }
    const group = Object.hasOwn(value, 'all') ? 'all' : Object.hasOwn(value, 'any') ? 'any' : undefined;
    if (group) this.#group(value, group, path, depth);
    else if (Object.hasOwn(value, 'field') || Object.hasOwn(value, 'op')) this.#leaf(value, path);
    else this.issues.definition('invalid_condition', path);
  }

  #group(value: Record<string, unknown>, group: 'all' | 'any', path: Path, depth: number): void {
    checkKeys(value, [group], [], path, this.issues);
    const items = value[group];
    if (!Array.isArray(items)) {
      this.issues.definition('invalid_type', [...path, group]);
      return;
    }
    if (items.length === 0) {
      this.issues.definition('empty_group', [...path, group]);
      return;
    }
    if (depth > this.limits.maxDepth) {
      this.issues.add('limit_exceeded', 'too_deep', [...path, group]);
      return;
    }
    items.forEach((item, index) => this.check(item, [...path, group, index], depth + 1));
  }

  #leaf(value: Record<string, unknown>, path: Path): void {
    const op = value['op'];
    const known = typeof op === 'string' && (OPERATORS as readonly string[]).includes(op);
    const presence = known && PRESENCE.has(op as Operator);
    checkKeys(value, presence ? ['field', 'op'] : ['field', 'op', 'value'], presence || !known ? ['field', 'op'] : ['field', 'op', 'value'], path, this.issues);
    if (!known) {
      if (Object.hasOwn(value, 'op')) this.issues.definition('unknown_operator', [...path, 'op']);
    }

    const id = value['field'];
    if (Object.hasOwn(value, 'field') && typeof id !== 'string') {
      this.issues.definition('invalid_type', [...path, 'field']);
      return;
    }
    if (typeof id !== 'string' || !this.fields) return;
    const field = this.fields.get(id);
    if (!field) {
      this.issues.definition('unknown_field', [...path, 'field'], id);
      return;
    }
    if (!known) return;

    if (presence) {
      // A condition that can never vary on valid input is a mistake in the definition.
      const applies = op === 'hasField' || op === 'isMissing' ? !field.required : field.nullable;
      if (!applies) this.issues.definition('operator_not_applicable', [...path, 'op'], id);
      return;
    }
    if (ORDER.has(op as Operator) && field.type !== 'number') {
      this.issues.definition('operator_not_applicable', [...path, 'op'], id);
      return;
    }
    if (!Object.hasOwn(value, 'value')) return;
    const constant = value['value'];
    if (op === 'in') {
      if (!Array.isArray(constant)) {
        this.issues.definition('type_mismatch', [...path, 'value'], id);
        return;
      }
      if (constant.length > this.limits.maxInValues) {
        this.issues.add('limit_exceeded', 'too_many_values', [...path, 'value'], id);
        return;
      }
      constant.forEach((item, index) => this.#scalar(item, field, [...path, 'value', index], id));
    } else {
      this.#scalar(constant, field, [...path, 'value'], id);
    }
  }

  #scalar(value: unknown, field: FieldSchema, path: Path, id: string): void {
    if (value === null) this.issues.definition('null_value', path, id);
    else if (typeof value !== field.type) this.issues.definition('type_mismatch', path, id);
    else if (field.integer === true && !Number.isSafeInteger(value)) this.issues.definition('not_integer', path, id);
  }
}

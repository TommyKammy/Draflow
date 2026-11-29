import { checkKeys, type Collector, DOCUMENT_ID, FIELD_ID, isRevision } from './collector.js';
import type { Path } from './issues.js';
import type { RuleLimits } from './limits.js';
import { isDangerousKey, isPlainObject } from './plain.js';
import type { FieldSchema, FieldType, JsonValue, PropertySchema, ValueSchema } from './types.js';

const FIELD_TYPES: readonly string[] = ['boolean', 'number', 'string'] satisfies FieldType[];

/** Validates a document ID and revision pair, as found on input and output schemas. */
export function checkIdentity(value: Record<string, unknown>, path: Path, issues: Collector): void {
  if (Object.hasOwn(value, 'id')) {
    const id = value['id'];
    if (typeof id !== 'string') issues.definition('invalid_type', [...path, 'id']);
    else if (!DOCUMENT_ID.test(id)) issues.definition('invalid_id', [...path, 'id']);
  }
  if (Object.hasOwn(value, 'revision') && !isRevision(value['revision'])) issues.definition('invalid_revision', [...path, 'revision']);
}

function isFieldId(key: string): boolean {
  return FIELD_ID.test(key) && !isDangerousKey(key);
}

/**
 * Validates the input schema. Returns the fields that are themselves valid, so
 * conditions can still be checked against them, or `undefined` when the field
 * list itself cannot be read.
 */
export function validateInputSchema(
  value: unknown,
  path: Path,
  limits: RuleLimits,
  issues: Collector,
): Map<string, FieldSchema> | undefined {
  if (!isPlainObject(value)) {
    issues.definition('invalid_type', path);
    return undefined;
  }
  checkKeys(value, ['id', 'revision', 'fields'], ['id', 'revision', 'fields'], path, issues);
  checkIdentity(value, path, issues);
  const fields = value['fields'];
  if (!Object.hasOwn(value, 'fields')) return undefined;
  if (!isPlainObject(fields)) {
    issues.definition('invalid_type', [...path, 'fields']);
    return undefined;
  }
  const ids = Object.keys(fields);
  if (ids.length > limits.maxInputFields) {
    issues.add('limit_exceeded', 'too_many_fields', [...path, 'fields']);
    return undefined;
  }
  const valid = new Map<string, FieldSchema>();
  for (const id of ids) {
    const fieldPath = [...path, 'fields', id];
    if (!isFieldId(id)) {
      issues.definition('invalid_id', fieldPath, id);
      continue;
    }
    const field = validateFieldSchema(fields[id], fieldPath, id, issues);
    if (field) valid.set(id, field);
  }
  return valid;
}

function validateFieldSchema(value: unknown, path: Path, id: string, issues: Collector): FieldSchema | undefined {
  if (!isPlainObject(value)) {
    issues.definition('invalid_type', path, id);
    return undefined;
  }
  const before = issues.count;
  checkKeys(value, ['type', 'required', 'nullable', 'integer'], ['type', 'required', 'nullable'], path, issues);
  const type = value['type'];
  if (Object.hasOwn(value, 'type') && (typeof type !== 'string' || !FIELD_TYPES.includes(type))) {
    issues.definition('unknown_field_type', [...path, 'type'], id);
  }
  for (const flag of ['required', 'nullable', 'integer']) {
    if (Object.hasOwn(value, flag) && typeof value[flag] !== 'boolean') issues.definition('invalid_type', [...path, flag], id);
  }
  if (Object.hasOwn(value, 'integer') && type !== 'number') issues.definition('unknown_property', [...path, 'integer'], id);
  if (issues.count !== before) return undefined;
  const field: FieldSchema = { type: type as FieldType, required: value['required'] as boolean, nullable: value['nullable'] as boolean };
  if (value['integer'] === true) field.integer = true;
  return field;
}

type SchemaPosition = 'root' | 'property' | 'items';

/**
 * Validates an output value schema. `root` also carries an ID and revision;
 * `property` must state `required` and `nullable`. Returns the schema when valid.
 */
export function validateValueSchema(
  value: unknown,
  path: Path,
  position: SchemaPosition,
  depth: number,
  limits: RuleLimits,
  issues: Collector,
): ValueSchema | undefined {
  if (!isPlainObject(value)) {
    issues.definition('invalid_type', path);
    return undefined;
  }
  if (depth > limits.maxDepth) {
    issues.add('limit_exceeded', 'too_deep', path);
    return undefined;
  }
  const before = issues.count;
  const type = value['type'];
  const base = position === 'root' ? ['id', 'revision'] : position === 'property' ? ['required', 'nullable'] : [];
  const own =
    type === 'number' ? ['integer'] : type === 'object' ? ['fields'] : type === 'array' ? ['items', 'maxItems'] : [];
  const required = [...base, 'type', ...own.filter((key) => key !== 'integer')];
  checkKeys(value, [...base, 'type', 'nullable', ...own], required, path, issues);
  if (position === 'root') checkIdentity(value, path, issues);
  if (Object.hasOwn(value, 'type') && !['boolean', 'number', 'string', 'object', 'array'].includes(type as string)) {
    issues.definition('unknown_field_type', [...path, 'type']);
  }
  for (const flag of ['required', 'nullable', 'integer']) {
    if (Object.hasOwn(value, flag) && typeof value[flag] !== 'boolean') issues.definition('invalid_type', [...path, flag]);
  }
  if (type === 'object' && Object.hasOwn(value, 'fields')) {
    const fields = value['fields'];
    if (!isPlainObject(fields)) issues.definition('invalid_type', [...path, 'fields']);
    else {
      for (const [key, property] of Object.entries(fields)) {
        if (!isFieldId(key)) issues.definition('invalid_id', [...path, 'fields', key]);
        else validateValueSchema(property, [...path, 'fields', key], 'property', depth + 1, limits, issues);
      }
    }
  }
  if (type === 'array') {
    const maxItems = value['maxItems'];
    if (Object.hasOwn(value, 'maxItems') && !(typeof maxItems === 'number' && Number.isSafeInteger(maxItems) && maxItems >= 1)) {
      issues.definition('invalid_max_items', [...path, 'maxItems']);
    }
    if (Object.hasOwn(value, 'items')) validateValueSchema(value['items'], [...path, 'items'], 'items', depth + 1, limits, issues);
  }
  return issues.count === before ? (value as unknown as ValueSchema) : undefined;
}

/** Checks a constant output against a valid schema. */
export function checkConstant(value: JsonValue, schema: ValueSchema, path: Path, issues: Collector): void {
  if (value === null) {
    if (schema.nullable !== true) issues.definition('null_value', path);
    return;
  }
  switch (schema.type) {
    case 'boolean':
    case 'string':
      if (typeof value !== schema.type) issues.definition('type_mismatch', path);
      return;
    case 'number':
      if (typeof value !== 'number') issues.definition('type_mismatch', path);
      else if (schema.integer === true && !Number.isSafeInteger(value)) issues.definition('not_integer', path);
      return;
    case 'array':
      if (!Array.isArray(value)) {
        issues.definition('type_mismatch', path);
        return;
      }
      if (value.length > schema.maxItems) issues.definition('too_many_items', path);
      value.forEach((item, index) => checkConstant(item, schema.items, [...path, index], issues));
      return;
    case 'object': {
      if (typeof value !== 'object' || Array.isArray(value)) {
        issues.definition('type_mismatch', path);
        return;
      }
      const fields: { [key: string]: PropertySchema } = schema.fields;
      for (const key of Object.keys(value)) {
        if (!Object.hasOwn(fields, key)) issues.definition('unknown_property', [...path, key]);
      }
      for (const [key, property] of Object.entries(fields)) {
        if (Object.hasOwn(value, key)) checkConstant(value[key]!, property, [...path, key], issues);
        else if (property.required) issues.definition('missing_required', [...path, key]);
      }
      return;
    }
  }
}

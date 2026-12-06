import type { FieldSchema, Operator } from '@draflow/rules';

/**
 * The operators a condition on `field` may use, in the order a builder lists them. They are
 * the ones the headless check accepts: ordering only on numbers, `hasField` and `isMissing`
 * only on optional fields, `isNull` and `isNotNull` only on nullable ones. A condition
 * that could never vary on valid input is a mistake (`operator_not_applicable`).
 */
export function operatorsFor(field: FieldSchema): Operator[] {
  const operators: Operator[] = ['eq', 'neq'];
  if (field.type === 'number') operators.push('gt', 'gte', 'lt', 'lte');
  operators.push('in');
  if (!field.required) operators.push('hasField', 'isMissing');
  if (field.nullable) operators.push('isNull', 'isNotNull');
  return operators;
}

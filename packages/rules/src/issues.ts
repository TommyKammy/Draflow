export type IssueCode = 'invalid_definition' | 'invalid_input' | 'unsupported_version' | 'limit_exceeded';

/** Stable detail codes. Hosts may branch on them; messages are left to the host. */
export type IssueReason =
  // Document shape
  | 'not_a_rule'
  | 'unsupported_schema_version'
  | 'unsupported_semantics'
  | 'unsupported_dependency'
  | 'invalid_options'
  | 'invalid_digest'
  | 'not_plain_data'
  | 'dangerous_key'
  | 'circular_reference'
  | 'shared_reference'
  | 'not_finite'
  | 'unknown_property'
  | 'missing_property'
  | 'invalid_type'
  | 'invalid_id'
  | 'invalid_revision'
  // Schemas
  | 'unknown_field_type'
  | 'invalid_max_items'
  // Conditions
  | 'invalid_condition'
  | 'empty_group'
  | 'unknown_field'
  | 'unknown_operator'
  | 'operator_not_applicable'
  | 'type_mismatch'
  | 'null_value'
  | 'not_integer'
  // Input and evaluation
  | 'missing_value'
  | 'unexpected_error'
  // Output (missing_required also marks a required input field that is absent)
  | 'then_without_output_schema'
  | 'output_schema_without_then'
  | 'missing_required'
  | 'too_many_items'
  // Limits
  | 'too_deep'
  | 'too_many_conditions'
  | 'too_many_values'
  | 'too_many_fields'
  | 'string_too_long'
  | 'too_large'
  | 'too_many_issues';

export interface DecisionIssue {
  code: IssueCode;
  reason: IssueReason;
  /** JSON Pointer into the definition (RFC 6901). Absent for issues outside it. */
  path?: string;
  /** Input field ID the issue concerns. Never a value. */
  field?: string;
}

export type Path = readonly (string | number)[];

/** Formats a path as a JSON Pointer, escaping `~` and `/`. */
export function pointer(path: Path): string {
  return path.map((segment) => '/' + String(segment).replace(/~/g, '~0').replace(/\//g, '~1')).join('');
}

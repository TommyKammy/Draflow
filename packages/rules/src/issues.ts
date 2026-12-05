/** `conflict`: a UNIQUE decision table matched more than one row for the input (ADR 0005). */
export type IssueCode = 'invalid_definition' | 'invalid_input' | 'unsupported_version' | 'limit_exceeded' | 'conflict';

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
  | 'too_many_issues'
  // State machines (@draflow/rules/state)
  | 'not_a_state_machine'
  | 'no_states'
  | 'duplicate_id'
  | 'unknown_state'
  | 'unknown_event'
  | 'initial_terminal'
  | 'transition_from_terminal'
  | 'ambiguous_transition'
  | 'missing_guard'
  | 'unused_guard'
  | 'duplicate_guard'
  | 'too_many_states'
  | 'too_many_transitions'
  | 'too_many_guards'
  // Decision tables (@draflow/rules/table)
  | 'not_a_decision_table'
  | 'unknown_hit_policy'
  | 'no_rows'
  | 'too_many_rows'
  | 'multiple_rows_matched'
  // Content digests (@draflow/rules/manage)
  | 'lone_surrogate'
  // Saved tests (@draflow/rules/manage)
  | 'not_rule_tests'
  | 'no_cases'
  | 'too_many_cases'
  | 'unknown_status'
  | 'expectation_not_applicable'
  | 'invalid_hit'
  | 'unknown_issue_code'
  | 'target_mismatch';

export interface DecisionIssue {
  code: IssueCode;
  reason: IssueReason;
  /**
   * JSON Pointer (RFC 6901) into the definition, or into the guard rule's definition when
   * `guard` is set. `planTransition` points input issues into `{ snapshot, event }`.
   * Absent for issues outside these.
   */
  path?: string;
  /** Input field ID the issue concerns. Never a value. */
  field?: string;
  /** Index, in a resolved state definition's `guards`, of the guard rule the issue is in. */
  guard?: number;
  /** For `conflict`: the IDs of every row that matched, in definition order. */
  rows?: string[];
}

export type Path = readonly (string | number)[];

/** Formats a path as a JSON Pointer, escaping `~` and `/`. */
export function pointer(path: Path): string {
  return path.map((segment) => '/' + String(segment).replace(/~/g, '~0').replace(/\//g, '~1')).join('');
}

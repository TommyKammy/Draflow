import type { Item, JsonObject, JsonValue, NodeContext, NodeType, ParamSchema } from '@draflow/core';
import {
  RULES_BUILD,
  evaluateRule,
  validateRuleDefinition,
  type DecisionIssue,
  type ResolvedRuleDefinition,
  type RuleLimits,
  type RuleResult,
} from '@draflow/rules';
import {
  evaluateDecisionTable,
  TABLE_SCHEMA,
  validateDecisionTable,
  type ResolvedDecisionTable,
  type TableLimits,
  type TableResult,
} from '@draflow/rules/table';

/** Node type of the Rule Evaluate node in workflow JSON. */
export const RULE_EVALUATE_NODE_TYPE = 'draflow.ruleEvaluate';

/** The rule a node pins: an immutable published revision. */
export interface RuleReference {
  id: string;
  revision: number;
}

/** A published definition the node evaluates: a `draflow.rule` or a `draflow.decisionTable` (R2). */
export type ResolvedDefinition = ResolvedRuleDefinition | ResolvedDecisionTable;

/**
 * Returns the published definition of exactly that revision, or `undefined` when the
 * host does not have it. It must never fall back to another revision or to latest.
 * The node tells a rule from a decision table by the definition's `schema`.
 */
export type RuleResolver = (
  reference: RuleReference,
  signal: AbortSignal,
) => ResolvedDefinition | undefined | Promise<ResolvedDefinition | undefined>;

export interface RuleEvaluateNodeOptions {
  resolve: RuleResolver;
  /** Host-set evaluation limits. Workflow authors cannot change them. */
  limits?: Partial<RuleLimits>;
  /** Host-set limits on decision tables (rows), beside `limits`. */
  tableLimits?: Partial<TableLimits>;
}

/** Why the node failed. Every failure stops the node; none is routed as a decision. */
export type RuleEvaluateErrorCode =
  | 'invalid_rule_reference'
  | 'invalid_node_parameter'
  | 'rule_not_found'
  | 'rule_definition_invalid'
  | 'rule_reference_mismatch'
  | 'unknown_input_mapping'
  | 'rule_input_invalid'
  | 'rule_conflict';

/** A node failure. Its message names codes, paths and field IDs, never input values. */
export class RuleEvaluateError extends Error {
  override readonly name = 'RuleEvaluateError';
  readonly code: RuleEvaluateErrorCode;
  readonly issues: readonly DecisionIssue[];

  constructor(code: RuleEvaluateErrorCode, message: string, issues: readonly DecisionIssue[] = []) {
    super(`${code}: ${message}`);
    this.code = code;
    this.issues = issues;
  }
}

/**
 * What the node writes to `json[resultField]` of each routed item. A decision table's
 * match also carries `hit`: the row (`{ kind: 'row', id, index }`) or `{ kind: 'default' }`.
 */
export type RuleEvaluateResult =
  | Omit<Extract<RuleResult, { status: 'matched' | 'notMatched' }>, 'value'>
  | Omit<Extract<TableResult, { status: 'matched' | 'notMatched' }>, 'value'>;

type Evaluation = { trace: 'none' | 'conditions'; limits?: Partial<RuleLimits>; tableLimits?: Partial<TableLimits> };
type Resolved = { table: false; resolved: ResolvedRuleDefinition } | { table: true; resolved: ResolvedDecisionTable };

const MAX_LISTED_ISSUES = 10;
const UNSAFE_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

const parameters: ParamSchema[] = [
  {
    name: 'ruleId',
    label: 'Rule ID',
    type: 'string',
    required: true,
    literal: true,
    noExpression: true,
  },
  {
    name: 'revision',
    label: 'Published revision',
    type: 'number',
    min: 1,
    precision: 0,
    required: true,
    literal: true,
    noExpression: true,
  },
  {
    name: 'contentDigest',
    label: 'Content digest',
    type: 'string',
    required: true,
    literal: true,
    noExpression: true,
    description: 'The digest the host recorded when it published this revision',
  },
  {
    name: 'inputs',
    label: 'Inputs',
    type: 'json',
    default: {},
    description:
      'Input field ID to value. Values may be expressions. A declared field left out is read from the item by its ID.',
  },
  {
    name: 'trace',
    label: 'Trace',
    type: 'select',
    default: 'conditions',
    literal: true,
    noExpression: true,
    options: [
      { label: 'Conditions (no input values)', value: 'conditions' },
      { label: 'None', value: 'none' },
    ],
  },
  {
    name: 'resultField',
    label: 'Result field',
    type: 'string',
    default: 'rule',
    literal: true,
    noExpression: true,
  },
];

/**
 * Creates the optional Rule Evaluate node. Hosts register it themselves:
 * `registry.register(createRuleEvaluateNode({ resolve }))`.
 *
 * Each run resolves the pinned revision once, checks that it is the one pinned
 * (id, revision and content digest), then evaluates every item with @draflow/rules:
 * a `draflow.rule` with `evaluateRule`, a `draflow.decisionTable` with
 * `evaluateDecisionTable`. Matched items (a table's row or default) go to the first
 * output, unmatched ones to the second. If any item is invalid or a UNIQUE table
 * matches more than one row, or the definition cannot be resolved, the node fails and
 * routes nothing.
 */
export function createRuleEvaluateNode(options: RuleEvaluateNodeOptions): NodeType {
  const { resolve, limits, tableLimits } = options;
  return {
    type: RULE_EVALUATE_NODE_TYPE,
    version: 1,
    determinism: { kind: 'pure', implementationId: 'draflow/v1' },
    meta: {
      label: 'Rule Evaluate',
      category: 'flow',
      description: 'Route items by a pinned, published rule',
      icon: 'scale',
      externalEffect: 'none',
    },
    ports: {
      inputs: [{ type: 'main', required: true }],
      outputs: [
        { type: 'main', label: 'Matched' },
        { type: 'main', label: 'Not matched' },
      ],
    },
    parameters,
    // The host lists its published rules; choosing one pins all three at once (ADR 0006 §6).
    parameterSets: [{ name: 'rule', label: 'Published rule', parameters: ['ruleId', 'revision', 'contentDigest'] }],
    // 'continue' would send failed items to output 0, which means Matched.
    errorModes: ['errorOutput'],
    async execute(ctx) {
      const pinned = readReference(ctx);
      const resultField = readResultField(ctx);
      const trace = readTrace(ctx);
      const evaluation: Evaluation = { trace };
      if (limits !== undefined) evaluation.limits = limits;
      if (tableLimits !== undefined) evaluation.tableLimits = tableLimits;
      const found = await resolveExactly(resolve, pinned, evaluation, ctx.signal);
      ctx.recordEvidence?.('dependency', { build: RULES_BUILD, resolved: found.resolved, limits, tableLimits });
      const fields = Object.keys(found.resolved.definition.inputSchema.fields);

      const matched: Item[] = [];
      const notMatched: Item[] = [];
      await ctx.each((item, itemCtx, index) => {
        const input = project(fields, item.json, itemCtx.param<unknown>('inputs', {}), pinned);
        const result = found.table
          ? evaluateDecisionTable(found.resolved, input, evaluation)
          : evaluateRule(found.resolved, input, evaluation);
        if (result.status === 'invalid') {
          const conflict = result.issues.some((issue) => issue.code === 'conflict');
          throw new RuleEvaluateError(
            conflict ? 'rule_conflict' : 'rule_input_invalid',
            `${describe(pinned)} ${conflict ? 'matched more than one row' : 'is invalid'} for item ${index}: ${listIssues(result.issues)}`,
            result.issues,
          );
        }
        const { value: _decided, ...recorded } = result;
        ctx.recordEvidence?.('decision', { index, input, result: recorded });
        const routed: Item = {
          ...item,
          json: { ...item.json, [resultField]: recorded as unknown as JsonValue },
          pairedItem: { item: index },
        };
        (result.status === 'matched' ? matched : notMatched).push(routed);
      });
      return { main: [matched, notMatched] };
    },
  };
}

function describe(reference: RuleReference): string {
  return `Rule "${reference.id}" revision ${reference.revision}`;
}

function readReference(ctx: NodeContext): RuleReference & { contentDigest: string } {
  const id = ctx.param<unknown>('ruleId', 0);
  const revision = ctx.param<unknown>('revision', 0);
  const contentDigest = ctx.param<unknown>('contentDigest', 0);
  if (typeof id !== 'string' || id === '') {
    throw new RuleEvaluateError('invalid_rule_reference', 'Rule ID must be a non-empty string');
  }
  if (typeof revision !== 'number' || !Number.isSafeInteger(revision) || revision < 1) {
    throw new RuleEvaluateError('invalid_rule_reference', `Revision of rule "${id}" must be a positive integer`);
  }
  if (typeof contentDigest !== 'string' || contentDigest === '') {
    throw new RuleEvaluateError('invalid_rule_reference', `Content digest of rule "${id}" must be a non-empty string`);
  }
  return { id, revision, contentDigest };
}

function readResultField(ctx: NodeContext): string {
  const field = ctx.param<unknown>('resultField', 0, 'rule');
  if (typeof field !== 'string' || field === '' || UNSAFE_KEYS.has(field)) {
    throw new RuleEvaluateError('invalid_node_parameter', 'Result field must be a non-empty, safe key');
  }
  return field;
}

function readTrace(ctx: NodeContext): 'none' | 'conditions' {
  const trace = ctx.param<unknown>('trace', 0, 'conditions');
  if (trace !== 'none' && trace !== 'conditions') {
    throw new RuleEvaluateError('invalid_node_parameter', 'Trace must be "none" or "conditions"');
  }
  return trace;
}

/**
 * Resolves the pinned revision and refuses anything that is not exactly it. A definition
 * whose `schema` is not the decision table's is checked as a rule, which names the
 * schema it expected.
 */
async function resolveExactly(
  resolve: RuleResolver,
  pinned: RuleReference & { contentDigest: string },
  evaluation: Evaluation,
  signal: AbortSignal,
): Promise<Resolved> {
  const resolved = await resolve({ id: pinned.id, revision: pinned.revision }, signal);
  if (resolved === undefined) {
    throw new RuleEvaluateError('rule_not_found', `${describe(pinned)} is not available`);
  }
  const table = schemaOf(resolved) === TABLE_SCHEMA;
  // Validation reads only plain data, so the reads below cannot run host code.
  const checked = table
    ? validateDecisionTable(resolved as ResolvedDecisionTable, evaluation)
    : validateRuleDefinition(resolved as ResolvedRuleDefinition, evaluation);
  if (!checked.ok) {
    throw new RuleEvaluateError(
      'rule_definition_invalid',
      `${describe(pinned)} has an invalid definition: ${listIssues(checked.issues)}`,
      checked.issues,
    );
  }
  const { id, revision } = resolved.definition;
  if (id !== pinned.id || revision !== pinned.revision || resolved.contentDigest !== pinned.contentDigest) {
    throw new RuleEvaluateError(
      'rule_reference_mismatch',
      `${describe(pinned)} resolved to a different definition (rule "${id}" revision ${revision}, or another content digest)`,
    );
  }
  return table ? { table, resolved: resolved as ResolvedDecisionTable } : { table, resolved: resolved as ResolvedRuleDefinition };
}

/** The definition's `schema`, read as own data so that no host getter runs before validation. */
function schemaOf(resolved: unknown): unknown {
  try {
    const own = (value: unknown, key: string) =>
      typeof value === 'object' && value !== null ? Object.getOwnPropertyDescriptor(value, key)?.value : undefined;
    return own(own(resolved, 'definition'), 'schema');
  } catch {
    return undefined;
  }
}

/**
 * Builds the rule input from the declared fields only. Mapped fields take their
 * mapped value; the others are read from the item's own property of the same ID.
 * Undeclared item keys are not read. A value of `undefined` leaves the field missing.
 */
function project(fields: readonly string[], json: JsonObject, mapping: unknown, pinned: RuleReference): JsonObject {
  if (typeof mapping !== 'object' || mapping === null || Array.isArray(mapping)) {
    throw new RuleEvaluateError('invalid_node_parameter', 'Inputs must be an object of input field IDs to values');
  }
  const mapped = mapping as Record<string, unknown>;
  for (const key of Object.keys(mapped)) {
    if (!fields.includes(key)) {
      throw new RuleEvaluateError('unknown_input_mapping', `Input "${key}" is not a field of ${describe(pinned)}`);
    }
  }
  const input: Record<string, unknown> = {};
  for (const field of fields) {
    const value = Object.hasOwn(mapped, field)
      ? mapped[field]
      : Object.hasOwn(json, field)
        ? json[field]
        : undefined;
    if (value !== undefined) input[field] = value;
  }
  return input as JsonObject;
}

function listIssues(issues: readonly DecisionIssue[]): string {
  const listed = issues.slice(0, MAX_LISTED_ISSUES).map((issue) => {
    const where = [
      issue.path === undefined ? '' : ` at ${issue.path || '/'}`,
      issue.field === undefined ? '' : ` (field ${issue.field})`,
      // Row IDs come from the published definition, never from the input.
      issue.rows === undefined ? '' : ` (rows ${issue.rows.join(', ')})`,
    ];
    return `${issue.code}/${issue.reason}${where.join('')}`;
  });
  const more = issues.length > MAX_LISTED_ISSUES ? `; and ${issues.length - MAX_LISTED_ISSUES} more` : '';
  return listed.join('; ') + more;
}

/** Re-evaluate an archived dependency using the normal pin checks, without consulting the host. */
export function createRecordedRuleNode(evidence: readonly unknown[]): NodeType {
  type Record = Omit<RuleEvaluateNodeOptions, 'resolve'> & { build: string; resolved: ResolvedDefinition };
  const records = new Map<string, Record>();
  for (const entry of evidence as Record[]) {
    const { id, revision } = entry.resolved.definition;
    const key = JSON.stringify([id, revision]);
    if (entry.build !== RULES_BUILD || (records.has(key) && JSON.stringify(records.get(key)) !== JSON.stringify(entry)))
      throw new Error('Rule evaluator or definition differs');
    records.set(key, entry);
  }
  return {
    ...createRuleEvaluateNode({ resolve: () => undefined }),
    execute(ctx) {
      const { id, revision } = readReference(ctx);
      const record = records.get(JSON.stringify([id, revision]));
      if (!record) throw new Error('Missing rule evidence');
      return createRuleEvaluateNode({ ...record, resolve: () => record.resolved }).execute!(ctx);
    },
  };
}

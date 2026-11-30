import type { Item, JsonObject, JsonValue, NodeContext, NodeType, ParamSchema } from '@draflow/core';
import {
  evaluateRule,
  validateRuleDefinition,
  type DecisionIssue,
  type ResolvedRuleDefinition,
  type RuleLimits,
  type RuleResult,
} from '@draflow/rules';

/** Node type of the Rule Evaluate node in workflow JSON. */
export const RULE_EVALUATE_NODE_TYPE = 'draflow.ruleEvaluate';

/** The rule a node pins: an immutable published revision. */
export interface RuleReference {
  id: string;
  revision: number;
}

/**
 * Returns the published definition of exactly that revision, or `undefined` when the
 * host does not have it. It must never fall back to another revision or to latest.
 */
export type RuleResolver = (
  reference: RuleReference,
  signal: AbortSignal,
) => ResolvedRuleDefinition | undefined | Promise<ResolvedRuleDefinition | undefined>;

export interface RuleEvaluateNodeOptions {
  resolve: RuleResolver;
  /** Host-set evaluation limits. Workflow authors cannot change them. */
  limits?: Partial<RuleLimits>;
}

/** Why the node failed. Every failure stops the node; none is routed as a decision. */
export type RuleEvaluateErrorCode =
  | 'invalid_rule_reference'
  | 'invalid_node_parameter'
  | 'rule_not_found'
  | 'rule_definition_invalid'
  | 'rule_reference_mismatch'
  | 'unknown_input_mapping'
  | 'rule_input_invalid';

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

/** What the node writes to `json[resultField]` of each routed item. */
export type RuleEvaluateResult = Omit<Extract<RuleResult, { status: 'matched' | 'notMatched' }>, 'value'>;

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
 * (id, revision and content digest), then evaluates every item with @draflow/rules.
 * Matched items go to the first output, unmatched ones to the second. If any item is
 * invalid, or the rule cannot be resolved, the node fails and routes nothing.
 */
export function createRuleEvaluateNode(options: RuleEvaluateNodeOptions): NodeType {
  const { resolve, limits } = options;
  return {
    type: RULE_EVALUATE_NODE_TYPE,
    version: 1,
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
    // 'continue' would send failed items to output 0, which means Matched.
    errorModes: ['errorOutput'],
    async execute(ctx) {
      const pinned = readReference(ctx);
      const resultField = readResultField(ctx);
      const trace = readTrace(ctx);
      const resolved = await resolveExactly(resolve, pinned, limits, ctx.signal);
      const fields = Object.keys(resolved.definition.inputSchema.fields);

      const matched: Item[] = [];
      const notMatched: Item[] = [];
      const evaluation = limits === undefined ? { trace } : { trace, limits };
      await ctx.each((item, itemCtx, index) => {
        const input = project(fields, item.json, itemCtx.param<unknown>('inputs', {}), pinned);
        const result = evaluateRule(resolved, input, evaluation);
        if (result.status === 'invalid') {
          throw new RuleEvaluateError(
            'rule_input_invalid',
            `${describe(pinned)} is invalid for item ${index}: ${listIssues(result.issues)}`,
            result.issues,
          );
        }
        const { value: _decided, ...recorded } = result;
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

/** Resolves the pinned revision and refuses anything that is not exactly it. */
async function resolveExactly(
  resolve: RuleResolver,
  pinned: RuleReference & { contentDigest: string },
  limits: Partial<RuleLimits> | undefined,
  signal: AbortSignal,
): Promise<ResolvedRuleDefinition> {
  const resolved = await resolve({ id: pinned.id, revision: pinned.revision }, signal);
  if (resolved === undefined) {
    throw new RuleEvaluateError('rule_not_found', `${describe(pinned)} is not available`);
  }
  // Validation reads only plain data, so the reads below cannot run host code.
  const checked = validateRuleDefinition(resolved, limits === undefined ? {} : { limits });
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
  return resolved;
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
    const where = [issue.path === undefined ? '' : ` at ${issue.path || '/'}`, issue.field === undefined ? '' : ` (field ${issue.field})`];
    return `${issue.code}/${issue.reason}${where.join('')}`;
  });
  const more = issues.length > MAX_LISTED_ISSUES ? `; and ${issues.length - MAX_LISTED_ISSUES} more` : '';
  return listed.join('; ') + more;
}

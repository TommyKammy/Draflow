import { Collector } from './collector.js';
import { type CheckedDefinition, checkResolved } from './definition.js';
import { type InputValues, readInput } from './input.js';
import type { DecisionIssue, IssueReason } from './issues.js';
import { type RuleLimits, resolveLimits } from './limits.js';
import type { Condition, JsonObject, LeafCondition, Operator, ResolvedRuleDefinition, Scalar } from './types.js';

/**
 * `conditions` (the default) records each condition's outcome without values;
 * `none` records nothing. A mode that also records values arrives with R1a-03.
 */
export type TraceMode = 'none' | 'conditions';

export interface EvaluationOptions {
  /** Host-set limits. A definition can never change them. */
  limits?: Partial<RuleLimits>;
  trace?: TraceMode;
}

/** `skipped`: short-circuiting left the condition unevaluated. Its outcome is not guessed. */
export type ConditionOutcome = 'true' | 'false' | 'skipped' | 'invalid';

export interface TraceEntry {
  /** JSON Pointer of the condition in the definition; also its ID. */
  path: string;
  op: Operator | 'all' | 'any';
  /** Input field ID, for leaf conditions. */
  field?: string;
  result: ConditionOutcome;
}

export interface DecisionTrace {
  /** Every condition of `when`, in document order. */
  conditions: TraceEntry[];
}

/** What the decision was made with. Diagnostic and audit data, not proof of approval or authority. */
export interface DecisionEvidence {
  definition: { id: string; revision: number; contentDigest: string };
  semanticsVersion: string;
  inputSchema: { id: string; revision: number };
  outputSchema?: { id: string; revision: number };
  dependencies: { id: string; revision: number; contentDigest: string }[];
}

/**
 * The outcome of one evaluation. `invalid` is never a kind of `notMatched`: hosts
 * must route it to an explicit error path. Constant outputs arrive with R1a-03.
 */
export type RuleResult =
  | { status: 'matched'; value: true; evidence: DecisionEvidence; trace?: DecisionTrace }
  | { status: 'notMatched'; value: false; evidence: DecisionEvidence; trace?: DecisionTrace }
  | { status: 'invalid'; issues: DecisionIssue[]; evidence?: DecisionEvidence; trace?: DecisionTrace };

type Outcome = 'true' | 'false' | 'invalid';

/**
 * Evaluates a rule purely: checks the whole definition, then the whole input,
 * then evaluates `when` in array order, short-circuiting `all` at the first false
 * and `any` at the first true. Reads only its arguments, never changes them, and
 * never throws: anything unexpected becomes `invalid`.
 */
export function evaluateRule(resolved: ResolvedRuleDefinition, input: JsonObject, options: EvaluationOptions = {}): RuleResult {
  const issues = new Collector();
  let stage: 'options' | 'definition' | 'input' = 'options';
  try {
    if (typeof options !== 'object' || options === null) {
      issues.add('invalid_input', 'invalid_options');
      return { status: 'invalid', issues: issues.issues };
    }
    const limits = resolveLimits(options.limits);
    const mode = options.trace ?? 'conditions';
    if (!limits || (mode !== 'none' && mode !== 'conditions')) {
      issues.add('invalid_input', 'invalid_options');
      return { status: 'invalid', issues: issues.issues };
    }
    stage = 'definition';
    const checked = checkResolved(resolved, limits, issues);
    if (!checked) return { status: 'invalid', issues: issues.issues };
    const evidence = evidenceOf(checked);
    stage = 'input';
    const values = readInput(input, checked.definition.inputSchema.fields, limits, issues);
    if (!values) return { status: 'invalid', issues: issues.issues, evidence };

    const evaluator = new Evaluator(values, mode === 'conditions', issues);
    const outcome = evaluator.condition(checked.definition.when, '/when');
    const trace = evaluator.trace ? { trace: { conditions: evaluator.trace } } : {};
    if (outcome === 'invalid') return { status: 'invalid', issues: issues.issues, evidence, ...trace };
    return outcome === 'true'
      ? { status: 'matched', value: true, evidence, ...trace }
      : { status: 'notMatched', value: false, evidence, ...trace };
  } catch {
    // Reachable only through objects that are not plain data (such as proxies that throw) or
    // limits so large that the stack runs out. Values are never included.
    const reason: IssueReason = 'unexpected_error';
    return { status: 'invalid', issues: [{ code: stage === 'definition' ? 'invalid_definition' : 'invalid_input', reason }] };
  }
}

function evidenceOf({ definition, contentDigest }: CheckedDefinition): DecisionEvidence {
  const evidence: DecisionEvidence = {
    definition: { id: definition.id, revision: definition.revision, contentDigest },
    semanticsVersion: definition.semanticsVersion,
    inputSchema: { id: definition.inputSchema.id, revision: definition.inputSchema.revision },
    dependencies: [],
  };
  if (definition.outputSchema) {
    evidence.outputSchema = { id: definition.outputSchema.id, revision: definition.outputSchema.revision };
  }
  return evidence;
}

/** Evaluates a checked definition; every condition, field and constant is known to be valid. */
class Evaluator {
  readonly trace: TraceEntry[] | undefined;

  constructor(
    readonly values: InputValues,
    tracing: boolean,
    readonly issues: Collector,
  ) {
    this.trace = tracing ? [] : undefined;
  }

  condition(condition: Condition, path: string): Outcome {
    if (Object.hasOwn(condition, 'all')) return this.#group((condition as { all: Condition[] }).all, 'all', path);
    if (Object.hasOwn(condition, 'any')) return this.#group((condition as { any: Condition[] }).any, 'any', path);
    const leaf = condition as LeafCondition;
    const result = this.#leaf(leaf, path);
    this.trace?.push({ path, op: leaf.op, field: leaf.field, result });
    return result;
  }

  #group(items: Condition[], kind: 'all' | 'any', path: string): Outcome {
    const entry: TraceEntry = { path, op: kind, result: 'skipped' };
    this.trace?.push(entry);
    // `all` stops at the first false, `any` at the first true; both stop at invalid.
    const stop: Outcome = kind === 'all' ? 'false' : 'true';
    let result: Outcome = kind === 'all' ? 'true' : 'false';
    let index = 0;
    while (index < items.length) {
      const outcome = this.condition(items[index]!, `${path}/${kind}/${index}`);
      index++;
      if (outcome === stop || outcome === 'invalid') {
        result = outcome;
        break;
      }
    }
    for (; index < items.length; index++) this.#skip(items[index]!, `${path}/${kind}/${index}`);
    entry.result = result;
    return result;
  }

  #skip(condition: Condition, path: string): void {
    if (!this.trace) return;
    for (const kind of ['all', 'any'] as const) {
      if (Object.hasOwn(condition, kind)) {
        this.trace.push({ path, op: kind, result: 'skipped' });
        const items = (condition as Record<typeof kind, Condition[]>)[kind];
        items.forEach((item, index) => this.#skip(item, `${path}/${kind}/${index}`));
        return;
      }
    }
    const leaf = condition as LeafCondition;
    this.trace.push({ path, op: leaf.op, field: leaf.field, result: 'skipped' });
  }

  #leaf(leaf: LeafCondition, path: string): Outcome {
    const present = this.values.has(leaf.field);
    const value = this.values.get(leaf.field);
    switch (leaf.op) {
      case 'hasField':
        return bool(present);
      case 'isMissing':
        return bool(!present);
      case 'isNull':
        return bool(present && value === null);
      case 'isNotNull':
        return bool(present && value !== null);
    }
    // Comparisons need a value: a missing or null one is an error, never false.
    if (!present || value === null || value === undefined) {
      this.issues.add('invalid_input', present ? 'null_value' : 'missing_value', path, leaf.field);
      return 'invalid';
    }
    return bool(compare(leaf, value));
  }
}

function compare(leaf: Exclude<LeafCondition, { op: 'hasField' | 'isMissing' | 'isNull' | 'isNotNull' }>, value: Scalar): boolean {
  // Definition checks made the constant the field's type, so no comparison converts types.
  switch (leaf.op) {
    case 'eq':
      return value === leaf.value;
    case 'neq':
      return value !== leaf.value;
    case 'gt':
      return (value as number) > leaf.value;
    case 'gte':
      return (value as number) >= leaf.value;
    case 'lt':
      return (value as number) < leaf.value;
    case 'lte':
      return (value as number) <= leaf.value;
    case 'in':
      return leaf.value.includes(value);
  }
}

function bool(value: boolean): Outcome {
  return value ? 'true' : 'false';
}

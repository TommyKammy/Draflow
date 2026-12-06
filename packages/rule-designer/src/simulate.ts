import { evaluateRule, type FieldSchema, type IssueCode, type JsonObject, type RuleResult, type Scalar } from '@draflow/rules';
import { RULE_TESTS_SCHEMA, runSavedTests, type SavedTestCase, type SavedTestExpectation, type SavedTestResult, type SavedTests } from '@draflow/rules/manage';
import { evaluateDecisionTable, type TableResult } from '@draflow/rules/table';
import type { Draft } from './draft.js';
import { clonePlain } from './pointer.js';

/**
 * What the Simulator needs, without a DOM (R1c-04): a sample input made from the input schema,
 * the draft evaluated with it, saved tests run against the draft, and a saved test case made
 * from a sample. The sample and the value trace stay on screen; only a case the user saves
 * goes to the host, and a case never carries a trace (R-12).
 */

/** One field of a sample: a value of the field's type, `null`, or left out of the input. */
export type SampleValue = { state: 'value'; value: Scalar } | { state: 'null' } | { state: 'missing' };
export type Sample = ReadonlyMap<string, SampleValue>;

const DEFAULTS = { boolean: false, number: 0, string: '' } as const;

/** The value a field of a sample starts with: `false`, `0` or `''`. */
export const startValue = (field: FieldSchema): Scalar => DEFAULTS[field.type];

/**
 * The sample for `fields`: what `sample` holds for each field, where it still fits the field's
 * type, else the field's start (a required field a value of its type, an optional one left out).
 */
export function sampleFor(fields: Readonly<Record<string, FieldSchema>>, sample: Sample = new Map()): Map<string, SampleValue> {
  const result = new Map<string, SampleValue>();
  for (const [id, field] of Object.entries(fields)) {
    const current = sample.get(id);
    const fits = current !== undefined && (current.state !== 'value' || typeof current.value === field.type);
    result.set(id, fits ? current : field.required ? { state: 'value', value: startValue(field) } : { state: 'missing' });
  }
  return result;
}

/** The input a sample stands for: its values and nulls, by field ID, in the schema's order. */
export function inputOf(sample: Sample): JsonObject {
  const input: JsonObject = {};
  for (const [id, value] of sample) {
    if (value.state === 'missing') continue;
    Object.defineProperty(input, id, { value: value.state === 'null' ? null : value.value, enumerable: true, writable: true, configurable: true });
  }
  return input;
}

/**
 * The sample an input stands for, to try a saved case again; `undefined` when the input has
 * what a sample cannot hold (a field the schema does not declare, a value of another type).
 */
export function sampleFromInput(fields: Readonly<Record<string, FieldSchema>>, input: unknown): Map<string, SampleValue> | undefined {
  if (typeof input !== 'object' || input === null || Array.isArray(input)) return undefined;
  if (Object.keys(input).some((key) => !Object.hasOwn(fields, key))) return undefined;
  const sample = new Map<string, SampleValue>();
  for (const [id, field] of Object.entries(fields)) {
    // Read from descriptors: a host's accessor is not run, and the input is not used.
    const descriptor = Object.getOwnPropertyDescriptor(input, id);
    if (!descriptor) {
      sample.set(id, { state: 'missing' });
      continue;
    }
    if (!('value' in descriptor)) return undefined;
    const value: unknown = descriptor.value;
    if (value === null) sample.set(id, { state: 'null' });
    else if (typeof value === field.type && (field.type !== 'number' || Number.isFinite(value))) sample.set(id, { state: 'value', value: value as Scalar });
    else return undefined;
  }
  return sample;
}

export type SimulationResult = RuleResult | TableResult;

/** The host's limits of a draft, as options of `@draflow/rules`: only those the host set. */
function limitsOf(draft: Draft): { limits?: Draft['options']['limits'] & object; tableLimits?: Draft['options']['tableLimits'] & object } {
  return {
    ...(draft.options.limits === undefined ? {} : { limits: draft.options.limits }),
    ...(draft.options.tableLimits === undefined ? {} : { tableLimits: draft.options.tableLimits }),
  };
}

/** The draft as the host would resolve it. Digests are the host's: a draft has none. */
function resolved(draft: Draft) {
  return { definition: draft.document, contentDigest: 'draft', dependencies: [] } as never;
}

/**
 * The draft evaluated with `input`, under the host's limits, with a trace of every condition
 * and the input value each read (`conditionsWithValues`): the sample is the user's own.
 */
export function simulate(draft: Draft, input: JsonObject): SimulationResult {
  const options = { ...limitsOf(draft), trace: 'conditionsWithValues' as const };
  if (draft.kind === 'decisionTable') return evaluateDecisionTable(resolved(draft), input, options);
  const { tableLimits: _table, ...rule } = options;
  return evaluateRule(resolved(draft), input, rule);
}

/** The host's saved tests run against the draft, under the host's limits. */
export function runTests(draft: Draft, tests: unknown): SavedTestResult {
  return runSavedTests(resolved(draft), tests as SavedTests, limitsOf(draft));
}

/** What a case saved from `result` expects: the status, and the output, hit or first issue code it had. */
export function expectationOf(result: SimulationResult): SavedTestExpectation {
  if (result.status === 'invalid') {
    const code: IssueCode | undefined = result.issues[0]?.code;
    return code === undefined ? { status: 'invalid' } : { status: 'invalid', issueCode: code };
  }
  if (result.status === 'notMatched') return { status: 'notMatched' };
  const expected: SavedTestExpectation = { status: 'matched' };
  if (result.output !== undefined) expected.output = clonePlain(result.output);
  if ('hit' in result) expected.hit = result.hit.kind === 'row' ? { kind: 'row', id: result.hit.id } : { kind: 'default' };
  return expected;
}

/** A case ID no case of `cases` has: `case-1`, `case-2`, ... */
export function newCaseId(cases: readonly unknown[]): string {
  const taken = new Set(itemsOf(cases).map((test) => (typeof test === 'object' && test !== null ? own(test, 'id') : undefined)));
  let number = cases.length + 1;
  while (taken.has(`case-${number}`)) number++;
  return `case-${number}`;
}

/** An own data property, read from its descriptor so no accessor runs; `undefined` for anything else. */
export function own(value: unknown, key: string): unknown {
  if (typeof value !== 'object' || value === null) return undefined;
  const descriptor = Object.getOwnPropertyDescriptor(value, key);
  return descriptor && 'value' in descriptor ? descriptor.value : undefined;
}

/** The items of an array, read from descriptors: an accessor item reads as `undefined`, unrun. */
export function itemsOf(items: readonly unknown[]): unknown[] {
  return Array.from({ length: items.length }, (_, index) => own(items, String(index)));
}

/**
 * Whether cases can be added to `tests`: none yet, or a plain object whose own `cases` is an
 * array. Anything else is the host's to repair; the Simulator does not rewrite it.
 */
export function canAddCase(tests: unknown): boolean {
  if (tests === undefined) return true;
  if (typeof tests !== 'object' || tests === null || Array.isArray(tests)) return false;
  const prototype = Object.getPrototypeOf(tests);
  return (prototype === Object.prototype || prototype === null) && Array.isArray(own(tests, 'cases'));
}

/**
 * `tests` with a case for `input` and `result` added at the end, as a new document; a new test
 * document for the definition when there is none. The case holds the input and what to expect,
 * never the trace (R-12). Everything else in `tests` is kept as it is, keys in order. Call
 * only when `canAddCase(tests)`; otherwise a new document is made.
 */
export function withCase(tests: unknown, definitionId: string, input: JsonObject, result: SimulationResult, title?: string): SavedTests {
  // Only the top level is copied, by descriptors: the host's document is not walked, so nothing
  // of it runs or is changed, and the cases already there are passed back as they were.
  const base: Record<string, unknown> = {};
  if (canAddCase(tests) && tests !== undefined) {
    for (const key of Object.keys(tests as object)) {
      const descriptor = Object.getOwnPropertyDescriptor(tests, key)!;
      Object.defineProperty(base, key, { value: 'value' in descriptor ? descriptor.value : undefined, enumerable: true, writable: true, configurable: true });
    }
  } else Object.assign(base, { schema: RULE_TESTS_SCHEMA, schemaVersion: 1, target: { id: definitionId }, cases: [] });
  const cases = base['cases'] as unknown[];
  const test: SavedTestCase = { id: newCaseId(cases), ...(title ? { title } : {}), input: clonePlain(input), expect: expectationOf(result) };
  // The cases already there are copied by descriptors, so none of their accessors runs.
  const copy: unknown[] = [];
  for (let index = 0; index < cases.length; index++) {
    const descriptor = Object.getOwnPropertyDescriptor(cases, String(index));
    if (descriptor) Object.defineProperty(copy, String(index), descriptor);
  }
  copy.length = cases.length;
  copy.push(test);
  base['cases'] = copy;
  return base as unknown as SavedTests;
}

/** How deep a traced condition is: the groups above it. `/when/all/0/any/1` is 2. */
export function traceDepth(path: string): number {
  return path.split('/').filter((segment) => segment === 'all' || segment === 'any').length;
}

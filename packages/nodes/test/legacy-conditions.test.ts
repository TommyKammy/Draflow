/// <reference types="node" />
/**
 * R-06: runs the legacy If and Filter golden fixture (fixtures/legacy-conditions.json) through
 * both nodes, so the meaning of saved workflows stays the same: every one of the 17 operators,
 * loose type validation, null and missing fields, combinators and empty conditions (proposal §6.4).
 * The fixture is separate from the Rules fixtures on purpose; the legacy semantics are not `strict/1`.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  ExecutionEngine,
  NodeRegistry,
  createConnection,
  createNode,
  createWorkflow,
  type FilterOperator,
  type JsonObject,
  type JsonValue,
} from '@draflow/core';
import { isFilterOperator, standardNodes, type FilterTrace } from '../src/index.js';

interface Operand { operator: FilterOperator; left?: JsonValue; right?: JsonValue }
interface ConditionCase extends Operand { name: string; loose: boolean; passed: boolean }
interface CombinationCase { name: string; combinator?: string; conditions?: Operand[]; passed: boolean }
interface Fixture { operators: string[]; conditions: ConditionCase[]; combinations: CombinationCase[] }

// Parsed with JSON.parse, like the Rules fixtures, so the file is read as data.
const fixture = JSON.parse(readFileSync(new URL('./fixtures/legacy-conditions.json', import.meta.url), 'utf8')) as Fixture;
const registry = new NodeRegistry().registerAll(standardNodes);

/**
 * Puts each operand in the item and reads it back with an expression, as saved workflows do,
 * so the operand keeps its JSON type. An operand left out of the case stays out of the item
 * (left) or out of the condition (right).
 */
function prepare(operands: Operand[]) {
  const json: JsonObject = {};
  const conditions = operands.map((operand, index) => {
    if ('left' in operand) json['l' + index] = operand.left!;
    if ('right' in operand) json['r' + index] = operand.right!;
    return {
      left: `={{ $json.l${index} }}`,
      operator: operand.operator,
      ...('right' in operand ? { right: `={{ $json.r${index} }}` } : {}),
    };
  });
  return { json, conditions };
}

/** Runs one item through If and Filter and returns each node's decision and If's condition hint. */
async function decide(parameters: Record<string, unknown>, json: JsonObject) {
  const trigger = createNode({ id: 't', type: 'draflow.manualTrigger', name: 'Trigger', position: { x: 0, y: 0 } });
  const branch = createNode({ id: 'if', type: 'draflow.if', name: 'If', position: { x: 1, y: 0 }, parameters: parameters as never });
  const keep = createNode({ id: 'filter', type: 'draflow.filter', name: 'Filter', position: { x: 1, y: 1 }, parameters: parameters as never });
  const edge = (to: string) => createConnection({ node: 't', port: 'main', index: 0 }, { node: to, port: 'main', index: 0 });
  const workflow = createWorkflow({ nodes: [trigger, branch, keep], connections: [edge('if'), edge('filter')] });
  const result = await new ExecutionEngine({ registry }).run(workflow, { triggerData: { main: [[{ json }]] } }).done;
  expect(result.status).toBe('success');
  const ifOutput = result.runData.if?.[0]?.output?.main;
  const ifTrue = ifOutput?.[0]?.length ?? 0, ifFalse = ifOutput?.[1]?.length ?? 0;
  expect(ifTrue + ifFalse).toBe(1);
  return {
    if: ifTrue === 1,
    filter: (result.runData.filter?.[0]?.output?.main?.[0]?.length ?? 0) === 1,
    trace: result.runData.if?.[0]?.hints?.[0]?.data as unknown as FilterTrace | undefined,
  };
}

describe('legacy If and Filter golden fixture (R-06)', () => {
  it('names each of the 17 operators exactly once, and tries each one', () => {
    expect(fixture.operators).toHaveLength(17);
    expect(new Set(fixture.operators).size).toBe(17);
    expect(fixture.operators.every(isFilterOperator)).toBe(true);
    expect(isFilterOperator('between')).toBe(false);
    const tried = new Set(fixture.conditions.map((entry) => entry.operator));
    expect([...tried].sort()).toEqual([...fixture.operators].sort());
    for (const loose of [false, true]) expect(fixture.conditions.some((entry) => entry.loose === loose)).toBe(true);
  });

  it('has unique case names', () => {
    const names = fixture.conditions.map((entry) => `${entry.operator}: ${entry.name}`);
    expect(new Set(names).size).toBe(names.length);
    expect(new Set(fixture.combinations.map((entry) => entry.name)).size).toBe(fixture.combinations.length);
  });

  it.each(fixture.conditions.map((entry) => [`${entry.operator}: ${entry.name}`, entry] as const))('%s', async (_, entry) => {
    const { json, conditions } = prepare([entry]);
    const decision = await decide({ conditions: { combinator: 'and', conditions }, looseTypeValidation: entry.loose }, json);
    expect({ if: decision.if, filter: decision.filter }).toEqual({ if: entry.passed, filter: entry.passed });
    expect(decision.trace?.conditions.map((condition) => condition.passed)).toEqual([entry.passed]);
  });

  it.each(fixture.combinations.map((entry) => [entry.name, entry] as const))('%s', async (_, entry) => {
    const { json, conditions } = prepare(entry.conditions ?? []);
    const filter = entry.conditions === undefined
      ? undefined
      : { ...(entry.combinator === undefined ? {} : { combinator: entry.combinator }), conditions };
    const decision = await decide(filter === undefined ? {} : { conditions: filter }, json);
    expect({ if: decision.if, filter: decision.filter }).toEqual({ if: entry.passed, filter: entry.passed });
    // Every condition is evaluated, none skipped after the outcome is known.
    expect(decision.trace?.conditions).toHaveLength(conditions.length);
    expect(decision.trace?.passed).toBe(entry.passed);
  });
});

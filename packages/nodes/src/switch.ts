import { isPlainObject, type FilterValue, type Item, type NodeType } from '@draflow/core';
import { evaluateFilter, isFilterOperator, pairing } from './helpers.js';

// Port indices are persisted in connections. An unused case never shifts a later branch.
const cases = ['Case 1', 'Case 2', 'Case 3'];
const labels = [...cases, 'Fallback'];

export const switchNode: NodeType = {
  type: 'draflow.switch',
  version: 1,
  determinism: { kind: 'pure', implementationId: 'draflow/v1' },
  meta: {
    label: 'Switch', category: 'flow', icon: 'git-branch',
    description: 'Route each item to the first matching case, or to the fallback output',
  },
  ports: {
    inputs: [{ type: 'main', required: true }],
    outputs: labels.map(label => ({ type: 'main', label })),
  },
  parameters: [
    ...cases.map((label, index) => ({
      name: 'case' + (index + 1), label, type: 'filter' as const,
      default: { combinator: 'and', conditions: [] }, maxConditions: 20,
    })),
    { name: 'looseTypeValidation', label: 'Loose Type Validation', type: 'boolean', default: false },
  ],
  async execute(ctx) {
    const main = labels.map((): Item[] => []);
    await ctx.each((item, current, index) => {
      const loose = current.param('looseTypeValidation') === true;
      let slot = 0;
      for (; slot < cases.length; slot++) {
        const filter = current.param<FilterValue>('case' + (slot + 1));
        if (!filter || !Array.isArray(filter.conditions) || filter.conditions.length > 20 ||
            (filter.combinator !== undefined && filter.combinator !== 'and' && filter.combinator !== 'or') ||
            !filter.conditions.every(c => isPlainObject(c) && isFilterOperator(c.operator))) {
          throw new Error('Invalid Switch conditions for ' + cases[slot]);
        }
        const matched = filter.conditions.length > 0 && evaluateFilter(filter, loose, undefined, 2);
        ctx.recordEvidence?.('decision', { index, slot, filter, loose, matched });
        if (matched) break;
      }
      main[slot]!.push({ ...item, pairedItem: pairing(item, index) });
      ctx.hint(() => ({ code: 'switch', itemIndex: index, data: { branch: labels[slot]! },
        message: 'Item ' + (index + 1) + ' → ' + labels[slot] }));
    });
    return { main };
  },
};

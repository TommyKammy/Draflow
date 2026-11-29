import { expect, it } from 'vitest';
import { literalExpression, literalExpressionMessage } from '../src/details/fields.js';
import { translator } from '../src/locale.js';

it('suggests the full expression syntax for bare references and only the prefix for templates', () => {
  expect(literalExpression('$json.color')).toEqual({ kind: 'wrap', suggestion: '={{ $json.color }}' });
  expect(literalExpression("=$('Set').item.json.color")).toEqual({ kind: 'wrap', suggestion: "={{ $('Set').item.json.color }}" });
  expect(literalExpression('Hi {{ $json.name }}')).toEqual({ kind: 'prefix' });
  for (const fine of ['={{ $json.color }}', '=Hi {{ $json.name }}', 'green', 'Price $5', '=green', 'Hi {{ unfinished']) {
    expect(literalExpression(fine), fine).toBeUndefined();
  }
  const ja = translator('ja');
  expect(literalExpressionMessage(ja, literalExpression('$json.color')!))
    .toBe('この値は文字列のまま使われます。式として評価するには ={{ $json.color }} と書いてください。');
  expect(literalExpressionMessage(translator('en'), { kind: 'prefix' }))
    .toBe('This is used as plain text. Start with = to evaluate it as an expression.');
});

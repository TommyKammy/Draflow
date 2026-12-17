import { expect, it } from 'vitest';
import { restoreAutomationDraft } from '../src/index.js';
import { reminder } from './reminder.js';

it('restores a deep copy of the selected pins and rejects stale or missing revisions', () => {
  const first = { ...reminder().definition, revision: 1 };
  const current = { ...reminder().definition, revision: 2 };
  const history = [first, current];
  const next = { id: first.id, revision: 3 };
  const restored = restoreAutomationDraft(history, 1, next);
  expect(restored).toEqual({ ...first, revision: 3 });
  restored.wait!.recheck!.revision++;
  expect(first.wait!.recheck!.revision).toBe(1);
  expect(current.wait!.recheck!.revision).toBe(1);
  expect(() => restoreAutomationDraft(history, 1, current)).toThrow('revision_conflict');
  expect(() => restoreAutomationDraft(history, 3, next)).toThrow('unknown_revision');
  expect(() => restoreAutomationDraft(history, 1, { ...next, id: 'other' })).toThrow('revision_conflict');
  expect(() => restoreAutomationDraft([current, first], 1, current)).toThrow('revision_conflict');
  expect(() => restoreAutomationDraft([first, current, current], 1, next)).toThrow('revision_conflict');
  expect(() => restoreAutomationDraft([{ ...first, id: 'other' }, current], 2, next)).toThrow('revision_conflict');
});

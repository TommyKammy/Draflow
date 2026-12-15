import type { AutomationDefinition } from './types.js';

/** The host supplies immutable publications of one automation, oldest first. */
export function restoreAutomationDraft(
  published: readonly AutomationDefinition[], revision: number, draft: Pick<AutomationDefinition, 'id' | 'revision'>,
): AutomationDefinition {
  const current = published.at(-1);
  if (!current || current.id !== draft.id || !Number.isSafeInteger(draft.revision) ||
      current.revision + 1 !== draft.revision) throw Error('revision_conflict');
  const source = published.find(p => p.revision === revision && p.id === draft.id);
  if (!source || !Number.isSafeInteger(revision) || revision < 1 || source.schema !== 'draflow.automation' || source.schemaVersion !== 1 ||
      revision > current.revision) throw Error('unknown_revision');
  return { ...structuredClone(source), revision: draft.revision };
}

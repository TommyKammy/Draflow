import type { AutomationDefinition } from './types.js';

/** The host supplies immutable publications of one automation, oldest first. */
export function restoreAutomationDraft(
  published: readonly AutomationDefinition[], revision: number, draft: Pick<AutomationDefinition, 'id' | 'revision'>,
): AutomationDefinition {
  let latest = 0;
  let source: AutomationDefinition | undefined;
  for (const publication of published) {
    if (publication.id !== draft.id || !Number.isSafeInteger(publication.revision) || publication.revision <= latest)
      throw Error('revision_conflict');
    latest = publication.revision;
    if (latest === revision) source = publication;
  }
  if (!latest || !Number.isSafeInteger(draft.revision) || latest + 1 !== draft.revision) throw Error('revision_conflict');
  if (!source || source.schema !== 'draflow.automation' || source.schemaVersion !== 1) throw Error('unknown_revision');
  return { ...structuredClone(source), revision: draft.revision };
}

import { checkPublication, diffDefinitions, type DefinitionChange, type PublicationCheck } from '@draflow/rules/manage';
import type { DecisionIssue } from '@draflow/rules';
import type { Draft } from './draft.js';
import { own } from './simulate.js';

/**
 * What the management views need, without a DOM (R1c-05): the host's published revisions,
 * a published revision the host read, the changes between two revisions or a revision and
 * the draft, and the checks a host runs before it publishes the draft. The host publishes;
 * the designer only asks (D-R1c-5). Everything the host passes is read from descriptors, so
 * none of its accessors runs.
 */

/** One published revision, as the host lists it (the shape of Prood's revision list). */
export interface RevisionEntry {
  revision: number;
  contentDigest: string;
  publishedBy?: string;
  /** Milliseconds since the epoch. */
  publishedAt?: number;
}

/** A published revision the host read: its document and the digest it was published with. */
export interface LoadedRevision {
  definition: unknown;
  contentDigest: string;
}

/**
 * The host's revision list, in revision order. An entry without a whole revision of 1 or more
 * and a digest is left out, and so is a second entry for the same revision; `ignored` counts
 * them, so the view can say the list was not read whole.
 */
export function revisionList(value: unknown): { entries: RevisionEntry[]; ignored: number } {
  if (!Array.isArray(value)) return { entries: [], ignored: value === undefined ? 0 : 1 };
  const entries = new Map<number, RevisionEntry>();
  let ignored = 0;
  for (let index = 0; index < value.length; index++) {
    const item = own(value, String(index));
    const revision = own(item, 'revision');
    const contentDigest = own(item, 'contentDigest');
    if (typeof revision !== 'number' || !Number.isSafeInteger(revision) || revision < 1 || typeof contentDigest !== 'string' || entries.has(revision)) {
      ignored++;
      continue;
    }
    const entry: RevisionEntry = { revision, contentDigest };
    const by = own(item, 'publishedBy');
    const at = own(item, 'publishedAt');
    if (typeof by === 'string') entry.publishedBy = by;
    // Only a time a date can hold (within 8.64e15 ms of the epoch): another would not format.
    if (typeof at === 'number' && Number.isFinite(at) && Math.abs(at) <= 8.64e15) entry.publishedAt = at;
    entries.set(revision, entry);
  }
  return { entries: [...entries.values()].sort((a, b) => a.revision - b.revision), ignored };
}

/** What the host's `loadRevision` gave back, when it is a revision: `{ definition, contentDigest }`. */
export function loadedRevision(value: unknown): LoadedRevision | undefined {
  const definition = own(value, 'definition');
  const contentDigest = own(value, 'contentDigest');
  return definition !== undefined && typeof contentDigest === 'string' ? { definition, contentDigest } : undefined;
}

/** The revision a draft can be published as: one more than the highest published or drafted. */
export function nextRevision(entries: readonly RevisionEntry[], draft: Draft): number {
  const drafted = own(draft.document, 'revision');
  const latest = entries.at(-1)?.revision ?? 0;
  return Math.max(latest, typeof drafted === 'number' && Number.isSafeInteger(drafted) ? drafted : 0) + 1;
}

/** The changes from `before` to `after`, under the host's limits; the issues when either cannot be compared. */
export function changesBetween(draft: Draft, before: unknown, after: unknown): { ok: true; changes: DefinitionChange[] } | { ok: false; issues: DecisionIssue[] } {
  return diffDefinitions(before, after, draft.options.limits === undefined ? {} : { limits: draft.options.limits });
}

/**
 * The checks before publishing the draft: `checkPublication` with the latest published
 * revision (none for a first revision), the saved tests and the host's limits. Never
 * rejects: a page without WebCrypto (an insecure context) gets `undefined`.
 */
export async function checkDraft(draft: Draft, previous: LoadedRevision | undefined, tests: unknown): Promise<PublicationCheck | undefined> {
  const options = {
    ...(draft.options.limits === undefined ? {} : { limits: draft.options.limits }),
    ...(draft.options.tableLimits === undefined ? {} : { tableLimits: draft.options.tableLimits }),
  };
  const request = { candidate: draft.document, ...(previous ? { previous: previous as never } : {}), ...(tests === undefined ? {} : { tests: tests as never }) };
  try {
    return await checkPublication(request, options);
  } catch {
    return undefined;
  }
}

/** The reasons a revision number fixes: the draft reuses a published revision or goes below it. */
export function revisionFixes(check: PublicationCheck): boolean {
  return check.reasons.includes('revision_conflict') || check.reasons.includes('revision_not_newer');
}

import { checkPublication, computeContentDigest, type PublicationReason, type SavedTests } from '@draflow/rules/manage';
import type { ResolvedRuleDefinition } from '@draflow/rules';
import type { ResolvedDecisionTable } from '@draflow/rules/table';
import type { Example } from './rule-examples.js';

/**
 * The demo's host for the Rule Designer (R1c-07, D-R1c-5). It holds every definition's
 * published revisions, its draft and its saved tests: the designer saves and publishes
 * nothing. The state is kept in memory and copied to localStorage after each change, so a
 * reload reads back what was saved, as a host's own store would.
 */
export interface PublishedRevision {
  revision: number;
  contentDigest: string;
  publishedBy: string;
  publishedAt: number;
  definition: unknown;
}

export interface StoredDefinition {
  published: PublishedRevision[];
  /** The latest edit the designer reported; absent until the first edit. */
  draft?: unknown;
  tests?: unknown;
}

type State = Record<string, StoredDefinition>;

export type PublishResult = { ok: true; revision: number } | { ok: false; reasons: (PublicationReason | 'not_allowed')[] };

export class DemoRuleHost {
  readonly #key: string;
  readonly #seed: State;
  #state: State;
  #publishing: Promise<unknown> = Promise.resolve();

  private constructor(key: string, seed: State) {
    this.#key = key;
    this.#seed = seed;
    this.#state = { ...structuredClone(seed), ...read(key) };
  }

  /** Opens the host, computing the published examples' digests by the published rule. */
  static async open(key: string, examples: readonly Example[]): Promise<DemoRuleHost> {
    const seed: State = {};
    for (const example of examples) {
      const published: PublishedRevision[] = [];
      for (const entry of example.published) {
        const digest = await computeContentDigest(entry.definition);
        if (!digest.ok) throw new Error(`The example ${example.id} has no digest`);
        const { revision } = entry.definition as { revision: number };
        published.push({ revision, contentDigest: digest.contentDigest, publishedBy: entry.publishedBy, publishedAt: entry.publishedAt, definition: entry.definition });
      }
      seed[example.id] = { published, ...(example.tests !== undefined && { tests: example.tests }) };
    }
    return new DemoRuleHost(key, seed);
  }

  get(id: string): StoredDefinition | undefined {
    const stored = this.#state[id];
    return stored && structuredClone(stored);
  }

  latest(id: string): PublishedRevision | undefined {
    return this.#state[id]?.published.reduce<PublishedRevision | undefined>((top, entry) => (!top || entry.revision > top.revision ? entry : top), undefined);
  }

  saveDraft(id: string, definition: unknown) {
    const stored = this.#state[id];
    if (!stored) return;
    stored.draft = structuredClone(definition);
    this.#write();
  }

  saveTests(id: string, tests: unknown) {
    const stored = this.#state[id];
    if (!stored) return;
    stored.tests = structuredClone(tests);
    this.#write();
  }

  /**
   * Publishes a definition, checking it again here: the designer's own check is advice,
   * and the host decides (D-R2-5). Its digest is the one this check computed. Requests run
   * one at a time, so two that overlap cannot both publish against the same latest revision.
   */
  publish(id: string, definition: unknown, allowed: boolean): Promise<PublishResult> {
    // The request is what was asked at this moment, whatever the caller changes later.
    const candidate = structuredClone(definition);
    const run = this.#publishing.then(() => this.#publish(id, candidate, allowed));
    this.#publishing = run.catch(() => undefined);
    return run;
  }

  async #publish(id: string, candidate: unknown, allowed: boolean): Promise<PublishResult> {
    const stored = this.#state[id];
    if (!stored || !allowed) return { ok: false, reasons: ['not_allowed'] };
    const latest = this.latest(id);
    const previous = latest && { definition: latest.definition, contentDigest: latest.contentDigest, dependencies: [] } as ResolvedRuleDefinition | ResolvedDecisionTable;
    const check = await checkPublication({
      candidate,
      ...(previous && { previous }),
      ...(stored.tests !== undefined && { tests: stored.tests as SavedTests }),
    });
    if (!check.publishable || check.contentDigest === undefined) return { ok: false, reasons: check.reasons };
    const { revision } = candidate as { revision: number };
    stored.published.push({ revision, contentDigest: check.contentDigest, publishedBy: 'demo', publishedAt: Date.now(), definition: candidate });
    // The published revision is now the starting point. A draft edited while the check ran
    // is newer than it, and stays.
    if (JSON.stringify(stored.draft) === JSON.stringify(candidate)) delete stored.draft;
    this.#write();
    return { ok: true, revision };
  }

  /** Back to the examples as they were first published. */
  reset() {
    this.#state = structuredClone(this.#seed);
    localStorage.removeItem(this.#key);
  }

  #write() {
    localStorage.setItem(this.#key, JSON.stringify(this.#state));
  }
}

function read(key: string): State | undefined {
  try {
    const text = localStorage.getItem(key);
    const value: unknown = text === null ? undefined : JSON.parse(text);
    return typeof value === 'object' && value !== null && !Array.isArray(value) ? value as State : undefined;
  } catch {
    return undefined;
  }
}

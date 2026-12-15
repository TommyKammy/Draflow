import type { Condition, DecisionIssue, JsonValue, LeafCondition, Operator, ValueSchema } from '@draflow/rules';
import type { HitPolicy } from '@draflow/rules/table';
import { openDraft, type Draft, type DraftKind, type DraftOptions, type DraftStatus } from '../draft.js';
import { applyEdit, type Edit, type GroupKind } from '../edits.js';
import { asLeaf, defaultValue, fieldFor, fieldsOf, formatScalar, hasValue, newLeaf, operatorChoices, parseScalar, placeIssues, withField, withLineBreaks, withOperator, type Fields, type ParseFailure } from '../leaf.js';
import { defaultOutput, outputPlace, outputPlaces, partAt, schemaAt, withItemMoved, withPart } from '../output.js';
import { arrayIndex, clonePlain, formatPointer, parsePointer, readAt } from '../pointer.js';
import { canAddCase, inputOf, itemsOf, runTests, sampleFor, sampleFromInput, simulate, startValue, traceDepth, withCase, type SampleValue, type SimulationResult } from '../simulate.js';
import type { DefinitionChange, PublicationCheck, PublicationReason, SavedTestResult, SavedTests } from '@draflow/rules/manage';
import { changesBetween, checkDraft, loadedRevision, nextRevision, revisionFixes, revisionList, type LoadedRevision, type RevisionEntry } from '../manage.js';
import type { TraceEntry } from '@draflow/rules';
import { h, morph } from './dom.js';
import { GROUP_LABELS, OPERATOR_LABELS, issueMessage, resultIssueMessage, translator, type Translate } from './locale.js';
import { styles } from './styles.js';

/** How the host names an input field in the current locale. Not part of the definition. */
export interface FieldLabel {
  label: string;
  description?: string;
}
export type FieldLabels = Readonly<Record<string, FieldLabel>>;

/** `draflow-rule-change`: sent after every edit, with the whole document and the check's result. */
export interface RuleChangeDetail {
  definition: unknown;
  kind: DraftKind;
  status: DraftStatus;
  issues: DecisionIssue[];
}

/**
 * `draflow-rule-tests-change`: sent when the user saves a sample as a test case, with the whole
 * test document. Cases hold an input and what to expect, never a trace (R-12).
 */
export interface RuleTestsChangeDetail {
  tests: SavedTests;
}

/**
 * `draflow-rule-publish`: sent when the user asks to publish the draft, after the checks a
 * host runs before publishing passed here. The host publishes, and checks again (D-R1c-5).
 */
export interface RulePublishDetail {
  definition: unknown;
  /** The saved tests the check ran, as the host passed them; `undefined` when there are none. */
  tests: unknown;
  check: PublicationCheck;
}

/** Reads one published revision for the management views: `{ definition, contentDigest }`. */
export type RevisionLoader = (revision: number) => unknown;

export interface RuleDesignerElement extends HTMLElement {
  /** The definition shown. Reading returns a copy of the edited document. */
  definition: unknown;
  /** Limits the host checks definitions with. */
  options: DraftOptions;
  fieldLabels: FieldLabels;
  /** The definition's saved tests (`draflow.ruleTests`), from the host. */
  tests: unknown;
  /** The definition's published revisions: `{ revision, contentDigest, publishedBy?, publishedAt? }[]`. */
  revisions: unknown;
  /** Reads a published revision; may return a promise. */
  loadRevision: RevisionLoader | undefined;
  readonly status: DraftStatus | undefined;
  readonly issues: readonly DecisionIssue[];
}

declare global {
  interface HTMLElementEventMap {
    'draflow-rule-change': CustomEvent<RuleChangeDetail>;
    'draflow-rule-tests-change': CustomEvent<RuleTestsChangeDetail>;
    'draflow-rule-publish': CustomEvent<RulePublishDetail>;
  }
  interface HTMLElementTagNameMap {
    'draflow-rule-designer': RuleDesignerElement;
  }
}

function groupOf(value: unknown): { kind: GroupKind; members: unknown[] } | undefined {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return undefined;
  const keys = Object.keys(value);
  const kind = keys[0];
  if (keys.length !== 1 || (kind !== 'all' && kind !== 'any')) return undefined;
  const members = (value as Record<string, unknown>)[kind];
  return Array.isArray(members) ? { kind, members } : undefined;
}


/** The pointers of every condition under `pointer`, groups and leaves alike. */
function places(value: unknown, pointer: string, into: string[] = []): string[] {
  into.push(pointer);
  const group = groupOf(value);
  group?.members.forEach((member, index) => places(member, `${pointer}/${group.kind}/${index}`, into));
  return into;
}

function sameValue(a: unknown, b: unknown): boolean {
  if (Array.isArray(a) && Array.isArray(b)) return a.length === b.length && a.every((item, index) => Object.is(item, b[index]));
  return Object.is(a, b);
}

/** An own data property of `value`, read from its descriptor so no accessor runs. */
function own(value: unknown, key: string): unknown {
  if (typeof value !== 'object' || value === null) return undefined;
  const descriptor = Object.getOwnPropertyDescriptor(value, key);
  return descriptor && 'value' in descriptor ? descriptor.value : undefined;
}

const SOURCE_DEPTH = 64;
const SOURCE_VALUES = 10_000;

/** What `source` has walked: the objects it is inside, those it has shown, and how many values. */
interface Walk { readonly open: Set<object>; readonly shown: Set<object>; values: number }

/**
 * JSON-like text for showing a value as it is, read-only definitions included. Only own data
 * properties are read, from their descriptors: no getter or `toJSON` runs. What JSON cannot
 * hold is named in brackets. An object is written out once: a reference back to an object it
 * is inside is `[circular]`, and any later reference to one already shown is `[shared]`, so
 * shared references cannot multiply the text. Nesting past `SOURCE_DEPTH` is cut off, and so is
 * everything after the first `SOURCE_VALUES` values: the text grows with the objects there are,
 * never faster.
 */
function source(value: unknown, depth = 0, walk: Walk = { open: new Set(), shown: new Set(), values: 0 }): string {
  walk.values++;
  if (value === null || typeof value === 'boolean' || typeof value === 'string') return JSON.stringify(value);
  if (typeof value === 'number') return Number.isFinite(value) ? (Object.is(value, -0) ? '-0' : String(value)) : `[${String(value)}]`;
  if (typeof value !== 'object') return `[${typeof value}]`;
  if (walk.open.has(value)) return '[circular]';
  if (walk.shown.has(value)) return '[shared]';
  const indent = '  '.repeat(depth + 1);
  const close = '  '.repeat(depth);
  const array = Array.isArray(value);
  const prototype = Object.getPrototypeOf(value);
  if (prototype !== (array ? Array.prototype : Object.prototype) && prototype !== null) return '[object]';
  const keys = Reflect.ownKeys(value).filter((key): key is string => typeof key === 'string' && !(array && key === 'length'));
  if (keys.length === 0) return array ? '[]' : '{}';
  if (depth >= SOURCE_DEPTH) return array ? '[…]' : '{…}';
  walk.open.add(value);
  walk.shown.add(value);
  const items: string[] = [];
  for (const key of keys) {
    if (walk.values >= SOURCE_VALUES) {
      items.push(`${indent}…`);
      break;
    }
    const descriptor = Object.getOwnPropertyDescriptor(value, key)!;
    const shown = 'value' in descriptor ? source(descriptor.value, depth + 1, walk) : '[accessor]';
    items.push(array ? `${indent}${shown}` : `${indent}${JSON.stringify(key)}: ${shown}`);
  }
  walk.open.delete(value);
  return `${array ? '[' : '{'}\n${items.join(',\n')}\n${close}${array ? ']' : '}'}`;
}

/**
 * Whether a value control (`value`, or `value.N` for a list) still stands for `leaf`'s value.
 * A control that the operator's change is removing reports its text on the way out (`change`
 * fires as a focused control leaves the page); it must not overwrite the list that replaced it.
 */
const fits = (role: string, leaf: LeafCondition): boolean => (role === 'value') === (leaf.op !== 'in');

/** The rows a text value's area takes: one per line. */
const lines = (text: string): number => text.split('\n').length;

/** A control's key is `pointer#role` (`/when/all/0#value`), or `title` and `description`. */
function splitKey(key: string): [pointer: string, role: string] {
  const at = key.lastIndexOf('#');
  return at < 0 ? ['', key] : [key.slice(0, at), key.slice(at + 1)];
}

const PARSE_MESSAGES: Record<ParseFailure, string> = {
  not_a_number: 'Enter a number.',
  not_exact: 'This number is too large to keep exactly.',
  not_a_boolean: 'Enter true or false.',
};

/** Buttons of a decision table's rows and default, by role. */
const TABLE_ROLES = new Set(['addRow', 'rowUp', 'rowDown', 'rowRemove', 'addDefault', 'removeDefault']);

/** Issues that a rule's output presence fixes, shown at its output though they name the schema. */
const OUTPUT_PRESENCE = new Set(['then_without_output_schema', 'output_schema_without_then']);

const SAMPLE_STATES = { value: 'A value', null: 'null', missing: 'Not given' } as const;
const RESULT_LABELS: Record<SimulationResult['status'], string> = { matched: 'Matched', notMatched: 'Not matched', invalid: 'Invalid' };
const OUTCOME_LABELS = { true: 'True', false: 'False', skipped: 'Not evaluated', invalid: 'Invalid' } as const;
const MISMATCH_LABELS = { status: 'status', output: 'output', hit: 'hit', issueCode: 'issue code' } as const;
const PART_LABELS = {
  document: 'Document kind',
  header: 'Header',
  semantics: 'Semantics',
  hitPolicy: 'Hit policy',
  default: 'Default output',
  inputSchema: 'Input schema',
  inputField: 'Input field',
  outputSchema: 'Output schema',
  outputField: 'Output property',
  when: 'Conditions',
  then: 'Output',
  row: 'Row',
  rowCondition: 'Row condition',
  rowOutput: 'Row output',
  other: 'Other',
} as const satisfies Record<DefinitionChange['part'], string>;
const CHANGE_LABELS = { added: 'Added', removed: 'Removed', changed: 'Changed', moved: 'Moved' } as const satisfies Record<DefinitionChange['change'], string>;
const REASON_LABELS = {
  invalid_definition: 'The definition has issues.',
  id_mismatch: 'Its ID is not the ID of the published revisions.',
  already_published: 'It is the latest published revision, unchanged: there is nothing to publish.',
  revision_conflict: 'Its revision is already published with other content.',
  revision_not_newer: 'Its revision is below the latest published revision.',
  invalid_tests: 'The saved tests cannot be read.',
  tests_failed: 'A saved test failed.',
} as const satisfies Record<PublicationReason, string>;

/** A digest as a list shows it: the algorithm and the first 12 characters; the whole digest is its title. */
function shortDigest(digest: string): string {
  const [algorithm, value] = digest.includes(':') ? [digest.slice(0, digest.indexOf(':') + 1), digest.slice(digest.indexOf(':') + 1)] : ['', digest];
  return value.length > 12 ? `${algorithm}${value.slice(0, 12)}…` : digest;
}

const HIT_POLICY_LABELS: Record<HitPolicy, string> = { first: 'The first matching row', unique: 'Only one row may match' };

/** Whether `value` is of the type `schema` describes (null aside). */
function ofSchemaType(value: unknown, schema: ValueSchema): boolean {
  if (schema.type === 'object') return typeof value === 'object' && value !== null && !Array.isArray(value);
  if (schema.type === 'array') return Array.isArray(value);
  return typeof value === schema.type;
}

interface Context {
  t: Translate;
  editable: boolean;
  fields: Fields;
  placed: Map<string, DecisionIssue[]>;
  /** The ID of the row the Simulator's sample matched, if any. */
  hit?: string | undefined;
}

/** What the Simulator shows: the sample, its input and the draft's result with it. */
interface Simulation {
  sample: Map<string, SampleValue>;
  /** `undefined` while the definition has issues: it is tried once it is valid. */
  result: SimulationResult | undefined;
}

interface Member {
  group: string;
  kind: GroupKind;
  index: number;
  count: number;
}

/** Registers `<draflow-rule-designer>`. Safe to call more than once, and a no-op without custom elements. */
export function defineRuleDesigner(): void {
  if (typeof customElements === 'undefined' || customElements.get('draflow-rule-designer')) return;

  /**
   * Rendering builds the whole view from the draft and patches the shown one (`morph`).
   * Events are handled once, on the shadow root, and read the draft as it is when they
   * arrive, by the pointer in the control's key: no handler keeps a value from a render.
   */
  class RuleDesigner extends HTMLElement implements RuleDesignerElement {
    static observedAttributes = ['locale', 'theme', 'readonly'];
    #draft: Draft | undefined;
    #options: DraftOptions = {};
    #labels: FieldLabels = {};
    #root: ShadowRoot | undefined;
    /** Text typed into a value that is not a value, by control key, until the next edit. */
    #pending = new Map<string, { text: string; message: string }>();
    /**
     * Text typed into a control and not yet committed (a value commits on Enter or `change`),
     * by control key. A render for the host's labels, locale, theme or limits keeps it; an
     * edit or a newly assigned definition replaces it.
     */
    #typed = new Map<string, string>();
    /**
     * Set while a render patches the page. A focused control that the patch removes reports its
     * text on the way out (`change` fires as it leaves); it stands for a document that is no
     * longer shown, so what it reports is ignored, and no render starts inside another.
     */
    #rendering = false;
    #ids = 0;
    #idPrefix = 'rd-';
    /** The Simulator's sample, by field ID. Screen state only: never sent to the host. */
    #sample = new Map<string, SampleValue>();
    #tests: unknown;
    /** The last run of the saved tests; cleared when the definition or the tests change. */
    #report: SavedTestResult | undefined;
    /** Why the last case could not be saved: the issues of the test document it would make. */
    #saveIssues: readonly DecisionIssue[] | undefined;
    #revisions: unknown;
    #loader: RevisionLoader | undefined;
    /** Published revisions read from the host, by revision: a promise of the revision, or `undefined` when it could not be read. */
    #loaded = new Map<number, { done: boolean; revision: LoadedRevision | undefined; promise: Promise<LoadedRevision | undefined> }>();
    #workspaceView: 'edit' | 'test' = 'edit';
    /** What the diff compares: a revision number or `draft`, chosen by the user. */
    #compare: { from?: string; to?: string } = {};
    /** The last check before publishing, with the draft and tests it checked; shown only while they are current. */
    #check: { draft: Draft; tests: unknown; result: PublicationCheck | undefined; previous: number | undefined } | undefined;
    #checking: Draft | undefined;
    /** Counts the host's assignments that make revisions read before them stale. */
    #generation = 0;
    /** Counts assignments of `tests`: the same document assigned again may have been changed in place. */
    #testsGeneration = 0;

    get definition(): unknown {
      const draft = this.#draft;
      if (!draft) return undefined;
      return draft.status === 'readOnly' ? draft.document : clonePlain(draft.document);
    }
    set definition(value: unknown) {
      this.#workspaceView = 'edit';
      this.#pending.clear();
      this.#typed.clear();
      this.#report = undefined;
      this.#saveIssues = undefined;
      this.#draft = value === undefined ? undefined : openDraft(value, this.#options);
      this.#render();
    }
    get options(): DraftOptions {
      return { ...this.#options };
    }
    set options(value: DraftOptions) {
      this.#options = { ...value };
      // Saved-test results and save refusals were found under the old limits.
      this.#report = undefined;
      this.#saveIssues = undefined;
      if (this.#draft) this.#draft = openDraft(this.#draft.document, this.#options);
      this.#render();
    }
    get fieldLabels(): FieldLabels {
      return { ...this.#labels };
    }
    set fieldLabels(value: FieldLabels) {
      this.#labels = { ...value };
      this.#render();
    }
    get tests(): unknown {
      return this.#tests;
    }
    set tests(value: unknown) {
      this.#tests = value;
      this.#report = undefined;
      this.#saveIssues = undefined;
      // A check made, or in progress, with the tests as they were is dropped, even when the same
      // document is assigned again (it may have been changed in place); a new one can start.
      this.#testsGeneration++;
      this.#check = undefined;
      this.#checking = undefined;
      this.#render();
    }
    get revisions(): unknown {
      return this.#revisions;
    }
    set revisions(value: unknown) {
      this.#revisions = value;
      this.#forgetRevisions();
    }
    get loadRevision(): RevisionLoader | undefined {
      return this.#loader;
    }
    set loadRevision(value: RevisionLoader | undefined) {
      this.#loader = typeof value === 'function' ? value : undefined;
      this.#forgetRevisions();
    }
    /** Revisions read, and checks made, against what the host gave before are dropped. */
    #forgetRevisions() {
      this.#generation++;
      this.#loaded.clear();
      this.#check = undefined;
      this.#checking = undefined;
      this.#render();
    }
    get status() {
      return this.#draft?.status;
    }
    get issues() {
      return [...(this.#draft?.issues ?? [])];
    }

    connectedCallback() {
      // Replay properties assigned before the element was registered; options first, so the
      // definition opens under them.
      for (const key of ['options', 'fieldLabels', 'tests', 'revisions', 'loadRevision', 'definition'] as const) {
        if (Object.hasOwn(this, key)) {
          const value: unknown = Reflect.get(this, key);
          Reflect.deleteProperty(this, key);
          Reflect.set(this, key, value);
        }
      }
      this.#render();
    }

    attributeChangedCallback(_name: string, before: string | null, after: string | null) {
      if (before !== after) this.#render();
    }

    // Events ----------------------------------------------------------------------------

    #listen(root: ShadowRoot) {
      root.addEventListener('change', (event) => {
        if (this.#rendering) return;
        const control = event.target as HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement;
        const key = control.dataset['focus'];
        if (key !== undefined) this.#changed(key, control);
      });
      root.addEventListener('keydown', (event) => {
        const control = event.target as HTMLElement;
        const keyboard = event as KeyboardEvent;
        // Enter commits a value at once; Shift+Enter starts a new line in a text value. An
        // Enter that confirms an input method's composition is the input method's.
        const key = control.dataset['focus'];
        if (keyboard.key !== 'Enter' || keyboard.isComposing || keyboard.shiftKey || keyboard.altKey || keyboard.ctrlKey || keyboard.metaKey) return;
        if ((control instanceof HTMLInputElement || control instanceof HTMLTextAreaElement) && key !== undefined && /#(?:value(?:\.\d+)?|out|simValue)$/.test(key)) {
          event.preventDefault();
          if (key.endsWith('#out')) this.#commitOutput(key, control);
          else if (key.endsWith('#simValue')) this.#commitSample(key, control);
          else this.#commitValue(key, control);
        }
      });
      // A text value grows with its lines while it is typed or pasted into.
      root.addEventListener('input', (event) => {
        if (this.#rendering) return;
        const control = event.target;
        if (control instanceof HTMLTextAreaElement && control.classList.contains('value')) control.rows = lines(control.value);
        const key = (control as HTMLElement).dataset['focus'];
        if ((control instanceof HTMLInputElement || control instanceof HTMLTextAreaElement) && key !== undefined) {
          this.#typed.set(key, control.value);
          if (key.endsWith('#simValue') && !(event as InputEvent).isComposing) this.#commitSample(key, control, true);
        }
      });
      root.addEventListener('click', (event) => {
        const button = (event.target as Element).closest?.('button');
        const key = button?.dataset['focus'];
        if (button && !button.disabled && key !== undefined) this.#clicked(key);
      });
    }

    #at(pointer: string): unknown {
      const segments = parsePointer(pointer);
      const found = segments && this.#draft ? readAt(this.#draft.document, segments) : { found: false as const };
      return found.found ? found.value : undefined;
    }

    /** The group `pointer` is a member of, from the draft as it is now. */
    #member(pointer: string): Member | undefined {
      const segments = parsePointer(pointer);
      if (!segments || segments.length < 3) return undefined;
      const kind = segments[segments.length - 2];
      if (kind !== 'all' && kind !== 'any') return undefined;
      const group = formatPointer(segments.slice(0, -2));
      const members = groupOf(this.#at(group))?.members;
      return members ? { group, kind, index: Number(segments[segments.length - 1]), count: members.length } : undefined;
    }

    #changed(key: string, control: HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement) {
      const document_ = this.#draft?.document as Record<string, unknown> | undefined;
      if (!document_ || key === 'caseTitle') return;
      if (key === 'manage#from' || key === 'manage#to') {
        this.#compare = { ...this.#compare, [key === 'manage#from' ? 'from' : 'to']: control.value };
        return this.#render();
      }
      if (key.endsWith('#simState') || key.endsWith('#simValue')) return this.#changedSample(key, control);
      if (key === 'title' || key === 'description') {
        const current = typeof document_[key] === 'string' ? document_[key] : '';
        if (control.value === current) return void this.#typed.delete(key);
        return this.#edit([{ type: key === 'title' ? 'setTitle' : 'setDescription', value: control.value === '' ? undefined : control.value }]);
      }
      if (key === 'hitPolicy') return this.#edit([{ type: 'setHitPolicy', value: control.value as HitPolicy }]);
      const [pointer, role] = splitKey(key);
      if (role === 'out' || role === 'outNull') return this.#changedOutput(pointer, role, control);
      const fields = fieldsOf(document_);
      const value = this.#at(pointer);
      if (role === 'kind' && groupOf(value)) return this.#edit([{ type: 'setGroupKind', at: pointer, kind: control.value as GroupKind }]);
      const leaf = asLeaf(value);
      if (!leaf) return;
      if (role === 'field') return this.#edit([{ type: 'replaceCondition', at: pointer, condition: withField(leaf, control.value, fields) }]);
      if (role === 'op') return this.#edit([{ type: 'replaceCondition', at: pointer, condition: withOperator(leaf, control.value as Operator, fields) }]);
      if (role !== 'value' && !role.startsWith('value.')) return;
      if (!fits(role, leaf)) return;
      if (control instanceof HTMLSelectElement) return this.#setValue(pointer, role, leaf, control.value === 'true');
      this.#commitValue(key, control);
    }

    /** Sets a condition's value, or with role `value.N` the Nth value of its list. */
    #setValue(pointer: string, role: string, leaf: LeafCondition, value: unknown) {
      const current = 'value' in leaf ? leaf.value : undefined;
      let next: unknown = value;
      if (role !== 'value') {
        const list: unknown[] = Array.isArray(current) ? [...current] : [];
        list[Number(role.slice('value.'.length))] = value;
        next = list;
      }
      if (sameValue(next, current)) return false;
      this.#edit([{ type: 'replaceCondition', at: pointer, condition: { ...leaf, value: next } as LeafCondition }]);
      return true;
    }

    #commitValue(key: string, control: HTMLInputElement | HTMLTextAreaElement) {
      const [pointer, role] = splitKey(key);
      const leaf = asLeaf(this.#at(pointer));
      if (!leaf || !hasValue(leaf.op) || !fits(role, leaf)) return;
      const parsed = parseScalar(control.value, fieldFor(leaf, fieldsOf(this.#draft!.document)).type);
      if (!parsed.ok) {
        const t = translator(this.#locale());
        this.#pending.set(key, { text: control.value, message: t(PARSE_MESSAGES[parsed.reason]) });
        return this.#render();
      }
      // A text area holds line breaks as `\n`: the value's own breaks are put back.
      const current = 'value' in leaf ? leaf.value : undefined;
      const stored = role === 'value' ? current : Array.isArray(current) ? current[Number(role.slice('value.'.length))] : undefined;
      const value = typeof parsed.value === 'string' ? withLineBreaks(parsed.value, stored) : parsed.value;
      if (this.#setValue(pointer, role, leaf, value)) return;
      // Back to the stored value: nothing changes; show it as stored.
      this.#pending.delete(key);
      this.#typed.delete(key);
      this.#render();
    }

    #clicked(key: string) {
      const [pointer, role] = splitKey(key);
      if (pointer === 'workspace' && (role === 'edit' || role === 'test')) {
        this.#workspaceView = role;
        return this.#render(key);
      }
      if (role.startsWith('out') || role === 'removeOutput') return this.#clickedOutput(pointer, role);
      if (TABLE_ROLES.has(role)) return this.#clickedTable(pointer, role);
      if (role === 'runTests' || role === 'saveCase' || role === 'useInput') return this.#clickedTests(pointer, role);
      if (pointer === 'manage') return this.#clickedManage(role);
      const value = this.#at(pointer);
      const leaf = newLeaf(fieldsOf(this.#draft?.document));
      const group = groupOf(value);
      const current = asLeaf(value);
      if (current && (role === 'addValue' || role.startsWith('removeValue.'))) {
        const list = 'value' in current && Array.isArray(current.value) ? [...current.value] : [];
        if (role === 'addValue') {
          list.push(defaultValue(fieldFor(current, fieldsOf(this.#draft?.document))));
          return this.#edit([{ type: 'replaceCondition', at: pointer, condition: { ...current, value: list } as LeafCondition }], `${pointer}#value.${list.length - 1}`);
        }
        const index = Number(role.slice('removeValue.'.length));
        list.splice(index, 1);
        return this.#edit([{ type: 'replaceCondition', at: pointer, condition: { ...current, value: list } as LeafCondition }], [`${pointer}#removeValue.${index}`, `${pointer}#removeValue.${index - 1}`, `${pointer}#addValue`]);
      }
      if (role === 'add' && leaf) {
        // A rule's own condition that is missing or not a condition is replaced.
        if (!group && !current && !this.#member(pointer)) return this.#edit([{ type: 'replaceCondition', at: pointer, condition: leaf }], `${pointer}#field`);
        if (group) {
          const next = `${pointer}/${group.kind}/${group.members.length}`;
          return this.#edit([{ type: 'insertCondition', group: pointer, index: group.members.length, condition: leaf }], `${next}#field`);
        }
        // A rule's or row's own condition is replaced, not removed: a second condition first
        // puts the first in a group.
        return this.#edit([{ type: 'wrapCondition', at: pointer, kind: 'all' }, { type: 'insertCondition', group: pointer, index: 1, condition: leaf }], `${pointer}/all/1#field`);
      }
      if (role === 'addGroup' && leaf && group) {
        // A group inside an "all" is most useful as an "any", and the other way round.
        const inner: GroupKind = group.kind === 'all' ? 'any' : 'all';
        const condition = { [inner]: [leaf] } as unknown as Condition;
        return this.#edit([{ type: 'insertCondition', group: pointer, index: group.members.length, condition }], `${pointer}/${group.kind}/${group.members.length}#kind`);
      }
      if (role === 'ungroup' && group?.members.length === 1) {
        return this.#edit([{ type: 'unwrapCondition', at: pointer }], groupOf(group.members[0]) ? `${pointer}#kind` : `${pointer}#field`);
      }
      const member = this.#member(pointer);
      if (!member) return;
      const at = (index: number) => `${member.group}/${member.kind}/${index}`;
      const { index } = member;
      if (role === 'up' && index > 0) {
        return this.#edit([{ type: 'moveCondition', from: pointer, group: member.group, index: index - 1 }], [`${at(index - 1)}#up`, `${at(index - 1)}#down`]);
      }
      if (role === 'down' && index < member.count - 1) {
        return this.#edit([{ type: 'moveCondition', from: pointer, group: member.group, index: index + 1 }], [`${at(index + 1)}#down`, `${at(index + 1)}#up`]);
      }
      if (role === 'remove') {
        return this.#edit([{ type: 'removeCondition', at: pointer }], [`${pointer}#remove`, `${at(index - 1)}#remove`, `${member.group}#add`, `${member.group}#kind`]);
      }
    }

    // Simulator ------------------------------------------------------------------------

    /** The sample for the current input schema, from what the Simulator holds. */
    /**
     * Whether a value of the definition has text that could not be read: the draft still holds
     * the previous value, so checking or publishing it would not be what the screen shows.
     */
    #definitionHasError(): boolean {
      return [...this.#pending.keys()].some((key) => !key.startsWith('sample/'));
    }

    /** Whether a field of the sample has text that could not be read. */
    #sampleHasError(): boolean {
      return [...this.#pending.keys()].some((key) => key.startsWith('sample/'));
    }

    #currentSample(): Map<string, SampleValue> {
      return sampleFor(fieldsOf(this.#draft?.document), this.#sample);
    }

    #changedSample(key: string, control: HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement) {
      const [pointer, role] = splitKey(key);
      const id = pointer.slice('sample/'.length);
      const field = fieldsOf(this.#draft?.document)[id];
      if (!field) return;
      const sample = this.#currentSample();
      if (role === 'simState') {
        const state = control.value as SampleValue['state'];
        const current = sample.get(id);
        const value = current?.state === 'value' && typeof current.value === field.type ? current.value : startValue(field);
        sample.set(id, state === 'value' ? { state, value } : ({ state } as SampleValue));
        this.#sample = sample;
        this.#saveIssues = undefined;
        this.#pending.delete(`${pointer}#simValue`);
        this.#typed.delete(`${pointer}#simValue`);
        return this.#render();
      }
      if (control instanceof HTMLSelectElement) {
        sample.set(id, { state: 'value', value: control.value === 'true' });
        this.#sample = sample;
        this.#saveIssues = undefined;
        return this.#render();
      }
      this.#commitSample(key, control);
    }

    /** Commits the text of a sample value, as `#commitValue` does a condition's; nothing goes to the host. */
    #commitSample(key: string, control: HTMLInputElement | HTMLTextAreaElement, keepTyped = false) {
      const [pointer] = splitKey(key);
      const id = pointer.slice('sample/'.length);
      const field = fieldsOf(this.#draft?.document)[id];
      const sample = this.#currentSample();
      const current = sample.get(id);
      if (!field || current?.state !== 'value') return;
      const parsed = parseScalar(control.value, field.type);
      if (!parsed.ok) {
        const t = translator(this.#locale());
        this.#pending.set(key, { text: control.value, message: t(PARSE_MESSAGES[parsed.reason]) });
        return this.#render();
      }
      const value = typeof parsed.value === 'string' ? withLineBreaks(parsed.value, current.value) : parsed.value;
      sample.set(id, { state: 'value', value });
      this.#sample = sample;
      this.#saveIssues = undefined;
      this.#pending.delete(key);
      if (!keepTyped) this.#typed.delete(key);
      this.#render();
    }

    #clickedTests(pointer: string, role: string) {
      const draft = this.#draft;
      if (!draft || draft.status === 'readOnly') return;
      if (role === 'runTests') {
        if (this.#tests === undefined || draft.status !== 'valid') return;
        this.#report = runTests(draft, this.#tests);
        return this.#render();
      }
      if (role === 'useInput') {
        const index = arrayIndex(pointer.slice('tests/'.length));
        const cases = own(this.#tests, 'cases');
        const test = index !== undefined && Array.isArray(cases) && index < cases.length ? own(cases, String(index)) : undefined;
        const sample = sampleFromInput(fieldsOf(draft.document), own(test, 'input'));
        if (!sample) return;
        this.#sample = sample;
        this.#saveIssues = undefined;
        for (const key of [...this.#pending.keys(), ...this.#typed.keys()]) {
          if (key.startsWith('sample/')) {
            this.#pending.delete(key);
            this.#typed.delete(key);
          }
        }
        return this.#render('@sample');
      }
      if (role === 'saveCase' && draft.status === 'valid' && !this.hasAttribute('readonly') && canAddCase(this.#tests) && !this.#sampleHasError()) {
        const id = (draft.document as Record<string, unknown>)['id'];
        if (typeof id !== 'string') return;
        const input = inputOf(this.#currentSample());
        const titleControl = this.#root?.querySelector<HTMLInputElement>('[data-focus="caseTitle"]');
        const title = titleControl?.value.trim() ?? '';
        const tests = withCase(this.#tests, id, input, simulate(draft, input), title === '' ? undefined : title);
        // A document the saved tests refuse (a text over the limit, too many cases) would stop
        // every case from running, so it is not sent; the issues say why.
        const check = runTests(draft, tests);
        if (!check.ok) {
          this.#saveIssues = check.issues;
          return this.#render();
        }
        this.#saveIssues = undefined;
        this.#tests = tests;
        this.#report = undefined;
        this.#typed.delete('caseTitle');
        if (titleControl) titleControl.value = '';
        this.#render();
        this.dispatchEvent(new CustomEvent('draflow-rule-tests-change', { bubbles: true, composed: true, detail: { tests } }));
      }
    }

    // Revisions and publication ------------------------------------------------------

    /** A published revision from the host, read once per revision until the host gives new revisions. */
    #load(revision: number): Promise<LoadedRevision | undefined> {
      const known = this.#loaded.get(revision);
      if (known) return known.promise;
      const loader = this.#loader;
      const generation = this.#generation;
      const entry = { done: false, revision: undefined as LoadedRevision | undefined, promise: Promise.resolve<LoadedRevision | undefined>(undefined) };
      // The host is called after this render, never inside it.
      entry.promise = Promise.resolve()
        .then(() => (loader ? loader(revision) : undefined))
        .then(loadedRevision, () => undefined)
        .then((loaded) => {
          if (generation !== this.#generation) return undefined;
          entry.done = true;
          entry.revision = loaded;
          this.#render();
          return loaded;
        });
      this.#loaded.set(revision, entry);
      return entry.promise;
    }

    #clickedManage(role: string) {
      const draft = this.#draft;
      if (!draft || draft.status === 'readOnly') return;
      const { entries } = revisionList(this.#revisions);
      if (this.#definitionHasError()) return;
      if (role === 'check') return void this.#runCheck(draft, entries);
      const check = this.#currentCheck();
      if (this.hasAttribute('readonly') || !check?.result) return;
      if (role === 'useRevision' && revisionFixes(check.result)) {
        return this.#edit([{ type: 'setRevision', value: nextRevision(entries, draft) }], 'manage#check');
      }
      if (role === 'publish' && check.result.publishable && draft.status === 'valid') {
        const detail: RulePublishDetail = { definition: clonePlain(draft.document), tests: check.tests, check: check.result };
        this.dispatchEvent(new CustomEvent('draflow-rule-publish', { bubbles: true, composed: true, detail }));
      }
    }

    /** The last check, while the draft and the tests are the ones it checked. */
    #currentCheck() {
      const check = this.#check;
      return check && check.draft === this.#draft && check.tests === this.#tests ? check : undefined;
    }

    async #runCheck(draft: Draft, entries: RevisionEntry[]) {
      if (draft.status !== 'valid' || this.#checking === draft) return;
      const tests = this.#tests;
      const generation = this.#generation;
      const testsGeneration = this.#testsGeneration;
      this.#checking = draft;
      this.#render();
      const latest = entries.at(-1)?.revision;
      const previous = latest === undefined ? undefined : await this.#load(latest);
      const failed = latest !== undefined && previous === undefined;
      const result = failed ? undefined : await checkDraft(draft, previous, tests);
      if (generation !== this.#generation || testsGeneration !== this.#testsGeneration || this.#draft !== draft || this.#tests !== tests) {
        // Stale: dropped. A check of the same draft that is still marked as running is ended.
        if (this.#checking === draft) {
          this.#checking = undefined;
          this.#render();
        }
        return;
      }
      this.#checking = undefined;
      this.#check = { draft, tests, result, previous: latest };
      this.#render();
    }

    // Outputs and tables ---------------------------------------------------------------

    /** The output schema. A draft that can be edited has a well-formed one, or none. */
    #outputSchema(): ValueSchema | undefined {
      const schema = (this.#draft?.document as Record<string, unknown> | undefined)?.['outputSchema'];
      return typeof schema === 'object' && schema !== null ? (schema as ValueSchema) : undefined;
    }

    /** The schema of the output part at `pointer`, with where it is. */
    #outputPart(pointer: string): { root: string; path: string[]; schema: ValueSchema } | undefined {
      const place = outputPlace(pointer);
      const root = this.#outputSchema();
      const schema = place && root ? schemaAt(root, place.path) : undefined;
      return place && schema ? { ...place, schema } : undefined;
    }

    /** Sets (or with `undefined`, removes) the output part at `pointer`, as one edit of its output. */
    #setOutputPart(pointer: string, part: unknown, focus?: string | string[]): void {
      const place = outputPlace(pointer);
      if (!place || (place.path.length === 0 && part === undefined)) return;
      const value = withPart(this.#at(place.root), place.path, part) as JsonValue;
      // A table's default output is set with its default: `setDefault` also makes a missing `default`.
      const edit: Edit = place.root === '/default/then' ? { type: 'setDefault', value } : { type: 'setOutput', at: place.root, value };
      this.#edit([edit], focus);
    }

    #changedOutput(pointer: string, role: string, control: HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement) {
      const part = this.#outputPart(pointer);
      if (!part) return;
      if (role === 'outNull') {
        return this.#setOutputPart(pointer, (control as HTMLInputElement).checked ? null : defaultOutput(part.schema));
      }
      if (control instanceof HTMLSelectElement) {
        const stored = partAt(this.#at(part.root), part.path);
        const value = control.value === 'true';
        if (stored.found && stored.value === value) return;
        return this.#setOutputPart(pointer, value);
      }
      this.#commitOutput(`${pointer}#out`, control);
    }

    /** Commits the text of an output value, as `#commitValue` does a condition's. */
    #commitOutput(key: string, control: HTMLInputElement | HTMLTextAreaElement) {
      const [pointer] = splitKey(key);
      const part = this.#outputPart(pointer);
      if (!part || part.schema.type === 'object' || part.schema.type === 'array') return;
      const stored = partAt(this.#at(part.root), part.path);
      // A null value has no text control: a control leaving the page as it became null says nothing.
      if (stored.found && stored.value === null) return;
      const parsed = parseScalar(control.value, part.schema.type);
      if (!parsed.ok) {
        const t = translator(this.#locale());
        this.#pending.set(key, { text: control.value, message: t(PARSE_MESSAGES[parsed.reason]) });
        return this.#render();
      }
      const value = typeof parsed.value === 'string' ? withLineBreaks(parsed.value, stored.found ? stored.value : undefined) : parsed.value;
      if (stored.found && Object.is(stored.value, value)) {
        this.#pending.delete(key);
        this.#typed.delete(key);
        return this.#render();
      }
      this.#setOutputPart(pointer, value);
    }

    #clickedOutput(pointer: string, role: string) {
      if (role === 'removeOutput') return this.#edit([{ type: 'removeOutput' }], ['/then#outAdd', 'title']);
      const part = this.#outputPart(pointer);
      if (!part) return;
      if (role === 'outAdd' || role === 'outReset') return this.#setOutputPart(pointer, defaultOutput(part.schema), `@${pointer}`);
      if (role === 'outAddItem' && part.schema.type === 'array') {
        const found = partAt(this.#at(part.root), part.path);
        const count = found.found && Array.isArray(found.value) ? found.value.length : 0;
        return this.#setOutputPart(`${pointer}/${count}`, defaultOutput(part.schema.items), `@${pointer}/${count}`);
      }
      const segments = parsePointer(pointer)!;
      const parent = formatPointer(segments.slice(0, -1));
      const index = arrayIndex(segments.at(-1)!);
      if (role === 'outRemove') {
        // An item: the next item's remove, else the one before, else the list's add. A property: its add.
        const container = partAt(this.#at(part.root), part.path.slice(0, -1));
        const item = index !== undefined && container.found && Array.isArray(container.value);
        const focus = item ? [`${pointer}#outRemove`, `${parent}/${index - 1}#outRemove`, `${parent}#outAddItem`] : [`${pointer}#outAdd`];
        return this.#setOutputPart(pointer, undefined, focus);
      }
      if ((role === 'outUp' || role === 'outDown') && index !== undefined) {
        const to = role === 'outUp' ? index - 1 : index + 1;
        const value = withItemMoved(this.#at(part.root), part.path.slice(0, -1), index, to);
        if (value === this.#at(part.root)) return;
        const at = `${parent}/${to}`;
        const edit: Edit = part.root === '/default/then' ? { type: 'setDefault', value: value as JsonValue } : { type: 'setOutput', at: part.root, value: value as JsonValue };
        return this.#edit([edit], role === 'outUp' ? [`${at}#outUp`, `${at}#outDown`] : [`${at}#outDown`, `${at}#outUp`]);
      }
    }

    #clickedTable(pointer: string, role: string) {
      const document_ = this.#draft?.document as Record<string, unknown> | undefined;
      const rows = document_?.['rows'];
      if (!document_ || !Array.isArray(rows)) return;
      const schema = this.#outputSchema();
      if (role === 'addRow') {
        const leaf = newLeaf(fieldsOf(document_));
        if (!leaf || !schema) return;
        return this.#edit([{ type: 'insertRow', index: rows.length, when: leaf, then: defaultOutput(schema) }], `/rows/${rows.length}/when#field`);
      }
      if (role === 'addDefault' && schema) return this.#edit([{ type: 'setDefault', value: defaultOutput(schema) }], '@/default/then');
      if (role === 'removeDefault') return this.#edit([{ type: 'setDefault', value: undefined }], '/default#addDefault');
      const index = arrayIndex(parsePointer(pointer)?.[1] ?? '');
      if (index === undefined || index >= rows.length) return;
      if (role === 'rowUp' && index > 0) return this.#edit([{ type: 'moveRow', from: index, to: index - 1 }], [`/rows/${index - 1}#rowUp`, `/rows/${index - 1}#rowDown`]);
      if (role === 'rowDown' && index < rows.length - 1) return this.#edit([{ type: 'moveRow', from: index, to: index + 1 }], [`/rows/${index + 1}#rowDown`, `/rows/${index + 1}#rowUp`]);
      if (role === 'rowRemove') return this.#edit([{ type: 'removeRow', index }], [`/rows/${index}#rowRemove`, `/rows/${index - 1}#rowRemove`, '/rows#addRow']);
    }

    /**
     * Applies `edits` in turn as one change and tells the host. Focus stays on the control
     * that made the change, or moves to the first of `focus` on screen.
     */
    #edit(edits: Edit[], focus?: string | string[]) {
      let draft = this.#draft;
      if (!draft || this.hasAttribute('readonly')) return;
      const before = draft;
      for (const edit of edits) {
        const result = applyEdit(draft, edit);
        if (!result.ok) return;
        draft = result.draft;
      }
      // updateAt shares untouched rows. Only reuse them within a valid edit: host changes
      // and validation transitions can change labels, permissions or issues on any row.
      let previousRows: unknown[] | undefined;
      if (before.kind === 'decisionTable' && before.status === 'valid' && draft.status === 'valid') {
        previousRows = (before.document as { rows: unknown[] }).rows.slice();
        // An edit discards uncommitted text, even on a different row.
        for (const key of [...this.#typed.keys(), ...this.#pending.keys()]) {
          const match = /^\/rows\/(\d+)\//.exec(key);
          if (match) previousRows[Number(match[1])] = undefined;
        }
      }
      this.#draft = draft;
      this.#pending.clear();
      this.#typed.clear();
      this.#report = undefined;
      this.#saveIssues = undefined;
      this.#render(focus, previousRows);
      const detail: RuleChangeDetail = { definition: clonePlain(draft.document), kind: draft.kind, status: draft.status, issues: draft.issues.map((issue) => ({ ...issue })) };
      this.dispatchEvent(new CustomEvent('draflow-rule-change', { bubbles: true, composed: true, detail }));
    }

    // Rendering -------------------------------------------------------------------------

    #locale() {
      return this.getAttribute('locale') === 'ja' ? 'ja' : 'en';
    }

    #render(focus?: string | string[], previousRows?: unknown[]) {
      if (!this.isConnected) return;
      let root = this.#root;
      if (!root) {
        root = this.#root = this.attachShadow({ mode: 'open' });
        root.append(h('style', {}, styles));
        this.#listen(root);
      }
      const locale = this.#locale();
      const theme = this.getAttribute('theme');
      const t = translator(locale);
      this.#ids = 0;
      const next = h('div', { part: 'designer', class: 'designer', lang: locale, 'data-theme': theme === 'light' || theme === 'dark' ? theme : 'auto' });
      if (this.#draft) next.append(...this.#content(this.#draft, t, previousRows).filter((node): node is Node => node !== false));
      // What is typed and not yet committed stays as typed.
      if (this.#typed.size) {
        for (const control of next.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>('input[data-focus], textarea[data-focus]')) {
          const typed = this.#typed.get(control.dataset['focus']!);
          if (typed === undefined) continue;
          control.value = typed;
          if (control instanceof HTMLTextAreaElement && control.classList.contains('value')) control.rows = lines(typed);
        }
      }
      const shown = root.querySelector('.designer');
      this.#rendering = true;
      try {
        if (shown) morph(shown, next);
        else root.append(next);
      } finally {
        this.#rendering = false;
      }
      if (focus !== undefined) this.#focus(focus);
    }

    /** Focuses the first of `keys` on screen. `@pointer` names the first control inside what `pointer` shows. */
    #focus(keys: string | string[]) {
      const controls = [...this.#root!.querySelectorAll<HTMLElement>('[data-focus]')];
      for (const key of [keys].flat()) {
        if (key.startsWith('@')) {
          const place = [...this.#root!.querySelectorAll<HTMLElement>('[data-pointer]')].find((element) => element.dataset['pointer'] === key.slice(1));
          const control = place && [...place.querySelectorAll<HTMLElement>('[data-focus]')].find((element) => !(element as HTMLButtonElement).disabled);
          if (control) return control.focus();
          continue;
        }
        const control = controls.find((element) => element.dataset['focus'] === key && !(element as HTMLButtonElement).disabled);
        if (control) return control.focus();
      }
    }

    #id() {
      return this.#idPrefix + ++this.#ids;
    }

    #content(draft: Draft, t: Translate, previousRows?: unknown[]): Array<Node | false> {
      const document_ = draft.document as Record<string, unknown>;
      // Read-only documents may hold accessors: the header reads own data properties only.
      const title = own(document_, 'title');
      const id = own(document_, 'id');
      const name = typeof title === 'string' && title !== '' ? title : typeof id === 'string' ? id : t('Rule designer');
      const count = draft.issues.length;
      const status = draft.status === 'readOnly' ? t('Read only') : count === 0 ? t('No issues') : count === 1 ? t('1 issue') : t('{n} issues', { n: count });
      const header = h('header', { part: 'header' }, h('h2', { part: 'title' }, name), h('p', { part: 'status', role: 'status', 'data-status': draft.status }, status));
      if (draft.status === 'readOnly' || draft.kind === 'unknown') {
        const notice = 'This definition has content this version cannot read. It is shown as it is and cannot be edited.';
        return [header, h('p', { class: 'notice' }, t(notice)), this.#issueList(draft.issues, t), h('pre', { part: 'source' }, source(draft.document))];
      }
      const editable = !this.hasAttribute('readonly');
      const fields = fieldsOf(document_);
      const sample = this.#currentSample();
      const result = draft.status === 'valid' ? simulate(draft, inputOf(sample)) : undefined;
      const simulation: Simulation = { sample, result };
      const hit = result?.status === 'matched' && 'hit' in result && result.hit.kind === 'row' ? result.hit.id : undefined;
      // A rule's output presence issues name the schema, but adding or removing the output fixes them.
      const issues = draft.issues.map((issue) => (OUTPUT_PRESENCE.has(issue.reason) ? { ...issue, path: '/then' } : issue));
      const workspace = (context: Context, ...controls: Array<Node | false>) => [
        header,
        h('div', { class: 'view-switch' },
          ...(['edit', 'test'] as const).map(view => h('button', {
            type: 'button', 'data-focus': 'workspace#' + view, 'aria-pressed': String(this.#workspaceView === view),
          }, t(view === 'edit' ? 'Edit definition' : 'Try a sample')))),
        h('div', { class: 'rule-workspace', 'data-view': this.#workspaceView },
          h('div', { class: 'definition-pane' }, ...controls), this.#simulator(draft, simulation, context)),
        this.#manage(draft, context),
      ];
      if (draft.kind === 'rule') {
        const when = document_['when'];
        const context: Context = { t, editable, fields, placed: placeIssues(issues, [...places(when, '/when'), ...outputPlaces(document_['then'], '/then')]) };
        return workspace(context,
          this.#details(document_, context),
          this.#rest(context),
          h('section', { part: 'conditions', 'aria-label': t('Conditions'), 'data-pointer': '/when' }, h('h3', {}, t('When')), this.#condition('/when', when, context, undefined, '')),
          h('section', { part: 'output', 'aria-label': t('Then'), 'data-slot': 'then' }, h('h3', {}, t('Then')), ...this.#outputRoot('/then', document_['then'], context, t('Output'))),
        );
      }
      const rows = Array.isArray(document_['rows']) ? (document_['rows'] as Record<string, unknown>[]) : [];
      const fallback = document_['default'] as Record<string, unknown> | undefined;
      const at = ['/rows', '/default'];
      rows.forEach((row, index) => at.push(`/rows/${index}`, ...places(row['when'], `/rows/${index}/when`), ...outputPlaces(row['then'], `/rows/${index}/then`)));
      if (fallback) at.push(...outputPlaces(fallback['then'], '/default/then'));
      const context: Context = { t, editable, fields, placed: placeIssues(issues, at), hit };
      return workspace(context,
        this.#details(document_, context),
        this.#hitPolicy(document_, context),
        this.#rest(context),
        this.#rows(rows, context, previousRows),
        this.#default(fallback, context),
      );
    }

    /** Issues that belong to no part on screen, listed above the parts. */
    #rest({ t, placed }: Context): HTMLElement | false {
      const rest = placed.get('') ?? [];
      return rest.length > 0 && h('section', { 'aria-label': t('Issues outside the conditions'), 'data-pointer': '' }, h('h3', {}, t('Issues outside the conditions')), this.#issueList(rest, t));
    }

    #hitPolicy(document_: Record<string, unknown>, { t, editable }: Context): HTMLElement {
      const select = h(
        'select',
        { part: 'control', 'data-focus': 'hitPolicy', disabled: !editable },
        ...(['first', 'unique'] as const).map((policy) => h('option', { value: policy, selected: document_['hitPolicy'] === policy }, t(HIT_POLICY_LABELS[policy]))),
      );
      select.value = String(document_['hitPolicy']);
      return h('div', { class: 'details', 'data-slot': 'hit-policy' }, h('label', {}, t('Hit policy'), select));
    }

    #rows(rows: readonly Record<string, unknown>[], context: Context, previousRows?: unknown[]): HTMLElement {
      const { t, editable, fields } = context;
      const issues = context.placed.get('/rows');
      const shown = previousRows?.length === rows.length ? this.#root?.querySelector('ol.rows')?.children : undefined;
      const items = rows.map((row, index) => {
        const section = shown?.[index]?.firstElementChild;
        if (section && previousRows?.[index] === row && section.hasAttribute('data-hit') === (context.hit === row['id'])) {
          return h('li', { 'data-retain': true });
        }
        // A row can gain or lose controls without renumbering aria-describedby IDs in
        // retained rows, the default output or the simulator.
        const outer = this.#ids;
        this.#idPrefix = `rd-row-${index}-`;
        this.#ids = 0;
        const item = h('li', {}, this.#row(row, index, rows.length, context));
        this.#idPrefix = 'rd-';
        this.#ids = outer;
        return item;
      });
      return h(
        'section',
        { part: 'rows', 'aria-label': t('Rows'), 'data-pointer': '/rows' },
        h('h3', {}, t('Rows')),
        this.#issueList(issues, t),
        rows.length > 0 && h('ol', { class: 'rows', 'data-slot': 'rows' }, ...items),
        editable && h('div', { class: 'actions', 'data-slot': 'actions' }, this.#button(t, 'Add row', '/rows#addRow', { disabled: Object.keys(fields).length === 0, add: true })),
      );
    }

    #row(row: Record<string, unknown>, index: number, count: number, context: Context): HTMLElement {
      const { t, editable } = context;
      const pointer = `/rows/${index}`;
      const name = t('Row {n}', { n: index + 1 });
      const id = typeof row['id'] === 'string' ? row['id'] : '';
      const hit = id !== '' && context.hit === id;
      return h(
        'section',
        { part: 'row', 'aria-label': name, 'data-pointer': pointer, 'data-hit': hit ? 'true' : undefined },
        h(
          'div',
          { class: 'row-header' },
          h('h4', {}, name),
          h('span', { class: 'row-id', title: t('Row ID') }, id),
          hit && h('span', { class: 'hit-badge' }, t('Matched by the sample')),
          editable &&
            h(
              'div',
              { class: 'actions', 'data-slot': 'actions' },
              this.#button(t, 'Move up', `${pointer}#rowUp`, { disabled: index === 0, name: t('Move row {n} up', { n: index + 1 }) }),
              this.#button(t, 'Move down', `${pointer}#rowDown`, { disabled: index === count - 1, name: t('Move row {n} down', { n: index + 1 }) }),
              this.#button(t, 'Remove', `${pointer}#rowRemove`, { name: t('Remove row {n}', { n: index + 1 }) }),
            ),
        ),
        this.#issueList(context.placed.get(pointer), t),
        h('h5', {}, t('When')),
        this.#condition(`${pointer}/when`, row['when'], context, undefined, ''),
        h('h5', {}, t('Then')),
        h('div', { 'data-slot': 'then' }, ...this.#outputRoot(`${pointer}/then`, row['then'], context, t('Output'))),
      );
    }

    #default(fallback: Record<string, unknown> | undefined, context: Context): HTMLElement {
      const { t, editable } = context;
      const body = fallback
        ? [
            ...this.#outputRoot('/default/then', fallback['then'], context, t('Default output')),
            editable && h('div', { class: 'actions', 'data-slot': 'actions' }, this.#button(t, 'Remove default output', '/default#removeDefault')),
          ]
        : [
            h('p', { class: 'empty' }, t('No default output: when no row matches, the result is “not matched”.')),
            editable && h('div', { class: 'actions', 'data-slot': 'actions' }, this.#button(t, 'Add default output', '/default#addDefault', { add: true })),
          ];
      return h('section', { part: 'default', 'aria-label': t('Default output'), 'data-pointer': '/default' }, h('h3', {}, t('Default output')), this.#issueList(context.placed.get('/default'), t), ...body);
    }

    /**
     * The Simulator: a sample input made from the input schema, the draft's result with it and
     * the trace of every condition with the value it read, and the saved tests. The sample and
     * the trace stay on screen; only a case the user saves goes to the host (R-12).
     */
    #simulator(draft: Draft, { sample, result }: Simulation, context: Context): HTMLElement {
      const { t, editable, fields } = context;
      const label = (id: string) => this.#labels[id]?.label ?? id;
      const fieldsView = [...sample].map(([id, value]) => {
        const field = fields[id]!;
        const pointer = `sample/${id}`;
        const state = h(
          'select',
          { part: 'control', 'data-focus': `${pointer}#simState`, 'aria-label': t('How {name} is given', { name: label(id) }) },
          ...(['value', 'null', 'missing'] as const).map((option) => h('option', { value: option, selected: value.state === option }, t(SAMPLE_STATES[option]))),
        );
        state.value = value.state;
        const key = `${pointer}#simValue`;
        const errorId = this.#id();
        const control = value.state === 'value' && this.#scalar(key, value.value, field.type, t, true, this.#pending.get(key));
        if (control) control.setAttribute('aria-describedby', errorId);
        return h(
          'div',
          { class: 'sample-field', role: 'group', 'aria-label': label(id), 'data-pointer': pointer },
          h('span', { class: 'output-label' }, label(id)),
          state,
          control && h('label', {}, t('Value'), control),
          h('span', { class: 'local-error', id: errorId, role: 'alert', 'data-slot': 'error' }, this.#pending.get(key)?.message ?? ''),
        );
      });
      return h(
        'section',
        { part: 'simulator', 'aria-label': t('Simulator'), 'data-pointer': 'simulator' },
        h('h3', {}, t('Simulator')),
        h('p', { class: 'empty' }, t('Try the definition with a sample input. The sample and its trace stay on this screen.')),
        h('fieldset', { part: 'sample', 'data-pointer': 'sample' }, h('legend', {}, t('Sample input')), fieldsView.length > 0 ? h('div', { class: 'sample-fields', 'data-slot': 'fields' }, ...fieldsView) : h('p', { class: 'empty' }, t('The input schema has no fields.'))),
        result ? this.#result(draft, result, t, label) : h('div', { part: 'result', role: 'region', 'aria-label': t('Result'), 'aria-live': 'polite', 'data-slot': 'result' }, h('p', { class: 'notice' }, t('Fix the issues in the definition to try it.'))),
        this.#savedTests(draft, t, editable, result !== undefined),
      );
    }

    /**
     * The management views: the published revisions, the changes between two of them or one
     * and the draft, and the checks before publishing. Publishing is the host's: the designer
     * sends `draflow-rule-publish` once the checks pass.
     */
    #manage(draft: Draft, context: Context): HTMLElement {
      const { t, editable } = context;
      const { entries, ignored } = revisionList(this.#revisions);
      const locale = this.#locale();
      const time = new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: 'short' });
      const latest = entries.at(-1)?.revision;
      const list =
        entries.length === 0
          ? h('p', { class: 'empty' }, t('No published revisions yet.'))
          : h(
              'table',
              { part: 'revisions' },
              h('thead', {}, h('tr', {}, ...['Revision', 'Digest', 'Published by', 'Published at'].map((name) => h('th', { scope: 'col' }, t(name))))),
              h(
                'tbody',
                {},
                ...[...entries].reverse().map((entry) =>
                  h(
                    'tr',
                    { 'data-revision': String(entry.revision) },
                    h('th', { scope: 'row' }, String(entry.revision), entry.revision === latest && h('span', { class: 'badge' }, t('Latest'))),
                    h('td', {}, h('code', { title: entry.contentDigest }, shortDigest(entry.contentDigest))),
                    h('td', {}, entry.publishedBy ?? ''),
                    h('td', {}, entry.publishedAt === undefined ? '' : time.format(entry.publishedAt)),
                  ),
                ),
              ),
            );
      return h(
        'section',
        { part: 'manage', 'aria-label': t('Revisions and publication'), 'data-pointer': 'manage' },
        h('h3', {}, t('Revisions')),
        list,
        ignored > 0 && h('p', { class: 'notice' }, t('Some entries of the revision list could not be read.')),
        entries.length > 0 && this.#diff(draft, entries, t),
        this.#publication(draft, entries, t, editable),
      );
    }

    #diff(draft: Draft, entries: RevisionEntry[], t: Translate): HTMLElement {
      const keys = [...entries.map((entry) => String(entry.revision)), 'draft'];
      const pick = (value: string | undefined, fallback: string) => (value !== undefined && keys.includes(value) ? value : fallback);
      const from = pick(this.#compare.from, String(entries.at(-1)!.revision));
      const to = pick(this.#compare.to, 'draft');
      const name = (key: string) => (key === 'draft' ? t('Draft') : t('Revision {n}', { n: key }));
      const select = (role: string, label: string, value: string) => {
        const control = h('select', { part: 'control', 'data-focus': `manage#${role}` }, ...keys.map((key) => h('option', { value: key, selected: key === value }, name(key))));
        control.value = value;
        return h('label', {}, t(label), control);
      };
      const side = (key: string): { document: unknown } | { message: string } => {
        if (key === 'draft') return { document: draft.document };
        if (!this.#loader) return { message: t('The host gives no way to read revisions.') };
        const revision = Number(key);
        const loaded = this.#loaded.get(revision);
        if (!loaded) void this.#load(revision);
        if (!loaded?.done) return { message: t('Reading revision {n}…', { n: key }) };
        return loaded.revision ? { document: loaded.revision.definition } : { message: t('Revision {n} could not be read.', { n: key }) };
      };
      const before = side(from);
      const after = side(to);
      let body: Array<Node | false>;
      if ('message' in before || 'message' in after) {
        body = [...new Set([before, after].flatMap((item) => ('message' in item ? [item.message] : [])))].map((message) => h('p', { class: 'notice' }, message));
      } else {
        const diff = changesBetween(draft, before.document, after.document);
        body = !diff.ok
          ? [this.#issueList(diff.issues, t) || false]
          : diff.changes.length === 0
            ? [h('p', { class: 'empty' }, t('No changes.'))]
            : [h('ol', { class: 'changes', 'data-slot': 'changes' }, ...diff.changes.map((change) => this.#change(change, t)))];
      }
      return h(
        'div',
        { part: 'diff', role: 'region', 'aria-label': t('Changes'), 'aria-live': 'polite', 'data-slot': 'diff' },
        h('h4', {}, t('Changes')),
        h('div', { class: 'compare', 'data-slot': 'compare' }, select('from', 'From', from), select('to', 'To', to)),
        ...body,
      );
    }

    #change(change: DefinitionChange, t: Translate): HTMLElement {
      const where = change.row !== undefined ? t('Row {id}', { id: change.row }) : change.field !== undefined ? (this.#labels[change.field]?.label ?? change.field) : change.path;
      const value = (label: string, part: unknown) => h('div', { class: 'change-value' }, h('span', { class: 'output-label' }, t(label)), h('pre', { part: 'source' }, source(part)));
      return h(
        'li',
        { 'data-part': change.part, 'data-change': change.change, 'data-path': change.path },
        h('span', { class: 'change-title' }, `${t(PART_LABELS[change.part])}: ${t(CHANGE_LABELS[change.change])}`, ' ', h('code', {}, where)),
        change.change === 'moved' && h('span', { class: 'change-move' }, t('From position {from} to {to}', { from: Number(change.before) + 1, to: Number(change.after) + 1 })),
        change.change !== 'moved' && change.before !== undefined && value('Before', change.before),
        change.change !== 'moved' && change.after !== undefined && value('After', change.after),
      );
    }

    #publication(draft: Draft, entries: RevisionEntry[], t: Translate, editable: boolean): HTMLElement {
      const check = this.#currentCheck();
      const checking = this.#checking === draft;
      const result = check?.result;
      const unread = this.#definitionHasError();
      const parts: Array<Node | false> = [];
      if (draft.status !== 'valid') parts.push(h('p', { class: 'notice' }, t('Fix the issues in the definition to check it.')));
      else if (unread) parts.push(h('p', { class: 'notice' }, t('Correct the values that could not be read to check the draft.')));
      else if (checking) parts.push(h('p', { class: 'checking', role: 'status' }, t('Checking…')));
      else if (check && !result) {
        parts.push(h('p', { class: 'notice' }, check.previous !== undefined && this.#loaded.get(check.previous)?.revision === undefined ? t('Revision {n} could not be read.', { n: check.previous }) : t('This page cannot compute digests, so the draft cannot be checked here.')));
      } else if (result) {
        const tests = result.tests;
        parts.push(
          h('p', { class: 'publication-status', 'data-publishable': String(result.publishable) }, t(result.publishable ? 'Ready to publish.' : 'Not ready to publish.')),
          result.reasons.length > 0 && h('ul', { class: 'reasons', 'data-slot': 'reasons' }, ...result.reasons.map((reason) => h('li', { 'data-reason': reason }, t(REASON_LABELS[reason])))),
          this.#issueList(result.issues, t),
          h(
            'dl',
            { class: 'facts' },
            h('dt', {}, t('Revision')),
            h('dd', {}, String(own(draft.document, 'revision'))),
            result.contentDigest !== undefined && h('dt', {}, t('Digest')),
            result.contentDigest !== undefined && h('dd', {}, h('code', {}, result.contentDigest)),
            h('dt', {}, t('Changes')),
            h(
              'dd',
              {},
              check.previous === undefined
                ? t('The first revision.')
                : result.changes === undefined
                  ? t('The changes from revision {revision} could not be computed.', { revision: check.previous })
                  : t(result.changes.length === 1 ? '1 change from revision {revision}.' : '{n} changes from revision {revision}.', { n: result.changes.length, revision: check.previous }),
            ),
            h('dt', {}, t('Saved tests')),
            h('dd', {}, !tests ? t('Not run.') : tests.passed ? t('All saved tests passed.') : t('{n} of {total} saved tests failed.', { n: tests.cases.filter((item) => !item.passed).length, total: tests.cases.length })),
          ),
        );
      } else parts.push(h('p', { class: 'empty' }, t('Check the draft before publishing it.')));
      const actions = h(
        'div',
        { class: 'actions', 'data-slot': 'actions' },
        this.#button(t, 'Check for publication', 'manage#check', { disabled: draft.status !== 'valid' || unread }),
        editable && !unread && result && revisionFixes(result) && this.#button(t, 'Use revision {n}', 'manage#useRevision', { values: { n: String(nextRevision(entries, draft)) } }),
        editable && !unread && result?.publishable && this.#button(t, 'Publish revision {n}', 'manage#publish', { values: { n: String(own(draft.document, 'revision')) } }),
      );
      return h('div', { part: 'publication', role: 'region', 'aria-label': t('Publication'), 'aria-live': 'polite', 'data-slot': 'publication' }, h('h4', {}, t('Publication')), ...parts, actions);
    }

    #result(draft: Draft, result: SimulationResult, t: Translate, label: (id: string) => string): HTMLElement {
      const rows = (draft.document as Record<string, unknown>)['rows'];
      const rowName = (id: string) => {
        const index = Array.isArray(rows) ? rows.findIndex((row) => (row as Record<string, unknown>)?.['id'] === id) : -1;
        return index < 0 ? id : `${t('Row {n}', { n: index + 1 })} (${id})`;
      };
      const parts: Array<Node | false> = [h('p', { class: 'result-status', 'data-status': result.status }, t(RESULT_LABELS[result.status]))];
      if (result.status === 'matched' && 'hit' in result) {
        parts.push(h('p', { class: 'hit' }, `${t('Hit')}: ${result.hit.kind === 'row' ? rowName(result.hit.id) : t('Default output')}`));
      }
      if (result.status === 'matched' && result.output !== undefined) parts.push(h('div', { class: 'result-output' }, h('span', { class: 'output-label' }, t('Output')), h('pre', { part: 'source' }, source(result.output))));
      if (result.status === 'invalid') {
        parts.push(
          h('ul', { part: 'issues' }, ...result.issues.map((issue) => h('li', { part: 'issue', 'data-reason': issue.reason }, issue.field !== undefined ? `${label(issue.field)}: ${resultIssueMessage(issue, t)}` : resultIssueMessage(issue, t)))),
        );
      }
      if (result.status === 'notMatched' && result.trace) {
        const conditions = 'rows' in result.trace
          ? result.trace.rows.flatMap(row => row.conditions)
          : result.trace.conditions;
        const failed = conditions.find(item => item.field !== undefined && item.result === 'false');
        if (failed?.field !== undefined) {
          const expected = own(this.#at(failed.path), 'value');
          const condition = [label(failed.field), t(OPERATOR_LABELS[failed.op] ?? failed.op), JSON.stringify(expected)].filter(Boolean).join(' ');
          parts.push(h('p', { class: 'mismatch' }, t('First unmet condition: {condition}', { condition })));
        }
      }
      const entry = (item: TraceEntry) => {
        const what = item.op === 'all' || item.op === 'any' ? t(GROUP_LABELS[item.op]) : `${item.field === undefined ? '' : label(item.field)} ${t(OPERATOR_LABELS[item.op] ?? item.op)}`;
        const read = 'value' in item ? ` (${t('read {value}', { value: item.value === null ? 'null' : JSON.stringify(item.value) })}${item.truncated ? '…' : ''})` : '';
        return h('li', { 'data-outcome': item.result, 'data-path': item.path, style: `--depth:${traceDepth(item.path)}` }, h('span', { class: 'outcome' }, t(OUTCOME_LABELS[item.result])), ` ${what}${read}`);
      };
      const trace = result.trace;
      if (trace && 'rows' in trace) {
        parts.push(
          h('h4', {}, t('Trace')),
          h('ol', { class: 'trace' }, ...trace.rows.map((row) => h('li', { 'data-outcome': row.result }, h('span', { class: 'outcome' }, t(OUTCOME_LABELS[row.result])), ` ${rowName(row.row)}`, row.conditions.length > 0 && h('ol', {}, ...row.conditions.map(entry))))),
        );
      } else if (trace && trace.conditions.length > 0) {
        parts.push(h('h4', {}, t('Trace')), h('ol', { class: 'trace' }, ...trace.conditions.map(entry)));
      }
      return h('div', { part: 'result', role: 'region', 'aria-label': t('Result'), 'aria-live': 'polite', 'data-slot': 'result' }, ...parts);
    }

    #savedTests(draft: Draft, t: Translate, editable: boolean, valid: boolean): HTMLElement {
      const tests = this.#tests;
      // A field whose text could not be read still holds its previous value: a case saved now
      // would cover an input other than the one on screen.
      const sampleError = this.#sampleHasError();
      const cases = canAddCase(tests) && tests !== undefined ? itemsOf(own(tests, 'cases') as unknown[]) : [];
      const report = this.#report;
      const results = new Map(report?.ok ? report.report.cases.map((item) => [item.case, item]) : []);
      const fields = fieldsOf(draft.document);
      const list = cases.map((test, index) => {
        const rawId = own(test, 'id');
        const rawTitle = own(test, 'title');
        const id = typeof rawId === 'string' ? rawId : '';
        const title = typeof rawTitle === 'string' && rawTitle !== '' ? rawTitle : id;
        const expected = own(own(test, 'expect'), 'status');
        const outcome = results.get(id);
        return h(
          'li',
          { 'data-case': id, 'data-passed': outcome ? String(outcome.passed) : undefined },
          h('span', { class: 'case-title' }, title),
          typeof expected === 'string' && h('span', { class: 'case-expect' }, `${t('Expects')}: ${t(RESULT_LABELS[expected as SimulationResult['status']] ?? expected)}`),
          outcome && h('span', { class: 'case-outcome' }, outcome.passed ? t('Passed') : `${t('Failed')}: ${outcome.mismatches.map((mismatch) => t(MISMATCH_LABELS[mismatch])).join(', ')}`),
          this.#button(t, 'Use input', `tests/${index}#useInput`, { disabled: sampleFromInput(fields, own(test, 'input')) === undefined, name: t('Use the input of {name}', { name: title }) }),
        );
      });
      const failure = report && !report.ok ? report.issues : undefined;
      const summary = report?.ok ? h('p', { class: 'tests-summary', 'data-passed': String(report.report.passed) }, report.report.passed ? t('All saved tests passed.') : t('{n} of {total} saved tests failed.', { n: report.report.cases.filter((item) => !item.passed).length, total: report.report.cases.length })) : false;
      const title = h('input', { part: 'control', type: 'text', 'data-focus': 'caseTitle' });
      return h(
        'section',
        { part: 'tests', 'aria-label': t('Saved tests'), 'data-pointer': 'tests' },
        h('h4', {}, t('Saved tests')),
        tests === undefined ? h('p', { class: 'empty' }, t('No saved tests yet.')) : !canAddCase(tests) && h('p', { class: 'notice' }, t('The saved tests cannot be read here.')),
        list.length > 0 && h('ol', { class: 'cases', 'data-slot': 'cases' }, ...list),
        summary,
        failure && h('ul', { part: 'issues', 'data-slot': 'issues' }, ...failure.map((issue) => h('li', { part: 'issue', 'data-reason': issue.reason, 'data-path': issue.path }, issueMessage(issue.reason, t)))),
        h(
          'div',
          { class: 'actions', 'data-slot': 'actions' },
          this.#button(t, 'Run saved tests', 'tests#runTests', { disabled: tests === undefined || !valid }),
          editable && h('label', { class: 'case-title-field' }, t('Name of the case'), title),
          editable && this.#button(t, 'Save the sample as a test case', 'tests#saveCase', { add: true, disabled: !canAddCase(tests) || !valid || sampleError }),
        ),
        editable && sampleError && h('p', { class: 'notice', 'data-slot': 'sampleError' }, t('Correct the sample input to save it as a case.')),
        editable &&
          this.#saveIssues &&
          h(
            'div',
            { class: 'save-refusal', role: 'alert', 'data-slot': 'saveIssues' },
            h('p', { class: 'local-error' }, t('The case cannot be saved:')),
            h('ul', { part: 'issues' }, ...this.#saveIssues.map((issue) => h('li', { part: 'issue', 'data-reason': issue.reason, 'data-path': issue.path }, issueMessage(issue.reason, t)))),
          ),
      );
    }

    /**
     * An output: a rule's `then`, a row's `then` or a table's `default.then`. A missing one can be
     * added; a rule's output without an output schema can only be removed.
     */
    #outputRoot(pointer: string, value: unknown, context: Context, label: string): Array<Node | false> {
      const { t, editable } = context;
      const schema = this.#outputSchema();
      const issues = context.placed.get(pointer);
      if (value === undefined) {
        return [
          h('p', { class: 'empty' }, t('No output')),
          this.#issueList(issues, t),
          editable && schema !== undefined && h('div', { class: 'actions', 'data-slot': 'actions' }, this.#button(t, 'Add output', `${pointer}#outAdd`, { add: true })),
        ];
      }
      if (schema === undefined) {
        return [
          h('pre', { part: 'source' }, source(value)),
          this.#issueList(issues, t),
          editable && h('div', { class: 'actions', 'data-slot': 'actions' }, this.#button(t, 'Remove output', `${pointer}#removeOutput`)),
        ];
      }
      return [this.#outputValue(pointer, value, schema, context, label, [])];
    }

    /**
     * One output value, by its schema: a control for a boolean, number or string; a group of
     * properties for an object (optional ones can be added and removed); a list of items for an
     * array, up to its `maxItems`. A nullable value can be set to null. A value of another type is
     * shown as it is and can be replaced. `actions` are the parent's buttons for this value.
     */
    #outputValue(pointer: string, value: unknown, schema: ValueSchema, context: Context, label: string, actions: HTMLElement[]): HTMLElement {
      const { t, editable } = context;
      const issues = context.placed.get(pointer);
      const issuesId = this.#id();
      const errorId = this.#id();
      const nullable = schema.nullable === true;
      const describe = <E extends HTMLElement>(element: E): E => {
        element.setAttribute('aria-describedby', issues?.length ? `${issuesId} ${errorId}` : errorId);
        if (issues?.some((issue) => issue.path === pointer)) element.setAttribute('aria-invalid', 'true');
        return element;
      };
      const nullBox = () => {
        const box = h('input', { part: 'control', type: 'checkbox', 'data-focus': `${pointer}#outNull`, disabled: !editable });
        box.checked = value === null;
        return h('label', { class: 'null' }, box, t('null'));
      };
      const tail = (): Array<Node | false> => {
        const message = this.#pending.get(`${pointer}#out`)?.message ?? '';
        const buttons = editable ? actions : [];
        return [
          h('span', { class: 'local-error', id: errorId, role: 'alert', 'data-slot': 'error' }, message),
          this.#issueList(issues, t, issuesId),
          buttons.length > 0 && h('div', { class: 'actions', 'data-slot': 'actions' }, ...buttons),
        ];
      };
      if (value === null && nullable) {
        return h('div', { part: 'output-value', role: 'group', 'aria-label': label, 'data-pointer': pointer }, h('span', { class: 'output-label' }, label), nullBox(), ...tail());
      }
      if (!ofSchemaType(value, schema)) {
        return h(
          'div',
          { part: 'output-value', role: 'group', 'aria-label': label, 'data-pointer': pointer },
          h('span', { class: 'output-label' }, label),
          h('pre', { part: 'source' }, source(value)),
          ...tail(),
          editable && h('div', { class: 'actions', 'data-slot': 'reset' }, this.#button(t, 'Replace with a value', `${pointer}#outReset`)),
        );
      }
      if (schema.type === 'object') {
        const object = value as Record<string, unknown>;
        const members = Object.entries(schema.fields).map(([key, property]) => {
          const child = `${pointer}/${formatPointer([key]).slice(1)}`;
          if (Object.hasOwn(object, key)) {
            const remove = property.required ? [] : [this.#button(t, 'Remove {name}', `${child}#outRemove`, { values: { name: key } })];
            return h('li', {}, this.#outputValue(child, object[key], property, context, key, remove));
          }
          return h('li', {}, h('div', { class: 'absent', 'data-pointer': child }, editable ? this.#button(t, 'Add {name}', `${child}#outAdd`, { add: true, values: { name: key } }) : h('span', { class: 'empty' }, `${key}: ${t('not set')}`)));
        });
        const legend = h('legend', {}, label, nullable && nullBox());
        return h('fieldset', { part: 'output-object', 'data-pointer': pointer }, legend, h('ol', { 'data-slot': 'members' }, ...members), ...tail());
      }
      if (schema.type === 'array') {
        const items = value as unknown[];
        const list = items.map((item, index) => {
          const child = `${pointer}/${index}`;
          const name = t('Item {n}', { n: index + 1 });
          const buttons = [
            this.#button(t, 'Move up', `${child}#outUp`, { disabled: index === 0, name: `${t('Move up')}: ${name}` }),
            this.#button(t, 'Move down', `${child}#outDown`, { disabled: index === items.length - 1, name: `${t('Move down')}: ${name}` }),
            this.#button(t, 'Remove', `${child}#outRemove`, { name: `${t('Remove')}: ${name}` }),
          ];
          return h('li', {}, this.#outputValue(child, item, schema.items, context, name, buttons));
        });
        const legend = h('legend', {}, label, nullable && nullBox());
        return h(
          'fieldset',
          { part: 'output-list', 'data-pointer': pointer },
          legend,
          list.length > 0 && h('ol', { 'data-slot': 'items' }, ...list),
          editable && h('div', { class: 'actions', 'data-slot': 'add' }, this.#button(t, 'Add item', `${pointer}#outAddItem`, { add: true, disabled: items.length >= schema.maxItems })),
          ...tail(),
        );
      }
      const key = `${pointer}#out`;
      const control = describe(this.#scalar(key, value, schema.type, t, editable, this.#pending.get(key)));
      return h('div', { part: 'output-value', 'data-pointer': pointer }, h('label', {}, label, control), nullable && nullBox(), ...tail());
    }

    #details(document_: Record<string, unknown>, { t, editable }: Context): HTMLElement {
      const text = (key: 'title' | 'description', control: HTMLInputElement | HTMLTextAreaElement) => {
        control.value = typeof document_[key] === 'string' ? (document_[key] as string) : '';
        return control;
      };
      return h(
        'div',
        { class: 'details' },
        h('label', {}, t('Title'), text('title', h('input', { part: 'control', type: 'text', 'data-focus': 'title', disabled: !editable }))),
        h('label', {}, t('Description'), text('description', h('textarea', { part: 'control', rows: '2', 'data-focus': 'description', disabled: !editable }))),
      );
    }

    /** Issue lists sit in a slot of their own, so showing or clearing one keeps its neighbours (`morph`). */
    #issueList(issues: readonly DecisionIssue[] | undefined, t: Translate, id?: string): HTMLElement | false {
      if (!issues || issues.length === 0) return false;
      return h(
        'ul',
        { part: 'issues', id, 'data-slot': 'issues' },
        ...issues.map((issue) => h('li', { part: 'issue', 'data-reason': issue.reason, 'data-path': issue.path }, issueMessage(issue.reason, t))),
      );
    }

    #condition(pointer: string, value: unknown, context: Context, member: Member | undefined, position: string): HTMLElement {
      const group = groupOf(value);
      if (group) return this.#group(pointer, group, context, member, position);
      const leaf = asLeaf(value);
      if (leaf) return this.#leaf(pointer, leaf, context, member, position);
      // Not a condition: a rule without `when` (`missing_property`), or a value of another type
      // (`invalid_type`). It is shown as it is; a member can be moved or removed, and a rule's
      // own condition is replaced by a new one on the first field.
      const { t, editable, fields } = context;
      const missing = value === undefined;
      const issues = context.placed.get(pointer);
      const actions = h('div', { class: 'actions', 'data-slot': 'actions' });
      if (editable && member) actions.append(...this.#memberActions(pointer, member, t));
      else if (editable) {
        actions.append(this.#button(t, missing ? 'Add condition' : 'Replace with a condition', `${pointer}#add`, { disabled: Object.keys(fields).length === 0, add: true }));
      }
      return h(
        'div',
        { part: 'condition', 'data-pointer': pointer },
        missing ? h('p', { class: 'empty' }, t('No condition')) : h('pre', { part: 'source' }, source(value)),
        this.#issueList(issues, t),
        actions.childElementCount > 0 && actions,
      );
    }

    #button(t: Translate, label: string, key: string, options: { disabled?: boolean; add?: boolean; name?: string; values?: Record<string, string> } = {}) {
      return h('button', { part: options.add ? 'button add-button' : 'button', type: 'button', 'data-focus': key, disabled: options.disabled, 'aria-label': options.name }, t(label, options.values));
    }

    /** Move up, move down and remove, for a member of a group. */
    #memberActions(pointer: string, { index, count }: Member, t: Translate): HTMLElement[] {
      return [
        this.#button(t, 'Move up', `${pointer}#up`, { disabled: index === 0 }),
        this.#button(t, 'Move down', `${pointer}#down`, { disabled: index === count - 1 }),
        this.#button(t, 'Remove', `${pointer}#remove`),
      ];
    }

    #group(pointer: string, group: { kind: GroupKind; members: unknown[] }, context: Context, member: Member | undefined, position: string): HTMLElement {
      const { t, editable, fields } = context;
      const issues = context.placed.get(pointer);
      const issuesId = this.#id();
      const kind = h(
        'select',
        { part: 'control', 'data-focus': `${pointer}#kind`, disabled: !editable, 'aria-describedby': issues ? issuesId : undefined },
        ...(['all', 'any'] as const).map((option) => h('option', { value: option, selected: option === group.kind }, t(GROUP_LABELS[option]))),
      );
      kind.value = group.kind;
      const count = group.members.length;
      const list = h(
        'ol',
        { 'data-slot': 'members' },
        ...group.members.map((child, index) =>
          h('li', {}, this.#condition(`${pointer}/${group.kind}/${index}`, child, context, { group: pointer, kind: group.kind, index, count }, position === '' ? `${index + 1}` : `${position}.${index + 1}`)),
        ),
      );
      const actions = h('div', { class: 'actions', 'data-slot': 'actions' });
      if (editable) {
        const none = Object.keys(fields).length === 0;
        actions.append(this.#button(t, 'Add condition', `${pointer}#add`, { disabled: none, add: true }), this.#button(t, 'Add group', `${pointer}#addGroup`, { disabled: none, add: true }));
        if (count === 1) actions.append(this.#button(t, 'Ungroup', `${pointer}#ungroup`));
        if (member) actions.append(...this.#memberActions(pointer, member, t));
      }
      return h(
        'fieldset',
        { part: 'group', 'aria-label': position === '' ? t('Conditions') : `${t('Group')} ${position}`, 'data-pointer': pointer },
        h('legend', {}, h('label', {}, t('Match'), kind)),
        count > 0 && list,
        this.#issueList(issues, t, issuesId),
        actions.childElementCount > 0 && actions,
      );
    }

    /**
     * One condition. `leaf` is what `asLeaf` makes of it: a missing or wrongly typed field or
     * operator shows as an empty choice, so an incomplete condition can be completed.
     */
    #leaf(pointer: string, leaf: LeafCondition, context: Context, member: Member | undefined, position: string): HTMLElement {
      const { t, editable, fields } = context;
      const field = fieldFor(leaf, fields);
      const issues = context.placed.get(pointer) ?? [];
      const issuesId = this.#id();
      const errorId = this.#id();
      const invalid = (suffix: string) =>
        issues.some((issue) => {
          const rest = (issue.path ?? '').slice(pointer.length);
          return rest === '' || rest === suffix || rest.startsWith(suffix + '/');
        });
      const describe = <E extends HTMLElement>(element: E, suffix: string): E => {
        element.setAttribute('aria-describedby', issues?.length ? `${issuesId} ${errorId}` : errorId);
        if (invalid(suffix)) element.setAttribute('aria-invalid', 'true');
        return element;
      };
      const pendingFor = (key: string) => this.#pending.get(key);

      const known = Object.hasOwn(fields, leaf.field);
      const fieldSelect = h(
        'select',
        { part: 'control', 'data-focus': `${pointer}#field`, disabled: !editable },
        ...Object.keys(fields).map((id) => h('option', { value: id, selected: id === leaf.field, title: id }, this.#labels[id]?.label ?? id)),
        !known && h('option', { value: leaf.field, selected: true, disabled: leaf.field === '' }, leaf.field === '' ? `(${t('no field')})` : `${leaf.field} (${t('unknown field')})`),
      );
      fieldSelect.value = leaf.field;
      const operator = h(
        'select',
        { part: 'control', 'data-focus': `${pointer}#op`, disabled: !editable },
        ...operatorChoices(leaf, fields).map((op: string) =>
          op === '' ? h('option', { value: '', selected: true, disabled: true }, `(${t('Choose an operator')})`) : h('option', { value: op, selected: op === leaf.op }, t(OPERATOR_LABELS[op] ?? op)),
        ),
      );
      operator.value = leaf.op;

      const condition = h(
        'div',
        { part: 'condition', role: 'group', 'aria-label': position === '' ? t('Condition') : `${t('Condition')} ${position}`, 'data-pointer': pointer },
        h('label', {}, t('Field'), describe(fieldSelect, '/field')),
        h('label', {}, t('Operator'), describe(operator, '/op')),
      );
      const value = 'value' in leaf ? leaf.value : undefined;
      if (leaf.op === 'in') {
        condition.append(this.#values(pointer, Array.isArray(value) ? value : [], field.type, t, editable, describe, pendingFor));
      } else if (hasValue(leaf.op)) {
        const key = `${pointer}#value`;
        condition.append(h('label', { 'data-slot': 'value' }, t('Value'), describe(this.#scalar(key, value, field.type, t, editable, pendingFor(key)), '/value')));
      }
      const message = [...this.#pending].find(([key]) => key.startsWith(`${pointer}#value`))?.[1].message ?? '';
      const actions = h('div', { class: 'actions', 'data-slot': 'actions' });
      if (editable && member) actions.append(...this.#memberActions(pointer, member, t));
      if (editable && !member) actions.append(this.#button(t, 'Add condition', `${pointer}#add`, { disabled: Object.keys(fields).length === 0, add: true }));
      if (actions.childElementCount > 0) condition.append(actions);
      condition.append(h('span', { class: 'local-error', id: errorId, role: 'alert', 'data-slot': 'error' }, message));
      const issueList = this.#issueList(issues, t, issuesId);
      if (issueList) condition.append(issueList);
      return condition;
    }

    /** One value: a choice for booleans, a text input otherwise; typed text that is no value yet is kept. */
    #scalar(key: string, value: unknown, type: 'boolean' | 'number' | 'string', t: Translate, editable: boolean, pending: { text: string } | undefined): HTMLElement {
      if (type === 'boolean') {
        const select = h(
          'select',
          { part: 'control', 'data-focus': key, disabled: !editable },
          typeof value !== 'boolean' && h('option', { value: '', selected: true, disabled: true }, formatScalar(value)),
          ...['true', 'false'].map((option) => h('option', { value: option, selected: value === (option === 'true') }, t(option))),
        );
        select.value = typeof value === 'boolean' ? String(value) : '';
        return select;
      }
      // A text input drops the line breaks of what is pasted into it, so text is edited in a text
      // area of one line that grows with its lines (Shift+Enter starts one), never changed on the
      // way into the document. A number is one line.
      const text = pending?.text ?? formatScalar(value);
      const input =
        type === 'string' || text.includes('\n')
          ? h('textarea', { part: 'control', class: 'value', 'data-focus': key, rows: String(lines(text)), disabled: !editable })
          : h('input', { part: 'control', 'data-focus': key, type: 'text', inputmode: 'decimal', disabled: !editable });
      input.value = text;
      if (pending) input.setAttribute('aria-invalid', 'true');
      return input;
    }

    /**
     * The values of an `in` condition, one input each: any string, empty or spanning lines,
     * is kept as it is when another value is edited.
     */
    #values(
      pointer: string,
      values: readonly unknown[],
      type: 'boolean' | 'number' | 'string',
      t: Translate,
      editable: boolean,
      describe: <E extends HTMLElement>(element: E, suffix: string) => E,
      pendingFor: (key: string) => { text: string } | undefined,
    ): HTMLElement {
      const items = values.map((item, index) => {
        const key = `${pointer}#value.${index}`;
        const label = t('Value {n}', { n: index + 1 });
        return h(
          'li',
          {},
          h('label', {}, label, describe(this.#scalar(key, item, type, t, editable, pendingFor(key)), `/value/${index}`)),
          editable && this.#button(t, 'Remove value', `${pointer}#removeValue.${index}`, { name: `${t('Remove value')} ${index + 1}` }),
        );
      });
      return h(
        'fieldset',
        { part: 'values', 'data-slot': 'value', 'aria-label': t('Values') },
        h('legend', {}, t('Values')),
        items.length > 0 && h('ol', { 'data-slot': 'items' }, ...items),
        editable && this.#button(t, 'Add value', `${pointer}#addValue`, { add: true }),
      );
    }
  }

  customElements.define('draflow-rule-designer', RuleDesigner);
}

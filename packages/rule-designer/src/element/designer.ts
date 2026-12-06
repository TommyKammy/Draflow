import type { Condition, DecisionIssue, LeafCondition, Operator } from '@draflow/rules';
import { openDraft, type Draft, type DraftKind, type DraftOptions, type DraftStatus } from '../draft.js';
import { applyEdit, type Edit, type GroupKind } from '../edits.js';
import { fieldFor, fieldsOf, formatScalar, hasValue, newLeaf, operatorChoices, parseScalar, parseValues, placeIssues, withField, withOperator, type Fields, type ParseFailure } from '../leaf.js';
import { clonePlain, formatPointer, parsePointer, readAt } from '../pointer.js';
import { h, morph } from './dom.js';
import { GROUP_LABELS, OPERATOR_LABELS, issueMessage, translator, type Translate } from './locale.js';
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

export interface RuleDesignerElement extends HTMLElement {
  /** The definition shown. Reading returns a copy of the edited document. */
  definition: unknown;
  /** Limits the host checks definitions with. */
  options: DraftOptions;
  fieldLabels: FieldLabels;
  readonly status: DraftStatus | undefined;
  readonly issues: readonly DecisionIssue[];
}

declare global {
  interface HTMLElementEventMap {
    'draflow-rule-change': CustomEvent<RuleChangeDetail>;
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

function isLeaf(value: unknown): value is LeafCondition {
  return typeof value === 'object' && value !== null && typeof (value as Record<string, unknown>)['field'] === 'string' && typeof (value as Record<string, unknown>)['op'] === 'string';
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

function source(value: unknown): string {
  try {
    return JSON.stringify(value, null, 2) ?? String(value);
  } catch {
    return String(value);
  }
}

/** A control's key is `pointer#role` (`/when/all/0#value`), or `title` and `description`. */
function splitKey(key: string): [pointer: string, role: string] {
  const at = key.lastIndexOf('#');
  return at < 0 ? ['', key] : [key.slice(0, at), key.slice(at + 1)];
}

const PARSE_MESSAGES: Record<ParseFailure, string> = {
  not_a_number: 'Enter a number.',
  not_exact: 'This number is too large to keep exactly.',
  not_a_boolean: 'Enter true or false, one per line.',
};

interface Context {
  t: Translate;
  editable: boolean;
  fields: Fields;
  placed: Map<string, DecisionIssue[]>;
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
    #ids = 0;

    get definition(): unknown {
      const draft = this.#draft;
      if (!draft) return undefined;
      return draft.status === 'readOnly' ? draft.document : clonePlain(draft.document);
    }
    set definition(value: unknown) {
      this.#pending.clear();
      this.#draft = value === undefined ? undefined : openDraft(value, this.#options);
      this.#render();
    }
    get options(): DraftOptions {
      return { ...this.#options };
    }
    set options(value: DraftOptions) {
      this.#options = { ...value };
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
    get status() {
      return this.#draft?.status;
    }
    get issues() {
      return [...(this.#draft?.issues ?? [])];
    }

    connectedCallback() {
      // Replay properties assigned before the element was registered; options first, so the
      // definition opens under them.
      for (const key of ['options', 'fieldLabels', 'definition'] as const) {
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
        const control = event.target as HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement;
        const key = control.dataset['focus'];
        if (key !== undefined) this.#changed(key, control);
      });
      root.addEventListener('keydown', (event) => {
        const control = event.target as HTMLElement;
        // Enter commits a single-line value at once; a textarea takes it as a new line.
        if ((event as KeyboardEvent).key === 'Enter' && control instanceof HTMLInputElement && control.dataset['focus']?.endsWith('#value')) {
          this.#commitValue(control.dataset['focus'], control);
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
      if (!document_) return;
      if (key === 'title' || key === 'description') {
        const current = typeof document_[key] === 'string' ? document_[key] : '';
        if (control.value === current) return;
        return this.#edit([{ type: key === 'title' ? 'setTitle' : 'setDescription', value: control.value === '' ? undefined : control.value }]);
      }
      const [pointer, role] = splitKey(key);
      const fields = fieldsOf(document_);
      const value = this.#at(pointer);
      if (role === 'kind' && groupOf(value)) return this.#edit([{ type: 'setGroupKind', at: pointer, kind: control.value as GroupKind }]);
      if (!isLeaf(value)) return;
      if (role === 'field') return this.#edit([{ type: 'replaceCondition', at: pointer, condition: withField(value, control.value, fields) }]);
      if (role === 'op') return this.#edit([{ type: 'replaceCondition', at: pointer, condition: withOperator(value, control.value as Operator, fields) }]);
      if (role !== 'value') return;
      if (control instanceof HTMLSelectElement) {
        return this.#edit([{ type: 'replaceCondition', at: pointer, condition: { ...value, value: control.value === 'true' } as LeafCondition }]);
      }
      this.#commitValue(key, control);
    }

    #commitValue(key: string, control: HTMLInputElement | HTMLTextAreaElement) {
      const [pointer] = splitKey(key);
      const leaf = this.#at(pointer);
      if (!isLeaf(leaf) || !('value' in leaf)) return;
      const type = fieldFor(leaf, fieldsOf(this.#draft!.document)).type;
      const parsed = leaf.op === 'in' ? parseValues(control.value, type) : parseScalar(control.value, type);
      if (!parsed.ok) {
        const t = translator(this.#locale());
        this.#pending.set(key, { text: control.value, message: t(PARSE_MESSAGES[parsed.reason]) });
        return this.#render();
      }
      if (!sameValue(parsed.value, leaf.value)) return this.#edit([{ type: 'replaceCondition', at: pointer, condition: { ...leaf, value: parsed.value } as LeafCondition }]);
      // Back to the stored value: nothing changes; show it as stored.
      this.#pending.delete(key);
      this.#render();
    }

    #clicked(key: string) {
      const [pointer, role] = splitKey(key);
      const value = this.#at(pointer);
      const leaf = newLeaf(fieldsOf(this.#draft?.document));
      const group = groupOf(value);
      if (role === 'add' && leaf) {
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

    /**
     * Applies `edits` in turn as one change and tells the host. Focus stays on the control
     * that made the change, or moves to the first of `focus` on screen.
     */
    #edit(edits: Edit[], focus?: string | string[]) {
      let draft = this.#draft;
      if (!draft || this.hasAttribute('readonly')) return;
      for (const edit of edits) {
        const result = applyEdit(draft, edit);
        if (!result.ok) return;
        draft = result.draft;
      }
      this.#draft = draft;
      this.#pending.clear();
      this.#render(focus);
      const detail: RuleChangeDetail = { definition: clonePlain(draft.document), kind: draft.kind, status: draft.status, issues: draft.issues.map((issue) => ({ ...issue })) };
      this.dispatchEvent(new CustomEvent('draflow-rule-change', { bubbles: true, composed: true, detail }));
    }

    // Rendering -------------------------------------------------------------------------

    #locale() {
      return this.getAttribute('locale') === 'ja' ? 'ja' : 'en';
    }

    #render(focus?: string | string[]) {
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
      if (this.#draft) next.append(...this.#content(this.#draft, t).filter((node): node is Node => node !== false));
      const shown = root.querySelector('.designer');
      if (shown) morph(shown, next);
      else root.append(next);
      if (focus !== undefined) this.#focus(focus);
    }

    #focus(keys: string | string[]) {
      const controls = [...this.#root!.querySelectorAll<HTMLElement>('[data-focus]')];
      for (const key of [keys].flat()) {
        const control = controls.find((element) => element.dataset['focus'] === key && !(element as HTMLButtonElement).disabled);
        if (control) return control.focus();
      }
    }

    #id() {
      return `rd-${++this.#ids}`;
    }

    #content(draft: Draft, t: Translate): Array<Node | false> {
      const document_ = draft.document as Record<string, unknown>;
      const name = typeof document_?.['title'] === 'string' && document_['title'] !== '' ? document_['title'] : typeof document_?.['id'] === 'string' ? document_['id'] : t('Rule designer');
      const count = draft.issues.length;
      const status = draft.status === 'readOnly' ? t('Read only') : count === 0 ? t('No issues') : count === 1 ? t('1 issue') : t('{n} issues', { n: count });
      const header = h('header', { part: 'header' }, h('h2', { part: 'title' }, name), h('p', { part: 'status', role: 'status', 'data-status': draft.status }, status));
      if (draft.status === 'readOnly' || draft.kind !== 'rule') {
        const notice =
          draft.status === 'readOnly'
            ? 'This definition has content this version cannot read. It is shown as it is and cannot be edited.'
            : 'Decision tables are not edited in this version yet. The definition is shown as it is.';
        return [header, h('p', { class: 'notice' }, t(notice)), this.#issueList(draft.issues, t), h('pre', { part: 'source' }, source(draft.document))];
      }
      const editable = !this.hasAttribute('readonly');
      const fields = fieldsOf(document_);
      const when = document_['when'];
      const context: Context = { t, editable, fields, placed: placeIssues(draft.issues, places(when, '/when')) };
      const rest = context.placed.get('') ?? [];
      const then = Object.hasOwn(document_, 'then')
        ? [h('p', { class: 'empty' }, t('Output editing comes with decision tables. The output is shown as it is.')), h('pre', { part: 'source' }, source(document_['then']))]
        : [h('p', { class: 'empty' }, t('No output'))];
      return [
        header,
        this.#details(document_, context),
        rest.length > 0 && h('section', { 'aria-label': t('Issues outside the conditions'), 'data-pointer': '' }, h('h3', {}, t('Issues outside the conditions')), this.#issueList(rest, t)),
        h('section', { part: 'conditions', 'aria-label': t('Conditions'), 'data-pointer': '/when' }, h('h3', {}, t('When')), this.#condition('/when', when, context, undefined, '')),
        h('section', { part: 'output', 'aria-label': t('Then') }, h('h3', {}, t('Then')), ...then),
      ];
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

    #issueList(issues: readonly DecisionIssue[] | undefined, t: Translate, id?: string): HTMLElement | false {
      if (!issues || issues.length === 0) return false;
      return h(
        'ul',
        { part: 'issues', id },
        ...issues.map((issue) => h('li', { part: 'issue', 'data-reason': issue.reason, 'data-path': issue.path }, issueMessage(issue.reason, t))),
      );
    }

    #condition(pointer: string, value: unknown, context: Context, member: Member | undefined, position: string): HTMLElement {
      const group = groupOf(value);
      if (group) return this.#group(pointer, group, context, member, position);
      if (isLeaf(value)) return this.#leaf(pointer, value, context, member, position);
      return h('pre', { part: 'source', 'data-pointer': pointer }, source(value));
    }

    #button(t: Translate, label: string, key: string, options: { disabled?: boolean; add?: boolean } = {}) {
      return h('button', { part: options.add ? 'button add-button' : 'button', type: 'button', 'data-focus': key, disabled: options.disabled }, t(label));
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
        {},
        ...group.members.map((child, index) =>
          h('li', {}, this.#condition(`${pointer}/${group.kind}/${index}`, child, context, { group: pointer, kind: group.kind, index, count }, position === '' ? `${index + 1}` : `${position}.${index + 1}`)),
        ),
      );
      const actions = h('div', { class: 'actions' });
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
      const control = <E extends HTMLElement>(element: E, suffix: string): E => {
        element.setAttribute('aria-describedby', `${issuesId} ${errorId}`);
        if (invalid(suffix)) element.setAttribute('aria-invalid', 'true');
        return element;
      };

      const known = Object.hasOwn(fields, leaf.field);
      const fieldSelect = h(
        'select',
        { part: 'control', 'data-focus': `${pointer}#field`, disabled: !editable },
        ...Object.keys(fields).map((id) => h('option', { value: id, selected: id === leaf.field, title: id }, this.#labels[id]?.label ?? id)),
        !known && h('option', { value: leaf.field, selected: true }, `${leaf.field} (${t('unknown field')})`),
      );
      fieldSelect.value = leaf.field;
      const operator = h(
        'select',
        { part: 'control', 'data-focus': `${pointer}#op`, disabled: !editable },
        ...operatorChoices(leaf, fields).map((op) => h('option', { value: op, selected: op === leaf.op }, t(OPERATOR_LABELS[op] ?? op))),
      );
      operator.value = leaf.op;

      const valueKey = `${pointer}#value`;
      const pending = this.#pending.get(valueKey);
      const condition = h(
        'div',
        { part: 'condition', role: 'group', 'aria-label': position === '' ? t('Condition') : `${t('Condition')} ${position}`, 'data-pointer': pointer },
        h('label', {}, t('Field'), control(fieldSelect, '/field')),
        h('label', {}, t('Operator'), control(operator, '/op')),
      );
      if (hasValue(leaf.op) && 'value' in leaf) {
        const value = control(this.#value(valueKey, leaf, field.type, t, editable), '/value');
        if (pending) {
          (value as HTMLInputElement).value = pending.text;
          value.setAttribute('aria-invalid', 'true');
        }
        condition.append(h('label', {}, t(leaf.op === 'in' ? 'Values' : 'Value'), value));
      }
      condition.append(h('span', { class: 'local-error', id: errorId, role: 'alert' }, pending?.message ?? ''));
      const issueList = this.#issueList(issues, t, issuesId);
      if (issueList) condition.append(issueList);
      const actions = h('div', { class: 'actions' });
      if (editable && member) actions.append(...this.#memberActions(pointer, member, t));
      if (editable && !member) actions.append(this.#button(t, 'Add condition', `${pointer}#add`, { disabled: Object.keys(fields).length === 0, add: true }));
      if (actions.childElementCount > 0) condition.append(actions);
      return condition;
    }

    #value(key: string, leaf: LeafCondition & { value: unknown }, type: 'boolean' | 'number' | 'string', t: Translate, editable: boolean): HTMLElement {
      if (type === 'boolean' && leaf.op !== 'in') {
        const select = h(
          'select',
          { part: 'control', 'data-focus': key, disabled: !editable },
          typeof leaf.value !== 'boolean' && h('option', { value: '', selected: true, disabled: true }, formatScalar(leaf.value)),
          ...['true', 'false'].map((option) => h('option', { value: option, selected: leaf.value === (option === 'true') }, t(option))),
        );
        select.value = typeof leaf.value === 'boolean' ? String(leaf.value) : '';
        return select;
      }
      if (leaf.op === 'in') {
        const area = h('textarea', { part: 'control', 'data-focus': key, rows: '3', disabled: !editable, placeholder: t('One value per line') });
        area.value = Array.isArray(leaf.value) ? leaf.value.map(formatScalar).join('\n') : '';
        return area;
      }
      const input = h('input', { part: 'control', 'data-focus': key, type: 'text', inputmode: type === 'number' ? 'decimal' : undefined, disabled: !editable });
      input.value = formatScalar(leaf.value);
      return input;
    }
  }

  customElements.define('draflow-rule-designer', RuleDesigner);
}

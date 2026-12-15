import {
  compatibleFields, createAutomationCatalog, type AutomationCatalog, type AutomationDefinition,
  type AutomationField, type AutomationCheck, type WorkflowRef,
} from '@draflow/automation';
import { parseScalar } from '@draflow/rule-designer';
import { button, el, field, pick, showIssues } from './controls.js';
import { styles } from './styles.js';

export { openAutomationHistory, type AutomationHistory } from './history.js';

type Rule = NonNullable<AutomationDefinition['condition']>;
type Wait = NonNullable<AutomationDefinition['wait']>;
type Scalar = string | number | boolean;
type Named = { id: string; label: string };
type ReferenceLabel = (kind: 'rule' | 'workflow', ref: WorkflowRef) => string;
const ids = (entries: readonly Named[]) => entries.map(({ label, id }) => ({ label, value: id }));
const keys = (fields: readonly AutomationField[]) =>
  ids(fields.filter(f => f.type === 'string' && f.required && f.choices?.length !== 0));
const units = [
  { label: '日', value: 86400000 }, { label: '時間', value: 3600000 }, { label: '分', value: 60000 },
  { label: '秒', value: 1000 }, { label: 'ミリ秒', value: 1 },
];

export interface AutomationEditorDetail {
  definition: AutomationDefinition;
  check: AutomationCheck;
}

export interface AutomationEditorElement extends HTMLElement {
  catalog: AutomationCatalog;
  definition: AutomationDefinition | undefined;
  readonly hasPendingInput: boolean;
  referenceLabel: ReferenceLabel;
}

declare global {
  interface HTMLElementTagNameMap { 'draflow-automation-editor': AutomationEditorElement }
  interface HTMLElementEventMap {
    'draflow-automation-change': CustomEvent<AutomationEditorDetail>;
    'draflow-automation-save': CustomEvent<AutomationEditorDetail>;
    'draflow-automation-publish': CustomEvent<AutomationEditorDetail>;
  }
}

/** Registration is opt-in. Importing the module in a headless host defines no elements. */
export function defineAutomationEditor(): void {
  if (typeof customElements === 'undefined' || customElements.get('draflow-automation-editor')) return;
  class Editor extends HTMLElement implements AutomationEditorElement {
    static observedAttributes = ['readonly'];
    #root = this.attachShadow({ mode: 'open' });
    #catalog = createAutomationCatalog({ events: [], operations: [] });
    #draft: AutomationDefinition | undefined;
    #label: ReferenceLabel = (_, ref) => ref.id;
    #unit = 3600000;
    #mode = new Map<string, string>();
    // Keep incomplete numbers visible through other edits; never save their previous values.
    #raw = new Map<string, string>();
    #pending = new Map<string, string>();

    connectedCallback() { this.#render(); }
    attributeChangedCallback() { this.#render(); }
    get catalog() {
      const { events, operations } = this.#catalog;
      return structuredClone({ events, operations });
    }
    set catalog(value: AutomationCatalog) {
      this.#catalog = createAutomationCatalog(value);
      this.#render();
    }
    get hasPendingInput() { return this.#pending.size > 0; }
    get definition() { return structuredClone(this.#draft); }
    set definition(value: AutomationDefinition | undefined) {
      this.#draft = structuredClone(value);
      this.#raw.clear();
      this.#pending.clear();
      this.#mode.clear();
      const ms = value?.wait?.afterMs;
      this.#unit = ms ? units.find(u => ms % u.value === 0)?.value ?? 1 : 3600000;
      this.#render();
    }
    get referenceLabel() { return this.#label; }
    set referenceLabel(fn: ReferenceLabel) { this.#label = fn; this.#render(); }

    #notify(action: 'change' | 'save' | 'publish') {
      if (!this.#draft || this.hasAttribute('readonly') || this.#pending.size) return;
      const check = this.#catalog.check(this.#draft);
      if (action === 'publish' && !check.ok) return;
      const detail: AutomationEditorDetail = { definition: structuredClone(this.#draft), check };
      this.dispatchEvent(new CustomEvent('draflow-automation-' + action, { detail, bubbles: true, composed: true }));
    }

    #changed(redraw = true) {
      if (redraw) this.#render();
      else this.#validate();
      this.#notify('change');
    }

    #number(label: string, path: string, current: number | undefined, update: (n: number) => boolean) {
      const input = el('input');
      input.inputMode = 'decimal';
      input.value = this.#raw.get(path) ?? (current === undefined ? '' : String(current));
      input.oninput = () => {
        this.#raw.set(path, input.value);
        this.#parseNumber(path, input.value, update);
        this.#changed(false);
      };
      return field(label, path, input);
    }

    #parseNumber(path: string, raw: string, update: (n: number) => boolean) {
      const result = parseScalar(raw, 'number');
      if (result.ok && typeof result.value === 'number' && update(result.value)) this.#pending.delete(path);
      else this.#pending.set(path, path === '/wait/afterMs' ? '正の整数で期間を指定してください。' : '正確に表せる数値を入力してください。');
    }

    #pin<T extends WorkflowRef>(
      label: string, path: string, kind: 'rule' | 'workflow', refs: readonly T[] | undefined, current: T | undefined,
      set: (ref: T | undefined) => void,
    ) {
      const options = refs ?? [];
      const selected = current && options.findIndex(ref => ref.id === current.id && ref.revision === current.revision
        && (kind === 'workflow' || ('contentDigest' in ref && 'contentDigest' in current && ref.contentDigest === current.contentDigest)));
      return pick(label, path, options.map((ref, i) => ({
        label: this.#label(kind, { id: ref.id, revision: ref.revision }) + ' · v' + ref.revision, value: String(i),
      })), selected === -1 ? current!.id + ' v' + current!.revision : selected?.toString(), value => {
        const chosen = value === undefined ? undefined : options[Number(value)];
        set(structuredClone(chosen));
        this.#changed();
      }, kind === 'rule' ? '条件なし' : '指定なし');
    }

    #wait(wait: Wait, fields: readonly AutomationField[], rules: readonly Rule[] | undefined) {
      const setDelay = (n: number) => {
        if (!Number.isSafeInteger(n) || n <= 0 || !Number.isSafeInteger(n * this.#unit)) return false;
        wait.afterMs = n * this.#unit;
        return true;
      };
      const delay = this.#number('待ち時間', '/wait/afterMs', wait.afterMs / this.#unit, setDelay);
      const unit = pick('単位', '/unit', units, this.#unit, next => {
        const path = '/wait/afterMs';
        const raw = this.#raw.get(path) ?? String(wait.afterMs / this.#unit);
        this.#unit = next!;
        this.#raw.set(path, raw);
        this.#parseNumber(path, raw, setDelay);
        this.#changed();
      });
      const box = el('div', 'fields',
        el('div', 'duration', delay, unit),
        pick('待機対象', '/wait/key', keys(fields), wait.key || undefined, value => {
          wait.key = value!; this.#changed();
        }),
        pick('取り消しイベント', '/wait/cancel/event', ids(this.#catalog.events), wait.cancel?.event, value => {
          if (value) wait.cancel = { event: value, key: '' };
          else delete wait.cancel;
          this.#changed();
        }, '取り消さない'),
      );
      const cancel = wait.cancel;
      if (cancel) {
        const other = this.#catalog.events.find(e => e.id === cancel.event);
        box.append(
          pick('取り消し対象', '/wait/cancel/key', keys(other?.fields ?? []), cancel.key || undefined, value => {
            cancel.key = value!; this.#changed();
          }),
          this.#pin('取り消し条件', '/wait/cancel/condition', 'rule', other?.rules, cancel.condition,
            ref => { if (ref) cancel.condition = ref; else delete cancel.condition; }),
        );
      }
      box.append(this.#pin('期限時の再判定', '/wait/recheck', 'rule', rules, wait.recheck,
        ref => { if (ref) wait.recheck = ref; else delete wait.recheck; }));
      return box;
    }

    #argument(draft: AutomationDefinition, arg: AutomationField, fields: readonly AutomationField[]) {
      const path = '/arguments/' + arg.id;
      const binding = Object.hasOwn(draft.arguments, arg.id) ? draft.arguments[arg.id] : undefined;
      const sources = compatibleFields(fields, arg);
      const mode = binding ? ('field' in binding ? 'field' : 'value') : this.#mode.get(arg.id);
      const options = [{ label: '固定値', value: 'value' }];
      if (sources.length || mode === 'field') options.push({ label: '入力項目', value: 'field' });
      const setValue = (value: Scalar, redraw = true) => {
        this.#pending.delete(path + '/value');
        this.#raw.delete(path + '/value');
        draft.arguments[arg.id] = { value };
        this.#changed(redraw);
      };
      const name = arg.label + (arg.required ? '（必須）' : '');
      const row = el('div', 'binding', pick(name, path, options, mode, value => {
        delete draft.arguments[arg.id];
        this.#raw.delete(path + '/value');
        this.#pending.delete(path + '/value');
        this.#pending.delete(path + '/field');
        if (value) this.#mode.set(arg.id, value);
        else this.#mode.delete(arg.id);
        if (value === 'value' && !arg.choices && arg.type === 'string') draft.arguments[arg.id] = { value: '' };
        else if (value) this.#pending.set(path + '/' + value, '値を指定するか、未設定に戻してください。');
        this.#changed();
      }, '未設定'));
      if (!mode) return row;
      if (mode === 'field') {
        const source = binding && 'field' in binding ? binding.field : undefined;
        row.append(pick(arg.label + 'の入力項目', path + '/field', ids(sources), source, value => {
          this.#pending.delete(path + '/field');
          draft.arguments[arg.id] = { field: value! };
          this.#changed();
        }));
        return row;
      }
      const literal = binding && 'value' in binding ? binding.value : undefined;
      const label = arg.label + 'の固定値';
      const at = path + '/value';
      const choices = arg.choices ?? (arg.type === 'boolean'
        ? [{ label: 'はい', value: true }, { label: 'いいえ', value: false }] : undefined);
      if (choices) row.append(pick(label, at, choices, literal, value => setValue(value!)));
      else if (arg.type === 'number') {
        row.append(this.#number(label, at, typeof literal === 'number' ? literal : undefined, n => {
          draft.arguments[arg.id] = { value: n };
          return true;
        }));
      } else {
        const input = el('textarea');
        input.rows = 1;
        input.value = literal === undefined ? '' : String(literal);
        input.oninput = () => setValue(input.value, false);
        row.append(field(label, at, input));
      }
      return row;
    }

    #validate() {
      if (!this.#draft || !this.isConnected) return;
      const check = this.#catalog.check(this.#draft);
      const issues = showIssues(this.#root, check.issues, this.#pending);
      const valid = check.ok && !this.#pending.size;
      const status = this.#root.querySelector<HTMLElement>('[role=status]')!;
      status.textContent = issues.join(' ') || (valid ? '入力済み' : '設定を確認してください');
      status.classList.toggle('invalid', !valid);
      this.#root.querySelector<HTMLButtonElement>('.publish')!.disabled = !valid;
      this.#root.querySelector<HTMLButtonElement>('.save')!.disabled = !!this.#pending.size;
    }

    #render() {
      if (!this.isConnected) return;
      const draft = this.#draft;
      if (!draft) { this.#root.replaceChildren(); return; }
      const focus = (this.#root.activeElement as HTMLElement | null)?.dataset.focus;
      const section = (title: string, icon: string, ...content: HTMLElement[]) => {
        const heading = el('h3', '', title);
        heading.dataset.icon = icon;
        return el('section', '', heading, ...content);
      };
      const event = this.#catalog.events.find(e => e.id === draft.event);
      const op = this.#catalog.operations.find(o => o.id === draft.operation);
      const fields = event?.fields ?? [];
      const trigger = section('開始条件', 'trigger', el('div', 'fields',
        pick('起点イベント', '/event', ids(this.#catalog.events), draft.event || undefined, value => {
          draft.event = value!; this.#changed();
        }),
        this.#pin('実行条件', '/condition', 'rule', event?.rules, draft.condition,
          ref => { if (ref) draft.condition = ref; else delete draft.condition; }),
      ));
      const timing = section('実行のタイミング', 'time',
        pick('実行時期', '/timing', [{ label: 'すぐに実行', value: false }, { label: '一定時間後に実行', value: true }],
          !!draft.wait, delayed => {
            this.#unit = 3600000;
            this.#raw.delete('/wait/afterMs');
            this.#pending.delete('/wait/afterMs');
            if (delayed) draft.wait = { afterMs: this.#unit, key: '' };
            else delete draft.wait;
            this.#changed();
          }),
      );
      if (draft.wait) timing.append(this.#wait(draft.wait, fields, event?.rules));
      const action = section('実行する操作', 'action', el('div', 'fields',
        pick('操作', '/operation', ids(this.#catalog.operations), draft.operation || undefined, value => {
          draft.operation = value!;
          draft.arguments = {};
          delete draft.workflow;
          this.#mode.clear();
          for (const map of [this.#raw, this.#pending])
            for (const key of map.keys()) if (key.startsWith('/arguments/')) map.delete(key);
          this.#changed();
        }),
      ));
      if (op?.workflows?.length || draft.workflow) action.lastElementChild!.append(
        this.#pin('ワークフロー', '/workflow', 'workflow', op?.workflows, draft.workflow,
          ref => { if (ref) draft.workflow = ref; else delete draft.workflow; }),
      );
      if (op) {
        for (const arg of op.arguments) action.append(this.#argument(draft, arg, fields));
        for (const id of Object.keys(draft.arguments)) {
          if (op.arguments.some(a => a.id === id)) continue;
          const remove = button('引数を削除', () => {
            delete draft.arguments[id];
            this.#raw.delete('/arguments/' + id + '/value');
            this.#pending.delete('/arguments/' + id + '/value');
            this.#pending.delete('/arguments/' + id + '/field');
            this.#changed();
          });
          action.append(field(id, '/arguments/' + id, remove));
        }
      }
      const save = button('下書きを保存', () => this.#notify('save'));
      save.className = 'save';
      const publish = button('公開する', () => this.#notify('publish'));
      publish.className = 'publish';
      const status = el('span', 'status');
      status.role = 'status';
      const footer = el('footer', '', status, save, publish);
      const form = el('fieldset', '', trigger, timing, action, footer);
      form.disabled = this.hasAttribute('readonly');
      this.#root.replaceChildren(el('style', '', styles), form);
      this.#validate();
      if (focus) this.#root.querySelector<HTMLElement>('[data-focus="' + CSS.escape(focus) + '"]')?.focus({ preventScroll: true });
    }
  }
  customElements.define('draflow-automation-editor', Editor);
}

export { openAutomationTrial, type TrialOptions } from './trial.js';

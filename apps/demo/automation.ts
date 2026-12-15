import type { AutomationDefinition } from '@draflow/automation';
import { defineAutomationEditor, openAutomationHistory, openAutomationTrial } from '@draflow/automation-editor';
import { publicationError } from './automation-publication.js';
import { permissions, workflow } from './automation-catalog.js';
import { pending, rules, sampleFields } from './automation-rules.js';

defineAutomationEditor();
const editor = document.querySelector('draflow-automation-editor')!;
const policy = document.querySelector<HTMLSelectElement>('#policy')!;
document.querySelector<HTMLButtonElement>('#try')!.onclick = () => openAutomationTrial(editor, {
  rules, sample: sampleFields(editor.definition?.event ?? '', policy.value),
});
const status = document.querySelector<HTMLElement>('#host-status')!;
const url = new URL(location.href);
const blank = url.searchParams.has('blank');
const id = blank ? 'custom' : 'reminder';
const storageKey = 'draflow-demo-automation-' + id;

const initial: AutomationDefinition = {
  schema: 'draflow.automation', schemaVersion: 1, id, revision: 1,
  event: '', operation: '', arguments: {},
};
if (!blank) Object.assign(initial, {
  event: 'entered', condition: pending, operation: 'notify', workflow,
  wait: { afterMs: 3600000, key: 'record', cancel: { event: 'reply', key: 'record' }, recheck: pending },
  arguments: { to: { field: 'owner' }, template: { value: 'first' } },
});
else {
  document.querySelector('h2')!.textContent = '自動化の作成';
  const link = document.querySelector<HTMLAnchorElement>('#switch')!;
  link.href = './automation.html';
  link.textContent = 'リマインダーの例を開く';
}
const names: Record<string, string> = { pending: '確認待ちが続いている', answered: '担当者からの返信', send: '案内の送信' };
editor.referenceLabel = (_, ref) => names[ref.id] ?? ref.id;
function configure() {
  editor.catalog = permissions(policy.value);
  editor.toggleAttribute('readonly', policy.value === 'readonly');
  url.searchParams.set('policy', policy.value);
  history.replaceState(null, '', url);
}
if ([...policy.options].some(o => o.value === url.searchParams.get('policy'))) policy.value = url.searchParams.get('policy')!;
policy.onchange = configure;
configure();


interface Stored {
  draft: AutomationDefinition;
  published: AutomationDefinition[];
  draftSource?: number;
  restoredFrom?: Record<number, number>;
}
let dirty = false;
let source: number | undefined;
let saved: string | null;
let edits = 0;
function read(): Stored {
  const json = localStorage.getItem(storageKey);
  return json ? JSON.parse(json) : { draft: initial, published: [] };
}
function provenance(from?: number) { return from ? ' · 復元元 v' + from : ''; }
try {
  saved = localStorage.getItem(storageKey);
  const { draft, published, draftSource, restoredFrom } = read();
  editor.definition = draft;
  source = draftSource;
  const current = published.at(-1);
  status.textContent = '下書き v' + draft.revision + provenance(source) +
    (current ? ' · 公開中 v' + current.revision + provenance(restoredFrom?.[current.revision]) : ' · 未公開');
} catch {
  status.textContent = '下書きを開けません。ブラウザーの保存設定を確認してください。';
}

document.querySelector<HTMLButtonElement>('#versions')!.onclick = () => {
  openAutomationHistory(editor, {
    dirty,
    read: () => read().published,
    restore: (draft, from) => {
      if (policy.value === 'readonly' || saved !== localStorage.getItem(storageKey)) throw Error('conflict');
      editor.definition = draft;
      source = from;
      dirty = true;
      edits++;
      status.textContent = 'v' + from + ' を下書き v' + draft.revision + ' に復元しました · 未保存';
    },
  });
};
editor.addEventListener('draflow-automation-change', () => {
  dirty = true;
  edits++;
  status.textContent = '未保存の変更があります' + provenance(source);
});

async function store(definition: AutomationDefinition, publish: boolean) {
  const permission = policy.value;
  const generation = edits;
  if (permission === 'readonly' || definition.id !== id || editor.hasPendingInput) return;
  try {
    const reason = publish && await publicationError(definition, permissions(permission), permission);
    if (reason) {
      status.textContent = '公開できません。' + reason;
      return;
    }
    // Serialize publications from same-origin tabs and recheck after async tests.
    const commit = () => {
      if (permission !== policy.value || generation !== edits || editor.hasPendingInput) {
        status.textContent = '検査中に内容が変わりました。もう一度お試しください。';
        return;
      }
      const { published, restoredFrom = {} } = read();
      if (definition.revision !== (published.at(-1)?.revision ?? 0) + 1 || saved !== localStorage.getItem(storageKey)) {
        status.textContent = '別の版または下書きが保存されました。再読み込みしてください。';
        return;
      }
      if (publish) {
        published.push(definition);
        if (source) restoredFrom[definition.revision] = source;
      }
      const draft = publish ? { ...definition, revision: definition.revision + 1 } : definition;
      const json = JSON.stringify({ draft, published, restoredFrom, draftSource: publish ? undefined : source });
      localStorage.setItem(storageKey, json);
      saved = json;
      dirty = false;
      status.textContent = (publish ? 'v' + definition.revision + ' を公開しました' : '下書き v' + draft.revision + ' を保存しました') + provenance(source);
      if (publish) { source = undefined; editor.definition = draft; edits++; }
    };
    // Draft saves finish in the click handler, including when the page immediately reloads.
    if (!publish) commit();
    else if (navigator.locks) await navigator.locks.request(storageKey, commit);
    else status.textContent = '公開には Web Locks を利用できる環境が必要です。localhost または HTTPS で開いてください。';
  } catch {
    status.textContent = '保存できません。ブラウザーの空き容量と設定を確認してください。';
  }
}
editor.addEventListener('draflow-automation-save', e => void store(e.detail.definition, false));
editor.addEventListener('draflow-automation-publish', e => void store(e.detail.definition, true));

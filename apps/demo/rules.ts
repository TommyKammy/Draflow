import '@draflow/rule-designer/define';
import { examples, fieldLabels } from './rule-examples.js';
import { DemoRuleHost } from './rule-host.js';

/**
 * The Rule Designer page (R1c-07): `<draflow-rule-designer>` on a host that keeps the
 * definitions, drafts, saved tests and published revisions (rule-host.ts). The page picks the
 * definition, locale, theme and whether the user may edit; the URL keeps those choices.
 */
const designer = document.querySelector('draflow-rule-designer')!;
const picker = document.querySelector<HTMLSelectElement>('#definition')!;
const localePicker = document.querySelector<HTMLSelectElement>('#locale')!;
const themePicker = document.querySelector<HTMLSelectElement>('#theme')!;
const readonly = document.querySelector<HTMLInputElement>('#readonly')!;
const reset = document.querySelector<HTMLButtonElement>('#reset')!;
const status = document.querySelector<HTMLParagraphElement>('#host-status')!;

const url = new URL(location.href);
const choose = (select: HTMLSelectElement, value: string | null) => {
  if (value !== null && [...select.options].some(option => option.value === value)) select.value = value;
};
for (const example of examples) picker.add(new Option(example.label, example.id));
choose(picker, url.searchParams.get('rule'));
choose(localePicker, url.searchParams.get('locale'));
choose(themePicker, url.searchParams.get('theme'));
readonly.checked = url.searchParams.has('readonly');

function remember() {
  url.searchParams.set('rule', picker.value);
  url.searchParams.set('locale', localePicker.value);
  url.searchParams.set('theme', themePicker.value);
  if (readonly.checked) url.searchParams.set('readonly', '');
  else url.searchParams.delete('readonly');
  history.replaceState(null, '', url);
}

const listed = (host: DemoRuleHost, id: string) =>
  host.get(id)?.published.map(({ revision, contentDigest, publishedBy, publishedAt }) => ({ revision, contentDigest, publishedBy, publishedAt })) ?? [];

function applyLook() {
  const locale = localePicker.value === 'en' ? 'en' : 'ja';
  designer.setAttribute('locale', locale);
  designer.setAttribute('theme', themePicker.value);
  designer.toggleAttribute('readonly', readonly.checked);
  designer.fieldLabels = fieldLabels[locale];
}

function open(host: DemoRuleHost) {
  const id = picker.value;
  const stored = host.get(id);
  if (!stored) return;
  applyLook();
  designer.tests = stored.tests;
  designer.revisions = listed(host, id);
  designer.loadRevision = (revision) => {
    const entry = host.get(id)?.published.find(item => item.revision === revision);
    return entry && { definition: entry.definition, contentDigest: entry.contentDigest };
  };
  designer.definition = stored.draft ?? host.latest(id)?.definition;
  status.textContent = designer.status === 'readOnly'
    ? 'この版では読めない定義なので、読取専用で開きました。元の文書は変えません。'
    : stored.draft === undefined ? `revision ${host.latest(id)?.revision} を開きました。` : '保存した下書きを開きました。';
}

async function start() {
  const host = await DemoRuleHost.open('draflow-demo-rules', examples);
  designer.addEventListener('draflow-rule-change', ({ detail }) => {
    // The designer sends no change for a read-only definition; the host checks again anyway.
    if (detail.status === 'readOnly' || readonly.checked) return;
    host.saveDraft(picker.value, detail.definition);
    status.textContent = detail.status === 'valid' ? '下書きを保存しました。' : `下書きを保存しました（誤り ${detail.issues.length} 件）。`;
  });
  designer.addEventListener('draflow-rule-tests-change', ({ detail }) => {
    if (readonly.checked) return;
    host.saveTests(picker.value, detail.tests);
    status.textContent = `保存テストを保存しました（${detail.tests.cases.length} 件）。`;
  });
  designer.addEventListener('draflow-rule-publish', async ({ detail }) => {
    const id = picker.value;
    const result = await host.publish(id, detail.definition, !readonly.checked);
    // Another definition opened while the host checked: the screen is that one's now.
    const elsewhere = picker.value !== id;
    const name = elsewhere ? `${id} の ` : '';
    if (!result.ok) {
      status.textContent = `${name}公開できませんでした（${result.reasons.join('、')}）。`;
      return;
    }
    if (!elsewhere) designer.revisions = listed(host, id);
    status.textContent = `${name}revision ${result.revision} を公開しました。`;
  });
  picker.onchange = () => { remember(); open(host); };
  localePicker.onchange = themePicker.onchange = readonly.onchange = () => { remember(); applyLook(); };
  reset.onclick = () => {
    host.reset();
    open(host);
    status.textContent = '初期状態に戻しました。';
  };
  remember();
  open(host);
  designer.hidden = false;
}

void start().catch((error: unknown) => {
  status.setAttribute('role', 'alert');
  status.textContent = 'ルールを読み込めませんでした。 ' + String(error);
});

import '@draflow/element/define';
import { inspectDeterminism, NodeRegistry, createNode, createConnection, createWorkflow, parseWorkflow } from '@draflow/core';
import { MemoryExecutionStore, LocalStorageWorkflowStore } from '@draflow/storage';
import { standardNodes } from '@draflow/nodes';

const editor = document.querySelector('draflow-editor')!;
const picker = document.querySelector<HTMLSelectElement>('#example')!;
const requested = new URLSearchParams(location.search).get('example');
const id = requested === 'workspace' || requested === 'mock-http' || requested === 'priority' ? requested : 'manual-set';
picker.value = id;

const mockUrl = 'https://example.test/items';

async function initialWorkflow() {
  if (id === 'workspace') return createWorkflow({ id, name: '作業用キャンバス' });
  if (id === 'mock-http') {
    const manual = createNode({ id: 'manual', type: 'draflow.manualTrigger', name: 'Manual' });
    const http = createNode({ id: 'http', type: 'draflow.httpRequest', name: 'HTTP',
      position: { x: 240, y: 0 }, parameters: { url: mockUrl } });
    return createWorkflow({ id, name: 'Manual → HTTP', nodes: [manual, http], connections: [
      createConnection({ node: manual.id, port: 'main', index: 0 }, { node: http.id, port: 'main', index: 0 }),
    ] });
  }
  const response = await fetch(id === 'priority' ? './priority.json' : './workflow.json');
  if (!response.ok) throw new Error('HTTP ' + response.status);
  return parseWorkflow(await response.json());
}

async function loadExample() {
  const storage = new LocalStorageWorkflowStore('draflow-demo');
  editor.nodeTypes = standardNodes;
  editor.ports = { storage, executions: new MemoryExecutionStore(), ...(id === 'mock-http' && {
    fetch: async (url: string) => url === mockUrl ? Response.json({ amount: 42 }) : new Response(null, { status: 404 }),
  }) };
  let original = await storage.load(id) ?? await initialWorkflow();
  const back = document.querySelector<HTMLButtonElement>('#return-original')!;
  const url = new URL(location.href);
  const copyId = url.searchParams.get('copy');
  const copy = copyId?.startsWith('workflow_') ? await storage.load(copyId) : null;
  function route(activeId?: string) {
    if (activeId) url.searchParams.set('copy', activeId);
    else url.searchParams.delete('copy');
    history.replaceState(null, '', url);
    back.hidden = !activeId;
  }
  editor.workflow = copy ?? original;
  route(copy?.id);
  editor.addEventListener('draflow-change', ({ detail }) => {
    if (detail.source === 'replay-copy') route(detail.workflow.id);
    else if (detail.workflow.id === original.id) original = detail.workflow;
  });
  back.onclick = () => {
    editor.workflow = original;
    route();
    editor.focusNode(original.nodes[0]?.id ?? '');
  };
  editor.hidden = false;
  const check = document.querySelector<HTMLButtonElement>('#check-inputs')!;
  const dialog = document.querySelector<HTMLDialogElement>('#input-check')!;
  check.disabled = false;
  check.onclick = () => {
    const workflow = editor.workflow;
    if (!workflow) return;
    const issues = inspectDeterminism(workflow, new NodeRegistry().registerAll(editor.nodeTypes));
    dialog.querySelector('p')!.textContent = issues.length
      ? `厳密な実行には ${issues.length} 件の確認が必要です。ノード名を選ぶと該当箇所に移動します。`
      : '現在の下書きに未固定の判断材料は見つかりませんでした。外部サービスの動作は検査の対象外です。';
    const list = dialog.querySelector('ul')!;
    list.replaceChildren();
    const actions: Record<string, string> = {
      CLOCK_INPUT: '判断の基準時刻をイベントに含めてください。',
      HOST_INPUT: '環境や実行ごとに変わる値をイベントに含めてください。',
      DYNAMIC_REFERENCE: '参照先のノード名、項目名、メソッド名を固定してください。',
      EXTERNAL_RESULT: '外部応答を保存し、新しいイベントとして渡してください。',
      IMPLEMENTATION_CHANGED: '公開時と異なる実装です。版を確認してください。',
      UNDECLARED_NODE: 'このノードの決定性を検査できません。',
      UNSTABLE_ORDER: '合流順を id-v1 に設定してください。',
      HOST_TIMEZONE: 'タイムゾーンを UTC に設定してください。',
      INVALID_EXPRESSION: '式の構文を確認してください。',
    };
    for (const issue of issues) {
      const item = document.createElement('li');
      const node = workflow.nodes.find(n => n.id === issue.nodeId);
      if (node) {
        const button = document.createElement('button');
        button.textContent = node.name;
        button.onclick = () => { dialog.close(); editor.focusNode(node.id); };
        item.append(button, ' ');
      }
      item.append(issue.path ?? '', ' ', actions[issue.code] ?? issue.message);
      list.append(item);
    }
    dialog.showModal();
  };
}

void loadExample().catch((error: unknown) => {
  const message = document.createElement('p');
  message.setAttribute('role', 'alert');
  message.textContent = 'ワークフローを読み込めませんでした。 ' + String(error);
  editor.after(message);
});

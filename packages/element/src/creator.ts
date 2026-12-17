import type { NodeType } from '@draflow/core';
import { creatorPorts, type Placement } from './store/edit.js';
import { icon, labelButton, nodeIcon } from './icons.js';

const words = {
  en: { title: 'Add node', next: 'Connect next node', insert: 'Insert node', close: 'Close', search: 'Search nodes',
    placeholder: 'Search by name, type or description', categories: 'Categories', all: 'All', source: 'From',
    recent: 'Recently used', empty: 'No matching nodes',
    trigger: 'Triggers', core: 'Core', transform: 'Transform', flow: 'Flow', network: 'Network', human: 'Human' },
  ja: { title: 'ノードを追加', next: '次のノードを接続', insert: '接続にノードを挿入', close: '閉じる', search: 'ノードを検索',
    placeholder: '名前・種類・説明で検索', categories: 'カテゴリ', all: 'すべて', source: '接続元',
    recent: '最近使ったノード', empty: '該当するノードがありません',
    trigger: 'トリガー', core: '基本', transform: '変換', flow: 'フロー', network: 'ネットワーク', human: '手動操作' },
};

// Keep the registry label available to users who know the canonical node name.
const japaneseDescriptions: Record<string, string> = {
  'draflow.manualTrigger': '手動で開始',
  'draflow.if': '条件で分岐',
  'draflow.switch': '最初に一致した条件で分岐し、一致しなければその他へ',
  'draflow.sort': '複数のフィールドで並べ替え',
  'draflow.limit': '先頭または末尾から指定した件数に制限',
  'draflow.removeDuplicates': '重複除去で同じキーの最初の項目を残す',
  'draflow.filter': '条件に合う項目に絞り込み',
  'draflow.set': 'フィールドの値を設定・編集',
  'draflow.merge': '入力を結合',
  'draflow.httpRequest': 'HTTP リクエストを送信',
  'draflow.schedule': '日時や間隔を指定して開始',
  'draflow.webhook': 'Webhook を受信して開始',
  'draflow.aggregate': '項目を集計',
  'draflow.splitOut': '配列を項目に分割',
  'draflow.wait': '時間やイベントを待機',
  'draflow.call': '公開済みワークフローを呼び出す',
  'draflow.childInput': '子ワークフローの入力',
  'draflow.return': '項目を返す',
  'draflow.pages': 'ページ単位で取得',
  'draflow.noOp': '入力をそのまま渡す',
};

/** Where a node added from a port will connect, shown as `node › port`. */
export interface CreatorSource { node: string; port: string }

export function createNodeCreator(types: NodeType[], choose: (type: NodeType, placement?: Placement) => void) {
  const catalog = types.filter(t => !t.meta.hidden);
  const dialog = document.createElement('dialog');
  dialog.className = 'node-creator';
  const heading = document.createElement('h2');
  heading.id = 'creator-heading';
  dialog.setAttribute('aria-labelledby', heading.id);
  const close = document.createElement('button');
  close.type = 'button';
  close.className = 'icon-button';
  close.onclick = () => dialog.close();
  const titleRow = document.createElement('div');
  titleRow.className = 'creator-title';
  titleRow.append(heading, close);

  const source = document.createElement('p');
  source.className = 'creator-source';
  const sourceLabel = document.createElement('span');
  const sourceChip = document.createElement('span');
  sourceChip.className = 'source-chip';
  source.append(sourceLabel, sourceChip);

  const searchBox = document.createElement('label');
  searchBox.className = 'creator-search';
  const search = document.createElement('input');
  search.type = 'search';
  search.autofocus = true;
  searchBox.append(icon('search'), search);

  const categories = document.createElement('div');
  categories.className = 'creator-categories';
  categories.setAttribute('role', 'group');
  const header = document.createElement('header');
  header.append(titleRow, source, searchBox, categories);
  const results = document.createElement('div');
  results.className = 'creator-results';
  dialog.append(header, results);

  let recent: NodeType[] = [];
  let labels = words.en;
  let placement: Placement | undefined;
  let candidates: NodeType[] = [];
  let category = '';
  let first: HTMLButtonElement | undefined;

  function pick(type: NodeType) {
    recent = [type, ...recent.filter(t => t !== type)].slice(0, 5);
    dialog.close();
    choose(type, placement);
  }
  function chips() {
    const keys: (NodeType['meta']['category'] | '')[] = ['', ...new Set(candidates.map(t => t.meta.category))];
    categories.replaceChildren(...keys.map(key => {
      const chip = document.createElement('button');
      chip.type = 'button';
      chip.textContent = key ? labels[key] : labels.all;
      chip.setAttribute('aria-pressed', String(key === category));
      chip.onclick = () => {
        category = key;
        for (const [i, other] of [...categories.children].entries()) other.setAttribute('aria-pressed', String(keys[i] === key));
        render();
      };
      return chip;
    }));
  }
  function render() {
    results.replaceChildren();
    const query = search.value.trim().toLowerCase();
    const matches = candidates.filter(t => (!category || category === t.meta.category) &&
      [t.meta.label, t.type, t.meta.description, labels === words.ja ? japaneseDescriptions[t.type] : undefined, ...(t.meta.tags ?? [])].some(s => s?.toLowerCase().includes(query)));
    function group(name: string, nodes: NodeType[]) {
      if (!nodes.length) return;
      const title = document.createElement('h3');
      title.textContent = name;
      results.append(title);
      for (const type of nodes) {
        const item = document.createElement('button');
        item.type = 'button';
        item.className = 'creator-item';
        item.dataset.category = type.meta.category;
        // The label alone names the button; the description is read after it.
        item.setAttribute('aria-label', type.meta.label);
        const tile = document.createElement('span');
        tile.className = 'node-icon';
        tile.append(nodeIcon(type.meta.icon, type.meta.category));
        const text = document.createElement('span');
        const name = document.createElement('strong');
        name.textContent = type.meta.label;
        text.append(name);
        const help = (labels === words.ja && japaneseDescriptions[type.type]) || type.meta.description;
        if (help) {
          const description = document.createElement('small');
          description.id = 'creator-' + type.type.replace(/[^\w-]/g, '-');
          description.textContent = help;
          item.setAttribute('aria-describedby', description.id);
          text.append(description);
        }
        item.append(tile, text);
        item.onclick = () => pick(type);
        results.append(item);
      }
    }
    group(labels.recent, recent.filter(t => matches.includes(t)));
    const rest = matches.filter(t => !recent.includes(t));
    for (const key of new Set(rest.map(t => t.meta.category))) {
      group(labels[key], rest.filter(t => t.meta.category === key));
    }
    first = results.querySelector<HTMLButtonElement>('.creator-item') ?? undefined;
    first?.classList.add('suggested');
    if (!matches.length) {
      const empty = document.createElement('p');
      empty.className = 'creator-empty';
      empty.textContent = labels.empty;
      results.append(empty);
    }
  }
  search.oninput = render;
  // Enter in the search field adds the first match, which is highlighted. An IME may confirm
  // its text with an Enter that reports keyCode 229 after composition ends, so ignore that too.
  let composing = false;
  search.addEventListener('compositionstart', () => { composing = true; });
  search.addEventListener('compositionend', () => { composing = false; });
  dialog.oncancel = event => { if (composing) event.preventDefault(); };
  search.onkeydown = event => {
    if (event.key !== 'Enter' || composing || event.isComposing || event.keyCode === 229 || !first) return;
    event.preventDefault();
    first.click();
  };
  return {
    dialog,
    open(locale: 'en' | 'ja', context?: Placement, from?: CreatorSource) {
      placement = context;
      labels = words[locale];
      candidates = catalog.filter(t => !context || creatorPorts(t, context));
      heading.textContent = context?.edge ? labels.insert : context ? labels.next : labels.title;
      labelButton(close, 'close', labels.close, true);
      source.hidden = !from;
      sourceLabel.textContent = labels.source;
      if (from) {
        const node = document.createElement('span');
        node.textContent = from.node;
        const port = document.createElement('span');
        port.textContent = from.port;
        sourceChip.replaceChildren(node, icon('chevron'), port);
      }
      composing = false;
      search.value = '';
      search.placeholder = labels.placeholder;
      search.setAttribute('aria-label', labels.search);
      categories.setAttribute('aria-label', labels.categories);
      category = '';
      chips();
      render();
      dialog.showModal();
    },
  };
}

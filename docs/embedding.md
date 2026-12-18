# ブラウザへの埋め込み

## デモを動かす

リポジトリのルートで Node.js 22.13 以降と pnpm を使う。

```sh
pnpm install --frozen-lockfile
pnpm dev
```

Vite が表示した URL を開く。「ワークフローを選択」で選び、「開く」を押す。

| 文書 | 操作と結果 |
| --- | --- |
| Manual → Set | 「実行」で `{"message":"Hello Draflow"}` を1件出力する。 |
| 作業用キャンバス | 初回は空。編集内容はこの文書専用の ID に保存され、同じ URL を開くと復元される。 |
| Manual → HTTP（モック） | 「実行」で `{"amount":42}` を1件出力する。ホストが注入した fetch が `https://example.test/items` に固定応答を返す。この例で他の URL を指定すると 404 を返す。 |

### 空のキャンバスから分岐を作る

1. 作業用キャンバスで「ノードを追加」から **Manual Trigger** を選ぶ。カード右端の出力を押し、**Edit Fields (Set)** を選ぶ。
2. Set をダブルクリックし、「行を追加」で名前を `color`、値を `green` にして閉じる。Set の出力から **If** を追加する。
3. If を開き、条件の行を追加する。左辺に `={{ $json.color }}`、演算子に「等しい」、右辺に `green` を指定して閉じる。
4. 「実行」すると、If カードの出力の横に「True 1」「False 0」と各分岐の件数が表示され、出力欄にも「If · True 1件 · False 0件」と表示される。詳細の出力ポートでは `True · main[0]` のように分岐名とポート番号を選べる。「保存済み」が表示されてから再読み込みすると、同じ配線と設定で再実行できる。
5. Set の値を `blue` に変更して If まで実行すると False が1件になる。If の詳細の「条件の評価」に、アイテムごとの分岐と、各条件で比較した値（例: `"blue" 等しい "green" → 偽`）が表示される。「元に戻す」後に再実行すると True に戻る。

左辺に `$json.color` と入力すると、その値は文字列のまま比較される。`=$json.color` と書いても同じで、式として評価されるのは `{{ }}` の内側だけである。このような値には、入力欄と「条件の評価」の両方に `={{ $json.color }}` と書くよう案内が表示される。`Hi {{ $json.name }}` のように `{{ }}` があって `=` がない値には、先頭に `=` を付けるよう案内が表示される。

独自ノードも `ctx.hint({ code, message, itemIndex, data })` で実行結果に理由を残せる。記録は実行タスクの `hints` に保存され（1回の試行あたり最大50件）、詳細パネルには `message` が表示される。理由の組み立てに手間がかかる場合は、`ctx.hint(() => ({ ... }))` と関数で渡す。上限に達した後は関数が呼ばれないので、件数の多い入力でも処理が遅くならない。

「自動整列」は選択したノードを左から右へ配置する。全体を整えるときはキャンバスにフォーカスして Escape で選択を解除してから押す。閉路は同じ列にまとめる。整列は1回の「元に戻す」で取り消せる。

「付箋を追加」で、キャンバスに説明を書き込める。本文をクリックするか Tab でフォーカスして Enter を押すと、本文・色・座標・寸法を編集できる。位置は上端をドラッグしても変更できる。フォームで「保存」した後は、ノード編集と同じように自動保存・Undo・Redo が働く。閲覧専用でも付箋を開いて全文を読める。

付箋は文書の `meta.draflowEditor` に `{ version: 1, notes: [...] }` として保存される。各付箋は `id, text, color, x, y, width, height` を持ち、位置・寸法はキャンバス座標で表す。ホストが文書を変換・保存するときは、この領域もそのまま引き継ぐ。対応していない版を開くと付箋編集は無効になり、他の編集を保存してもその領域は保持される。

### 式の入力を補完する

ノード詳細で、式欄の `{{ }}` の内側に `$json.` と入力すると、入力パネルで選んだ実行回・ポート・アイテムにあるキーが最大20件表示される。`$('` の引用符まで入力すると祖先ノード名を選べる。祖先を挿入してからピリオドを入力すると、そのアイテムの由来に対応するフィールドを選べる。数値の後で `.rou` と入力すれば `round()` が候補になる。

上下矢印で候補を選び、Enter で挿入する。Escape は式を変更せずに候補を閉じる。すでに書いた式ではカーソルを合わせて Ctrl+Space または「補完」で再表示できる。タッチ画面では候補をタップする。

### コマンドパレットから操作する

「コマンドパレット」を押すか、エディタにフォーカスした状態で Ctrl+K（Mac は ⌘K）を押す。日本語・英語のどちらでも操作名の一部を検索できる。上下矢印で候補を選び、Enter で実行する。タッチ画面では候補をタップする。Escape または「閉じる」で元の操作に戻る。

「ノードを追加」は Node Creator を開く。エッジを選択しているときの「接続にノードを挿入」もツールバーと同じように使える。操作できない候補は無効表示になる。閲覧専用では「全体表示」、実行中は「全体表示」と「停止」を選べる。

### ノードをグループにまとめる

キャンバスでノードを選び、「グループ化」で名前を付ける。グループ名をドラッグすると所属ノードが一緒に動く。キーボードではグループ名にフォーカスして矢印キーで移動できる。「折りたたむ」「展開」は Enter または Space でも操作できる。折りたたむと境界をまたぐ配線だけが外周に表示される。名前の変更とグループ解除はグループ名から行う。

所属と折りたたみ状態は `meta.draflowEditor.groups` に保存される。各グループは `id, label, members, collapsed` を持ち、`members` は所属ノードの ID の配列。閲覧専用での展開・折りたたみは表示中だけ有効になる。

## パッケージを入手する

Draflow v0.1.0 は GitHub Releases 向けの Developer Preview。npm レジストリへの公開は予定に含めていない。[配布物の照合とインストール手順](release.md)を参照。ソースからホスト用の tarball を作る場合は、リポジトリのルートで次を実行する。

```sh
pnpm install --frozen-lockfile
pnpm build
pnpm pack:packages
```

`packages-dist/` に下表の12パッケージと、独立した開発用の適合試験キット `@draflow/host-conformance` ができる。キットは公開用の配布物に含めない。以下は基本の5パッケージを空のホストに入れる例。拡張を使う場合は、その依存先も含めて同じ版をまとめて指定する。

```sh
DIST=/path/to/Draflow/packages-dist
npm install --offline --no-audit --no-fund \
  "$DIST/draflow-core-0.1.0.tgz" "$DIST/draflow-nodes-0.1.0.tgz" \
  "$DIST/draflow-runtime-0.1.0.tgz" "$DIST/draflow-storage-0.1.0.tgz" \
  "$DIST/draflow-element-0.1.0.tgz"
```

| パッケージ | 用途 | 実行時の依存 |
| --- | --- | --- |
| `@draflow/core` | ワークフローの型・検証・式・実行エンジン | なし |
| `@draflow/nodes` | 標準ノード | `@draflow/core` |
| `@draflow/runtime` | 公開とトリガー発火（メモリ内） | `@draflow/core` |
| `@draflow/storage` | ワークフローと実行履歴のストア | `@draflow/core` |
| `@draflow/element` | エディタ（Custom Element と関数 API） | `@draflow/core`, `@draflow/storage` |
| `@draflow/rules` | ルール・決定表・状態遷移の評価 | なし |
| `@draflow/rule-node` | Rule Evaluate ノード | `@draflow/core`, `@draflow/rules` |
| `@draflow/rule-designer` | ルールと決定表の編集 | `@draflow/rules` |
| `@draflow/human-task` | 承認待ちノード | `@draflow/core` |
| `@draflow/host-command` | ホストへの業務操作の依頼 | `@draflow/core` |
| `@draflow/automation` | 自動化の定義・検証・試行 | `@draflow/host-command`, `@draflow/rules` |
| `@draflow/automation-editor` | 自動化ルールの編集 | `@draflow/automation`, `@draflow/rule-designer` |

すべて ESM のみで、TypeScript の型定義を同梱している。UI なしで実行するだけなら `core` と `nodes`（必要なら `runtime` と `storage`）で足り、`element` は不要。

`pnpm pack:packages` は tarball を作るたびに次のことを確かめる。CI の `pnpm release:prepare` も同じ検査を実行する。

- 公開エントリが tarball に含まれている。
- 外部パッケージに依存していない。
- 空のプロジェクトにオフラインでインストールできる。
- この文書の Custom Element と関数 API の例が、インストールしたパッケージだけで型チェックとバンドルを通る。
- UI なしの Manual → Set → If が Node で動く。
- 従来のパッケージ（`core`・`nodes`・`element`・`runtime`・`storage`）だけを入れたプロジェクトで、型チェックと UI なしの実行が通り、上の2つの例が同じバイト列にバンドルされる。
- 上の2つの例のバンドルに拡張7パッケージが入っていない。全部を入れたプロジェクトでも、バンドルの metafile で確かめる。
- `core`・`nodes`・`runtime`・`storage`・`human-task` は、DOM も Node 専用の部品も使わない。ブラウザ向けにバンドルし、ECMAScript の組み込みと Web の標準のグローバルだけを残した環境で、公開したワークフローを動かす。

このリポジトリ内のホストは、`workspace:*` で依存に追加し、ルートで `pnpm build` してから使う。デモのホスト実装は [main.ts](../apps/demo/main.ts) にある。

## Web Component をホストする

Vite などの ESM バンドラーから各パッケージの公開エントリを読み込む。

```html
<draflow-editor locale="ja" theme="auto"></draflow-editor>
<script type="module" src="./editor.ts"></script>
```

```ts
// editor.ts
import '@draflow/element/define';
import { createWorkflow } from '@draflow/core';
import { standardNodes } from '@draflow/nodes';
import { LocalStorageWorkflowStore } from '@draflow/storage';

const editor = document.querySelector('draflow-editor')!;
const storage = new LocalStorageWorkflowStore('my-app');
editor.nodeTypes = standardNodes;
editor.ports = { storage };
editor.workflow = await storage.load('draft') ??
  createWorkflow({ id: 'draft', name: '作業用キャンバス' });

editor.addEventListener('draflow-run-finish', event => {
  console.log(event.detail.runId, event.detail.result.status);
});
editor.addEventListener('draflow-toast', event => {
  console.warn(event.detail.workflowId, event.detail.message);
});
```

- 同じ origin、名前空間、文書 ID を使って保存済み文書を読み込む。編集後500 ms で自動保存する。保存失敗は画面に表示され、「保存を再試行」で再送できる。メモリ内だけで使うときは `MemoryWorkflowStore`、独自の保存先には `WorkflowStore` の `load(id)` と `save(workflow)` を実装する。
- 実行ボタンに相当する呼び出しは `await editor.run().done`。部分実行には `runNode(id)` または `runPreviousNodes(id)`、中断には `stop()` を使う。`workflow` の読み取りはスナップショットを返し、代入は文書の切替として扱う。切替後に古い実行が完了しても表示には反映されない。
- 「上流ノードを実行」では URL などの必須項目を空にしたまま、対象ノードに届く入力を確認してマッピングできる。対象自身は実行されず、入力プレビューは実行履歴に残らない。JSON や式の構文エラーは修正または破棄してから進む。
- 部分実行では下流の失敗後も成功済みの上流結果を再利用する。設定を変更したノード、失敗したノード、`pinnable: false` のノードとそれぞれの下流は再計算する。全体実行、実行結果のクリア、配線変更、文書の切替でキャッシュは引き継がれない。外部送信の重複防止が必要な場合は送信先の冪等性キーなどを併用する。
- `NodeType.initialParameters` はエディタでノードを新規追加するときだけ書き込まれる。HTTP Request は `sendDeleteBody: false` で追加される。既存の v1/v2 や API で作成したノードでこの指定を省くと従来どおり DELETE にも本文を送る。タイムアウトは式の評価後に 1〜300000 ミリ秒の整数であることを確認する。
- `theme` は `light`・`dark`・`auto`、`locale` は `ja`・`en` に対応する。`readonly` 属性で閲覧専用になる。ノード型とポートを初期化時に渡す。これらを後から差し替えるとエディタを再マウントする。
- エディタは上から、ヘッダー、キャンバス、実行結果の順に並ぶ。ホスト要素に高さを指定すると、キャンバスがヘッダーと実行結果を除いた残りの高さを使い、ホストが低いときは最小200pxまで縮む（それでも収まらない場合はエディタ内をスクロールできる）。高さを指定しない場合、キャンバスの高さは画面の高さの約55%（320〜640px）になる。キャンバスの左上に編集ツール、右上に「ノードを追加」、左下に拡大縮小、選択中のノードの上に実行・詳細・削除の操作が出る。
- ノード詳細は画面いっぱいのダイアログで、左から入力、パラメーター、出力の順に並ぶ。上部にノードのアイコンと種類、「パラメーター」「設定」の切り替え、実行回の選択、「上流ノードを実行」「このノードを実行」がある。複製・名前の変更・閉じるはアイコンのボタンで、名前はツールチップと読み上げで分かる。入力と出力はスキーマ・表・JSON を切り替えられ、If や Filter の「条件の評価」は出力の上に出る。式の値は等幅で色付きの欄になる。幅が760px以下の画面では、入力・ノード・出力のタブで1つずつ表示する。
- ノードの追加は画面右端のパネルで開く。出力ポートや接続から開いたときは「接続元」にノード名とポート（例：`False · main[1]`）が出る。名前・種類・説明で検索し、カテゴリのボタンで絞り込める。各ノードはアイコンと説明付きで、検索欄で Enter を押すと先頭の候補（強調表示）を追加する。幅が狭い画面ではパネルが画面いっぱいに広がる。
- 実行履歴は画面いっぱいのダイアログで、左に実行の一覧（状態・開始時刻・所要時間・範囲・タスク数・ID）、右に選んだ実行のリプレイが並ぶ。リプレイは記録を読むだけでノードは実行しない。上部に「エディタへコピー」、その下に記録時のワークフロー、タスクの前後移動、入力と出力が並ぶ。削除は各行のゴミ箱のボタンで行う。幅が760px以下の画面では一覧の下にリプレイが続く。

## 実行時の版と上限

- エディターは登録済みの最新版でノードを追加する。保存済みの `typeVersion` は完全一致で解決し、未登録の版は公開・実行できない。コードで `createNode` を使う場合は、省略時の版は従来どおり 1 になる。
- 標準の If / Filter は v1 の比較を維持する。v2 を使うには `typeVersion: 2` を指定する。大小比較では数値と十進数の文字列を数値として扱う。例えば数値の 16 は入力欄の「3」以上になる。数値以外の文字列同士は辞書順になる。欠損、null、真偽値、比較できない組み合わせは大小比較のどれにも一致しない。単項演算子は左辺だけで判定する。等値比較で数値と文字列を変換するには「型の検証を緩和」を有効にする。
- 循環のない分岐で片側が空になると、その先の Set などは実行せず、Merge はその入力を空配列として扱う。スキップされたノードの `main` と `error` のどちらから Merge に接続しても同じ扱いになる。未接続の必須入力や起動していない別トリガーは空とみなさない。
- 複数の合流先が同時に実行可能な場合、依存関係に従って順序を決める。新しい公開版は同順位のノードを ID の UTF-16 コード単位順で選び、`settings.joinOrder` に既定で `id-v1` を保存する。配置や既定ロケールを変えてもこの順序は変わらない。接続配列の順や循環内の到着順は従来どおり。処理順が業務要件ならノードを直列に接続する。
- `MemoryRuntime.restore` は順序指定のない旧公開版を従来の `canvas-v1`（Y 座標、X 座標、ロケール依存の ID 順）で復元する。旧版を移行するときは `id-v1` で試行し、合流後の操作順を確認して再公開する。下書きや `ExecutionEngine` の直接実行で指定を省略した場合は `id-v1` を使う。
- ホストの `limits.maxItemsPerNode` と `limits.executionTimeout`（ミリ秒）は上限になる。ワークフローの `settings` でさらに小さくできる。ホストが指定していない項目はワークフローで変更でき、両方で省略すると 10,000 件と 300,000 ミリ秒になる。上限には正の安全な整数を指定する。
- 公開とテスト用 Webhook は、プレビューと同じく定義を読み込み、未指定の `settings` を空のオブジェクトとして扱う。

## 公開前に判断材料を検査する

`inspectDeterminism(workflow, registry)` は下書きを実行せず、通常のワークフローでも検査できる。`@draflow/core` から読み込み、`ValidationIssue[]` の `nodeId`、`connectionId`、`path`、`code` を編集画面に表示する。デモの「決定性を確認」からも試せる。

公開を制限するホストでは、保存する文書に `settings.determinism = 'strict'` を指定する。利用者がこの指定を外せないよう、公開側でも設定を確かめる。`validateWorkflow`、`MemoryRuntime.publish` と実行時検証が同じ検査を行う。設定のない既存文書には適用しない。

- 例として、期限を `={{ $now.toMillis() }}` と比較すると処理日により結果が変わる。ホストが判定基準時と期限を確定し、`={{ $json.dueAt < $json.asOf }}` のように同じ単位で比較する。失効や適用権限の再確認はホストが実際の適用時に行う。
- `$now`、`$today`、`DateTime.now()`、`diffToNow`、`$vars`、`$env`、`$execution` を含む式は、入れ子の引数や既定値も含めて拒否する。分岐の片側だけで使う値も検査する。入力元を確定できるようノード名、項目名、メソッド名をリテラルで指定する。時刻は UTC、合流順は `id-v1` を使う。どちらも省略時の既定値でよい。
- ホストは登録する `NodeType` に、例えば `determinism: { kind: 'pure', implementationId: 'invoice-rounding/2' }` を宣言する。起点は `input`、固定入力だけで決まる処理は `pure`、外部の応答を受ける処理は `external`。版と実装 ID は公開時に固定し、復元時に照合する。実装 ID はホストの宣言であり、コードを検証した証明にはならない。評価規則や上限を変えたら版または ID を更新する。
- HTTP、承認、Wait、Host Command などの外部結果を後続処理に渡せない。エラー出力、別の枝からの式による参照も含む。外部操作は末尾に置き、応答に基づく次の判断はホストが確定した別のイベントから始める。未宣言ノード、子ワークフローの呼び出し、ページ取得は対象外。NodeHost は厳密なフローでの HTTP 補償設定も拒否する。

この検査の範囲は、同じ公開版、入力、登録実装と評価上限に対する判断である。実行 ID、タイムアウト、外部での成功、障害時の一度だけの適用や過去の実行の再現は保証しない。受信側でも操作 ID による重複排除が必要になる。

## Rule Evaluate ノードをつなぐ

Rule Evaluate ノード（`@draflow/rule-node`）は、公開済みのルールを `ruleId`・`revision`・`contentDigest` の3項目で固定する。ホストが公開済みのルールの一覧を `loadParameterSets` で渡すと、ノード詳細に「公開済みのルール」の選択欄が出る。1つを選ぶと3項目が一度に入る。

```ts
// rules.ts
import '@draflow/element/define';
import type { ParameterSetEntry } from '@draflow/element';
import { standardNodes } from '@draflow/nodes';
import { RULE_EVALUATE_NODE_TYPE, createRuleEvaluateNode } from '@draflow/rule-node';

// ホストの公開 API（例：Prood の revision の一覧）。
declare function listPublishedRules(): Promise<{ id: string; title: string; revision: number; contentDigest: string }[]>;

const editor = document.querySelector('draflow-editor')!;
// エディタの中ではルールを評価しないので、resolve は実行するときにだけ使われる。
editor.nodeTypes = [...standardNodes, createRuleEvaluateNode({ resolve: () => undefined })];
editor.loadParameterSets = async ({ nodeType, set }): Promise<ParameterSetEntry[]> => {
  if (nodeType !== RULE_EVALUATE_NODE_TYPE || set !== 'rule') return [];
  return (await listPublishedRules()).map((rule) => ({
    label: `${rule.title}（revision ${rule.revision}）`,
    values: { ruleId: rule.id, revision: rule.revision, contentDigest: rule.contentDigest },
  }));
};
```

- **パラメーターの組。** ノード型は、まとめて入れるパラメーターを `parameterSets` で宣言する（Rule Evaluate は `rule` に3項目）。組に入れられるのは、値が1つの欄（string・text・code・number・boolean・select・json・hidden）だけである。collection などの入れ子の欄は、登録の時点で拒否する。エディタは組ごとに `loadParameterSets({ nodeType, typeVersion, set })` を呼び、返った項目（`{ label, description?, values }`）を選択欄に並べる。rules のことは知らない一般の口で、element は `@draflow/rules` にも `@draflow/rule-node` にも依存しない。
- **読む時期。** ノード詳細を開くたびに1回呼ぶ。Promise を返してよく、答えを待つ間は「読み込み中…」と出る。答えが来ると選択欄だけを描き直すので、入力中の欄の文字とフォーカスはそのまま残る。`loadParameterSets` を差し替えると読み直す。古い一覧の答えは捨てる。
- **使える項目。** 組のすべてのパラメーターに値があり、ほかのパラメーターを含まず、値が欄の型に合う項目だけを並べる。数値は `min`・`max`・`precision` を守ること。必須の欄に空の文字列は入れない。文字列は、json の中のものも含めて `=` で始めない（ホストの値を式として評価しない）。合わない項目は並べず、「使えない項目が N 件ありました。」と出る。
- **手入力との関係。** 3項目は普通の欄のままなので、一覧を渡さないホストでも手で入力できる。読込に失敗したときも同じである。ノードの値が一覧のどれとも一致しないときは「一覧にない値」と出る。選ぶ操作は1回の編集で、元に戻すと3項目がまとめて戻る。`readonly` では選択欄も変更できない。
- **On Error。** ノード型が `errorModes` を宣言しているときは、設定の「エラー時の動作」に、宣言されたモードと「停止」だけが出る。Rule Evaluate では「続行」が出ない。失敗した item が出力 0（Matched）に流れるためである。読み込んだ文書がすでに使えないモードを持っているときは、そのモードを選べない形で表示し、ほかを選ぶまで値を変えない。検証はそのモードを引き続き拒否する（ADR 0002）。

## 通常の HTML 要素に埋め込む

カスタム要素を登録せずに使う場合は、空のホスト要素を渡す。ホストを取り除く際に `destroy()` を呼ぶ。

```ts
import { createWorkflow } from '@draflow/core';
import { createWorkflowEditor } from '@draflow/element';
import { standardNodes } from '@draflow/nodes';

const host = document.createElement('div');
document.body.append(host);
const editor = createWorkflowEditor(host, {
  workflow: createWorkflow({ name: '新しいワークフロー' }),
  nodeTypes: standardNodes,
  locale: 'ja',
  onRun(event) {
    if (event.type === 'run:finish') console.log(event.detail.result.status);
  },
});
// ホストアプリのアンマウント処理で呼ぶ
const unmount = () => { editor.destroy(); host.remove(); };
```

## 見た目をホストに合わせる

エディタは Shadow DOM の中にあるため、ホストの CSS はそのままでは届かない。見た目は次の2つの方法で変更する。どちらも `<draflow-editor>` と `createWorkflowEditor` の両方で使える。

**CSS 変数** をホスト要素に設定すると、エディタ全体とダイアログに反映される。未設定の変数は既定値のままになる。

| 変数 | 既定値 | 用途 |
| --- | --- | --- |
| `--draflow-background` | `Canvas` | 背景色 |
| `--draflow-text` | `CanvasText` | 文字色 |
| `--draflow-accent` | `#1f6f50` | 「実行」などの主ボタン、選択中の表示 |
| `--draflow-on-accent` | `#fff` | 主ボタンの文字色 |
| `--draflow-success` / `--draflow-error` / `--draflow-warning` | `#1f7a4d` / `#c0392b` / `#b25e09` | 成功・エラー・待機中の表示 |
| `--draflow-border` / `--draflow-border-strong` | 背景と文字色から算出 | 区切り線、入力欄やボタンの枠 |
| `--draflow-muted` | 背景と文字色から算出 | 補足の文字 |
| `--draflow-edge` | 背景と文字色から算出 | 接続線 |
| `--draflow-selection` | `#518fe4` | 選択中の接続線と範囲選択 |
| `--draflow-group` | `#708da5` | グループの枠 |
| `--draflow-category-trigger` などのカテゴリ名 | カテゴリごとの色 | ノードのアイコンの色（`trigger`・`flow`・`transform`・`network`・`human`・`core`） |
| `--draflow-font-family` / `--draflow-font-mono` | Inter とシステムフォント / 等幅のシステムフォント | 本文 / JSON や式 |
| `--draflow-radius` | `12px` | エディタ外枠と大きなダイアログの角丸 |

`--draflow-border`・`--draflow-muted`・`--draflow-edge` は、未設定なら `--draflow-background` と `--draflow-text` から算出される。そのため通常は背景と文字色だけを変えればよい。`theme="dark"` やシステムのダークモードでは既定値の `Canvas`・`CanvasText` が切り替わる。背景や文字色を自分で指定する場合は、ダーク用の値もホスト側で指定する。

```css
draflow-editor {
  --draflow-accent: #6d28d9;
  --draflow-font-family: "Noto Sans JP", sans-serif;
  --draflow-radius: 6px;
}
draflow-editor[theme="dark"] {
  --draflow-background: #17151f;
  --draflow-text: #ece9f5;
}
```

**`::part()`** を使うと、主な部品に任意の CSS を指定できる。部品名は互換性を保つ公開 API として扱う。

| 部品名 | 対象 |
| --- | --- |
| `editor` | エディタ全体 |
| `header` / `title` / `run-button` | ヘッダー / ワークフロー名 / 「実行」ボタン |
| `canvas` / `toolbar` / `view-controls` / `add-node` / `node-actions` | キャンバス / 左上の編集ツール / 拡大縮小 / 「ノードを追加」/ 選択中ノードの操作バー |
| `node` / `node-icon` | ノードのカード / そのアイコン（実行リプレイ内のカードも含む） |
| `results` | 実行結果 |
| `dialog` | すべてのダイアログ |
| `node-details` / `node-creator` / `execution-history` / `command-palette` / `connect-dialog` / `note-dialog` / `group-dialog` | 各ダイアログ |

```css
draflow-editor::part(header) { background: #f3ead8; }
draflow-editor::part(node) { border-radius: 4px; box-shadow: none; }
draflow-editor::part(run-button) { border-radius: 999px; }
```

`::part()` は指定した要素そのものにだけ適用され、その内側の要素は選択できない。色やフォントのようにエディタ全体へ揃えたい設定は CSS 変数で指定する。

## 実行履歴を有効にする

ホストが `ports.executions` にストアを渡すと「実行履歴」が表示される。デモはページ内だけで共有するメモリストアを使用する。ワークフローの自動保存とは個別に設定できる。

```ts
import { MemoryExecutionStore } from '@draflow/storage';

const executions = new MemoryExecutionStore({ maxRecords: 20, maxDetailBytes: 4 * 1024 * 1024 });
editor.ports = { ...editor.ports, executions }; // Web Component の初期設定時に渡す
```

文書の設定 `settings.saveExecutionData` が `none` の場合は記録を停止し、`error` の場合はエラーで終わった実行だけを保存する。省略時または `all` ではすべて記録する。

一覧は現在の文書の実行を開始時刻の新しい順に表示する。部分実行は開始・終了の指定と終点を含むかを表示し、今回開始したタスクと再利用したタスクの件数を分ける。「実行結果をクリア」後も履歴は残る。履歴の「削除」はその1件だけを消す。閲覧専用でも一覧と状態フィルターを使える。

永続化するホストは `@draflow/storage` の `ExecutionStore` を実装し、ストアの保持期間・容量を決める。

| メソッド | 契約 |
| --- | --- |
| `append(summary, detail)` | 完了または停止した実行を保存する。同じ文書 ID・実行 ID は1件にまとめる。詳細には実行開始時の文書と、その実行が実際に訪れたタスクを順に格納する。 |
| `list(workflowId, status?)` | 新しい順のサマリーと `hasDetail` を返す。一覧取得にタスクの入出力は不要。 |
| `get(workflowId, id)` | 対象の詳細を取得する。存在しない場合や容量超過で省略した場合は `null` を返す。 |
| `delete(workflowId, id)` | 指定した文書の実行を削除する。すでに削除済みでも呼び出せる。 |

同梱ストアの既定値は全ワークフロー合計20件、詳細合計4 MiB。詳細を JSON にしたときの UTF-8 バイト数で計算し、件数・容量が超過すると開始時刻が古い記録から削除する。単独で容量を超える詳細は省略して、サマリーを残す。ページの再読み込みでメモリ履歴は消える。ストアへの書き込みは非同期で、実行結果の表示は保存完了を待たない。

### 記録をリプレイし、独立した文書として編集する

「実行履歴」の行で「リプレイ」を選ぶ。「前のタスク」「次のタスク」で記録順に移動し、入力・出力のポートとアイテムを選ぶ。「記録時のワークフロー」には当時の配線と文書全体、「記録時のタスク」には入出力・由来・エラーを含む保存済みデータが表示される。リプレイは履歴ストアの詳細を読み、ワークフローのノードは実行しない。Escape または「閉じる」で作業中の文書に戻る。

「エディタへコピー」は記録時の文書に新しい文書 ID を割り当て、ノード ID・配線・付箋・グループ・ピンを引き継ぐ。コピー先の実行結果、部分実行キャッシュ、Undo 履歴は空から始まる。ワークフローストアがあればコピー直後から新しい ID で保存する。閲覧専用のホストではコピー操作は表示されない。

埋め込みホストは `draflow-change`（関数 API は `onChange`）の `source === 'replay-copy'` で新しい ID を取得できる。デモはコピーの ID を URL の `copy` に、元のサンプルを `example` に保持する。再読み込み時はコピーをストアから開き、「元の文書に戻る」で元の作業を再開できる。[デモの文書切り替え](../apps/demo/main.ts)

## 再検証

```sh
pnpm typecheck
pnpm test
pnpm build
pnpm exec playwright install chromium
pnpm test:browser
pnpm size
pnpm bench:canvas
pnpm bench:expression
```

公開型は独立した [TypeScript 利用例](../apps/demo/consumer/embed.ts) を NodeNext・strict でコンパイルする。型の参照先はビルド済みの宣言ファイル。ブラウザテストと描画ベンチマークは本番ビルドを使用する。

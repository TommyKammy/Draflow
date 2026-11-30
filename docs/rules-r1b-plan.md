# R1b 計画　Workflow 接続（`@draflow/rule-node`）

対象は Draflow main `2eff784`。機能拡張企画書 v0.3 の R1b（第6.4節、第13.3節 R1b-01）を実装単位に分解する。R1a（[計画](rules-r1a-plan.md)、[ADR 0001](adr/0001-rules-package.md)）は main に入っている。

R1b の到達点は「ホストが任意に登録できる Rule Evaluate ノードが、固定した Rule 定義を解決し、item から入力を射影して純粋評価器に渡し、一致・未一致を別の出力へ流し、invalid を明示的なエラーにする」こと。企画書の完了条件は「I1a から利用でき、純粋 API の単独利用を維持する。Phase 8.4 の条件判定への適用可否をあわせて評価する」。

## PO 決定事項（2026-11-30）

| 論点 | 決定 | 退けた案 |
| --- | --- | --- |
| 配置 | 新規パッケージ `packages/rule-node`（`@draflow/rule-node`）。`@draflow/core` の型と `@draflow/rules` に依存する。ホストは `registry.register(createRuleEvaluateNode({ resolve }))` で登録する | `@draflow/rules/workflow` subpath（純粋パッケージに Workflow 向け entry と core の型依存が入る）、`@draflow/nodes` 内（nodes が rules に実行時依存し、ADR 0001 の境界が変わる） |
| 出力 | If と同じ2出力 `Matched` / `Not matched`。各 item の `json.rule` に `{ status, output?, evidence, trace? }` を入れる | 1出力で後続の If が `rule.status` を見て分岐する（経路選択が2段になり、未一致の誤配線が起きやすい） |
| 参照の固定 | ノードは `ruleId`、`revision`、`contentDigest` を持つ（式不可）。解決した定義が3つすべてに一致しなければエラーにする。`latest` へ再解決しない | `ruleId` と `revision` だけを持つ（公開済み revision の内容をホストが差し替えないことに依存する） |

## 現状との照合

| 企画書の要求 | 現状 | 分類 |
| --- | --- | --- |
| オプションレジストリから登録、標準ノードセットに必須追加しない | `NodeRegistry.register` / `registerAll`。`standardNodes` は固定配列。`NodeHost` は `registry` を外から受け取る（[registry.ts](../packages/core/src/registry.ts)、[prood-worker.mjs](../apps/server/src/prood-worker.mjs)） | 既存の仕組みで足りる。`standardNodes` は変えない |
| 定義の解決はアダプターが行う | `NodeContext` にホストのサービスを渡す口はない（[node.ts](../packages/core/src/node.ts)） | 設計判断：ノードをファクトリーで作り、ホストが resolver を渡す |
| 参照の固定 | 子 Workflow 呼び出しは `workflowId` と `revision` を `noExpression` で持つ（[call.ts](../packages/nodes/src/call.ts)） | 同じ形を使う。digest を加える |
| invalid は明示的エラー | ノードが投げると engine は `onError` に従う。`continue` では入力 item を **出力 0 にそのまま流す**（[engine.ts](../packages/core/src/engine.ts) の `settings.onError === 'continue'`） | **共通拡張が必要**：出力 0 は `Matched` なので、`continue` を許すと invalid が一致として流れる。NodeType ごとに許す `onError` を宣言できるようにする（R1b-01） |
| 公開時の外部作用の表示 | `meta.externalEffect` を公開 preview が読む（[preview.ts](../apps/server/src/preview.ts)） | `'none'` を宣言する |
| 依存方向 | ADR 0001：core、nodes、runtime、storage、element、apps/server は rules を import しない。「R1b でオプションノードを足すときに見直す」 | 新パッケージだけが rules を import する。既存パッケージの規則は変えない。ADR 0002 に記録する |

## ノードの契約（案）

```ts
import { createRuleEvaluateNode } from '@draflow/rule-node';

registry.register(createRuleEvaluateNode({
  // 公開済みの不変 revision を返す。無ければ undefined。latest を返してはならない。
  resolve: (ref: { id: string; revision: number }, signal: AbortSignal) =>
    ResolvedRuleDefinition | undefined | Promise<ResolvedRuleDefinition | undefined>,
  limits?: Partial<RuleLimits>,   // ホストが設定する。Workflow の作成者は解除できない（企画書 6.5）
}));
```

- **type**　`draflow.ruleEvaluate`、version 1、category `flow`、`externalEffect: 'none'`。
- **パラメーター**
  - `ruleId`（string、必須）、`revision`（number、1以上、必須）、`contentDigest`（string、必須）。いずれも `literal`（R1b-02a）とし、評価しない
  - `inputs`：入力 field への対応付け（fixedCollection、任意）。各行は `field` と `value`。`inputs` 全体を `literal` で読み、`value` だけをノードが item ごとに評価する。`field` は式にできない
  - `trace`：`none` / `conditions`（既定 `conditions`）
  - `resultField`：結果を入れるキー（既定 `rule`、式不可）
- **解決**　ノードの実行ごとに1回 resolver を呼ぶ。次のときは評価せずにエラーにする。
  - `rule_not_found`：resolver が undefined を返した
  - `rule_reference_mismatch`：定義の `id`・`revision`、または `contentDigest` がパラメーターと一致しない
  - resolver が投げた例外はそのままノードの失敗にする（ホストの DB 障害などは `retryOnFail` の対象）
- **入力の射影**　item ごとに、定義の `inputSchema.fields` に宣言された field だけを読む。
  - `inputs` に行がある field はその式の値を使う。
  - 行がない field は `item.json` の同名の own property を使う。
  - 宣言されていないキーは読まない（`unknown_property` にしない）。
  - 値が undefined の field は入力から除く（欠落として扱う）。
  - `inputs` に宣言外の field があれば `unknown_input_mapping` のエラーにする。
- **評価と出力**　各 item を `evaluateRule` で評価する。`matched` は出力 0（`Matched`）、`notMatched` は出力 1（`Not matched`）に送る。`json[resultField]` には次を入れ、`pairedItem` は入力 item に対応させる。
  - `status`
  - `output`：`matched` で `then` がある場合だけ
  - `evidence`
  - `trace`：`trace` が `none` 以外の場合だけ
- **invalid**　1件でも `invalid` があれば、ノード全体を失敗にする。エラーの message は item の位置と issue の code・path を持ち、入力値は持たない。item ごとに一部だけ流すことはしない。
- **値入りの trace**　`conditionsWithValues` は R1b では選べない。item の JSON は実行台帳に保存されるため、入力値が trace に複写されると機密値が残る。必要になったら、保存先と保持期間を決めてから加える。

## Issue 分割

1 issue = 1 delta とする。G0-02b と R1b-00 は並行してよい。R1b-01 → R1b-02a → R1b-02 → R1b-03 は順番に進める。R1b-04 はいつでもよい。

| ID | 変更 | 主なファイル | 受入の中心 |
| --- | --- | --- | --- |
| G0-02b | ADR 0002（rule-node の境界）と ADR 0001 の依存方向の更新 | `docs/adr/0002-rule-node.md`、`docs/adr/0001-rules-package.md` | 本書の PO 決定事項と依存方向が記録される |
| R1b-00 | パッケージの骨組みと検査への登録 | `packages/rule-node/{package.json,tsconfig.json,src/index.ts}`、`tsconfig.json`、`scripts/size-report.mjs`、`scripts/package-check.mjs`、境界試験 | 空の entry が build・pack・空ホストへの導入を通る。既存パッケージが rules と rule-node を import しないこと、rule-node の実行時依存が core と rules だけであることを検査する |
| R1b-01 | NodeType ごとに許す `onError` を宣言する | `packages/core/src/{node.ts,validate.ts,engine.ts}`、core の試験 | 宣言のない既存ノードの挙動は変わらない。宣言外の `onError` は Workflow の検証で path 付きで拒否し、engine も `stop` として扱う |
| R1b-02a | 評価しない `literal` パラメーター | `packages/core/src/{node.ts,engine.ts,validate.ts}`、core の試験 | `literal: true` の値は engine が評価せず複写で返し、`=` で始まる文字列を含むと検証で拒否する。既存のパラメーターは変わらない |
| R1b-02 | Rule Evaluate ノード | `packages/rule-node/src/*.ts`、`packages/rule-node/test/*.ts` | 固定参照（未解決・id/revision/digest の不一致はエラー）、入力の射影、2出力への振り分け、`json.rule`、invalid のエラーに入力値が載らない、複数 item、`onError: errorOutput` で error 出力へ、`continue` は拒否 |
| R1b-03 | ホストでの実行 | `apps/server/test/rule-node.test.mjs`、必要なら `apps/server/README.md` | `NodeHost`（SQLite）で公開済み Workflow から実行でき、再起動後の再開でも同じ定義で同じ結果になる。公開 preview に外部作用が出ない。Workflow JSON の往復で参照が変わらない。apps/server のソースは変えない |
| R1b-04 | Phase 8.4 への適用可否と上限の見直し | 本書 | 次節の評価を確定し、上限の既定値を据え置くか変えるかを記録する |

### 各 Issue の補足

- **R1b-00**　entry は `RULE_EVALUATE_NODE_TYPE`（`'draflow.ruleEvaluate'`）だけを公開する。次の内容で実施した。
  - `package-check.mjs` は rule-node も pack し、全パッケージを入れた空ホストから import できること、`standardNodes` に含まれないことを確かめる。
  - `@draflow/rules` だけの consumer の検査（R1a-04）は変えていない。rules を単独で入れたときに rule-node や core が入らないことも、引き続きこの検査で確認される。
  - 境界試験（`packages/rule-node/test/boundary.test.ts`）は次を検査する。
    - 実行時依存が core と rules だけであること
    - core からは `import type` / `export type` だけで読むこと
    - 時刻・乱数・IO・ホストのグローバルを参照しないこと
    - 他のパッケージ（rules と apps/server を含む）が rule-node に依存しないこと
  - 空ホストでノードを登録して評価する検査と、単体バンドルのサイズ予算は、ノードができる R1b-02 で加える。
- **R1b-01**　`NodeType` に `errorModes?: readonly OnErrorMode[]` を加えた。Rule Evaluate は `['errorOutput']` を宣言する。`errorOutput` は error 出力にエラーの item を送り、`Matched` には何も流さないので安全である。次の内容で実施した。
  - 省略時は今までどおり、すべてのモードを許す。`'stop'` は宣言の有無にかかわらず常に許す。既定値であり、item を流さないため。
  - `validateWorkflow` は、宣言外のモードを `ON_ERROR_UNSUPPORTED`（path `settings.onError`）のエラーにする。`ExecutionEngine.run` は開始時にこの検証を通すので、そのような Workflow は実行されない。
  - 多重の防御として、`resolveNodeSettings(node, nodeType)` も宣言外のモードを `'stop'` に解決する。engine は node type を渡して呼ぶ。node type を渡さない呼び出し（element の設定画面）の結果は変わらない。
  - apps/server の公開 preview と、補償・取り込みの判定は、`node.settings.onError` を直接読む。これらは変えていない。宣言外のモードを持つ Workflow は、公開できても実行の開始時に拒否されるため、安全側に倒れる。
  - element の On Error の選択肢を node type の宣言で絞る変更は、この delta に含めない。宣言を持つノードがエディターに載る時点（R1c 以降）で加える。
- **R1b-02a**　固定参照を Workflow JSON だけで決めるために加えた。`noExpression` はエディターの表示だけを決める指定で、engine は `=` で始まる値を評価する。HTTP ノードの `authentication` は `noExpression` だが、動的な値を公開 preview が `runtime` として扱う機能があり、`=none` のような式を含まない値は `none` に展開される。このため `noExpression` の意味は変えず、新しい指定を足した。
  - `literal: true` のパラメーターは、engine が評価せずに値を複写して返す（既定値も同じ）。
  - `validateWorkflow` は、値のどこかに `=` で始まる文字列があれば `LITERAL_PARAMETER_EXPRESSION`（path `parameters.<name>`）のエラーにする。実行の開始時に拒否される。
  - 既存のパラメーターは `literal` を使っていないので、挙動は変わらない。
  - `literal` を付けられるのは、いちばん外側のパラメーターだけである。collection の中の field に付けても、collection を読むと中身が評価されてしまう。このため `NodeRegistry.register` は、入れ子の field に `literal` がある node type を拒否する。collection 全体を `literal` にすれば、中の field はすべて評価されない（Codex レビューの指摘）。
- **R1b-02**　fixture は R1a の `evaluation.json` を流用せず、ノードの観点の少数のケースを持つ。評価の意味は R1a の試験で固定済みであり、ここではアダプターの責務（解決・射影・振り分け・エラー）を試験する。
- **R1b-03**　企画書 13.2 の期限変更ルール（`delayDays` から `approvalRoute`）を使い、Prood を使わずに合成データで実行する。I1a で Prood のワーカーに登録するときは、`prood-worker.mjs` の registry に1行足すだけで済むことを確かめる。

## Phase 8.4 への適用可否（R1b-04 で確定する。現時点の見立て）

Prood の自動化ルールの「もし」は `from` / `to` / `ifUnassigned` で、Prood がタスクイベントの outbox を配送に振り分けるとき（`routeTaskEvent`）に評価する。一致しなければ、配送を `condition` の理由付きで保留として記録する。Draflow には一致したものだけが届く。

- **表現できるか**　`from`/`to` は文字列 ID の `eq`、`null` 指定は `isNull`、`ifUnassigned` は担当者の `isNull` で表せる。「変更前と変更後が異なる」は field 同士の比較で、strict/1 にはない。ホストが `changed` のような真偽値を射影すれば表せる。
- **どこで評価するか**　条件は Prood のトランザクションの中で、配送するかどうかを決めるために使われる。Rule Evaluate ノードに移すと、すべてのイベントを Draflow に配送してから捨てることになり、Prood の保留記録（`condition`）が消える。このため Phase 8.4 の「もし」には、Workflow ノードではなく、Prood が `@draflow/rules` を直接呼ぶ形が合う。ノードの利用者は I1a の経路選択（企画書 13.2 の手順2）になる。
- **移行**　企画書のとおり、置き換えるなら旧条件の意味を回帰データで固定してから移す。自動変換はしない。Prood 側の作業なので R1b の実装には含めない。

## 検証コマンド

```bash
pnpm typecheck
pnpm test
pnpm build
pnpm size
pnpm package:check
```

R1b-03 では、`apps/server` の試験を CI と同じ手順で実行する。

## 互換性への影響

- `standardNodes` と既存ノードは変えない。Rule Evaluate を登録していないホストで、このノードを含む Workflow は今までどおり未知の node type として拒否される。
- R1b-01 は `NodeType` に任意のプロパティを1つ足す。宣言のないノードの挙動は変わらない。
- `@draflow/rules` の公開 API と実行時依存 0 は変えない。

## R1b でやらないこと

- Designer・Simulator（R1c）
- Workflow エディターでの Rule の選択 UI（`loadOptions` 等）
- 定義の保存・公開管理（R2）
- Prood への組み込み（I1a、P1）
- Approval ノード（H1a）
- `conditionsWithValues` の trace
- digest の算出

## 未決事項

- `resultField` の既定値 `rule` が、既存の item のキーと衝突したときは上書きする（Set と同じ）。衝突をエラーにするかは R1b-02 のレビューで決める。
- resolver の結果をホストがキャッシュするかは、ホストの判断とする。ノードは実行ごとに1回呼ぶ。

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

## ノードの契約（R1b-02 で実装）

```ts
import { createRuleEvaluateNode } from '@draflow/rule-node';

registry.register(createRuleEvaluateNode({
  // 公開済みの不変 revision を返す。無ければ undefined。latest を返してはならない。
  resolve: (ref: { id: string; revision: number }, signal: AbortSignal) =>
    ResolvedRuleDefinition | undefined | Promise<ResolvedRuleDefinition | undefined>,
  limits?: Partial<RuleLimits>,   // ホストが設定する。Workflow の作成者は解除できない（企画書 6.5）
}));
```

- **type**　`draflow.ruleEvaluate`、version 1、category `flow`、`externalEffect: 'none'`、`errorModes: ['errorOutput']`（R1b-01）。
- **パラメーター**
  - `ruleId`（string、必須）、`revision`（number、1以上、必須）、`contentDigest`（string、必須）。いずれも `literal`（R1b-02a）とし、評価しない
  - `inputs`：入力 field ID から値への JSON オブジェクト（任意、既定 `{}`）。値は式にでき、item ごとに評価する。式の評価はキーを変えないので、field ID は式にならない。`literal` にしないのは、`literal` の検証が値の中の式も拒否するため
  - `trace`：`none` / `conditions`（既定 `conditions`、`literal`）
  - `resultField`：結果を入れるキー（既定 `rule`、`literal`）。空文字と `__proto__` 等は `invalid_node_parameter`
- **解決**　ノードの実行ごとに1回 resolver を呼ぶ。次のときは評価せずにエラーにする。
  - `invalid_rule_reference`：`ruleId`・`revision`・`contentDigest` の型が正しくない
  - `rule_not_found`：resolver が undefined を返した
  - `rule_definition_invalid`：返った定義がホストの上限で検証を通らない。検証は plain data だけを読むので、その後の読み出しでホストのコードは動かない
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
- **invalid**　1件でも `invalid` があれば、ノード全体を失敗にする（`rule_input_invalid`）。エラーの message は item の位置と issue の code・reason・path・field を持ち、入力値は持たない。item ごとに一部だけ流すことはしない。
- **エラー**　`RuleEvaluateError`。message は `<code>: <説明>` の形で、`code` と `issues` も持つ。core の `serializeError` は message だけを保存するので、error 出力と実行台帳には message が残る。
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

- **G0-02b**　R1b-00〜R1b-04 の実装と判断を踏まえて、[ADR 0002](adr/0002-rule-node.md) に記録した。パッケージの境界と依存の向き、ノードの契約、core の2つの拡張（`errorModes`・`literal`）、検討した代替案を含む。ADR 0001 の依存の向きは、既存のパッケージについては変えず、rules を import してよいのは rule-node だけとした。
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
- **R1b-02**　fixture は R1a の `evaluation.json` を流用せず、ノードの観点の少数のケースを持つ。評価の意味は R1a の試験で固定済みであり、ここではアダプターの責務（解決・射影・振り分け・エラー）を試験する。次の内容で実施した。
  - 試験（`packages/rule-node/test/node.test.ts`）は core の `ExecutionEngine` で Workflow を実行する。
    - 2出力への振り分けと `json.rule`。trace に値が入らないこと
    - binary と `pairedItem` の保持
    - 射影（対応付け・同名の property・宣言外のキーを読まない・undefined は欠落）
    - 各エラー。どのエラーでも何も流れないこと、message に入力値が載らないこと
    - error 出力への送出
    - `continue` と、式による参照の固定が検証で拒否されること
  - 任意の field に比較演算子を書くと、欠落時は strict/1 では invalid になる。試験の Rule は `hasField` で守っている。Prood の Rule を書くときも同じ注意が要る。
  - `package-check.mjs` の空ホストは、tarball から rule-node を登録し、Manual → Set → Rule Evaluate で企画書の期限変更ルールを評価して `Matched` に流れることを確かめる。公開型 `RuleEvaluateResult` も型検査で使う。
  - サイズは、rules を external にしたノード自身のコードで 1.74 KB gzip だった。予算は +20% の 2.1 KB とし、`size-report.mjs` に固定した。同じ検査で、core のコードがバンドルに入らないこと（型だけの依存）も確かめる。
- **R1b-03**　企画書 13.2 の期限変更ルール（`delayDays` から `approvalRoute`）を使い、Prood を使わずに合成データで実行する。I1a で Prood のワーカーに登録するときは、`prood-worker.mjs` の registry に1行足すだけで済むことを確かめる。次の内容で実施した（`apps/server/test/rule-node.test.mjs`、SQLite）。
  - 試験のホストは、`standardNodes` に `createRuleEvaluateNode({ resolve })` を `register` で1つ足すだけで登録する。`prood-worker.mjs` と同じ形で、I1a ではここに1行足せばよい。
  - 公開済み Workflow から実行し、`host.history` に残ったノードの出力で振り分けを確かめる。ホストに revision 3 と 4 があっても、resolver には固定した 3 だけを問い合わせる。
  - 公開 preview は Rule ノードの先の両方の分岐まで辿り、Rule ノード自身の外部作用は出さない。
  - Workflow JSON の往復（`parseWorkflow`・`serializeWorkflow`）で、固定参照のパラメーターは変わらない。
  - Wait で止まった実行を、ホストを閉じて開き直したあとに再開すると、同じ revision 3 で評価して同じ振り分けになる。ノードを登録していないホストは、その台帳を開けない（`requires draflow.ruleEvaluate@1`）。
  - 再開時にホストが revision 3 を持っていなければ、revision 4 を使わずに `rule_not_found` で実行が失敗し、どちらの分岐にも流れない。
  - invalid な入力は実行を失敗させ、台帳に残るエラーに入力値は入らない。
  - apps/server のソースは変えていない。試験のために `@draflow/rule-node` を devDependencies に加えた。境界試験が見るのは dependencies・peerDependencies・optionalDependencies とソースの import なので、apps/server がこのパッケージに依存しないという規則は保たれる。

## Phase 8.4 への適用可否（R1b-04 で確定）

結論：**Phase 8.4 の「もし」は Rule Evaluate ノードに移さない。Prood が `@draflow/rules` に置き換えることも、R1b では行わない。** ノードを最初に使うのは I1a の経路選択（企画書 13.2 の手順2）である。根拠は Prood `47ab504` の実装と、strict/1 での試算である。

**Prood が条件を評価する場所。** 「もし」は `from` / `to` / `ifUnassigned` の閉じた語彙で、Prood が次の3か所で、いずれも自分のトランザクションの中で評価する（`packages/application/src/automation.ts`、`work/automation-use-cases.ts`）。

| 場所 | 評価の内容 | 不一致のとき |
| --- | --- | --- |
| 配送の振り分け（`routeTaskEvent`） | イベント種別、変更前後が異なること、`from`・`to`、`ifUnassigned` | 配送を `condition` の理由付きで記録し、実行しない |
| 試運転 | 同じ `matchesTrigger` をサンプルイベントに適用 | `trigger-or-condition` でスキップを表示 |
| 準備と適用の直前（`evaluate`。`prepareAutomation`・`executeAutomation` から呼ぶ） | タスクの現在の担当者で `ifUnassigned` を、タスクの版と一緒にもう一度確かめる | `skipped`（人が先に担当者を決めた場合） |

3つめは、Phase 8.3 の「期待フィールドを業務更新と原子的に照合する」の実装である。条件の一部は業務 DB の現在の値に対して、更新と同じトランザクションで評価しなければならない。Draflow の Workflow ノードはこの位置で評価できない。

**表現できるか。** strict/1 で表せる。ただし、Prood の意味に合わせるには次の2点が要る。いずれも `packages/rules/dist` で確かめた。
- **変更前と変更後が異なること。** field 同士の比較は strict/1 にないので、ホストが `changed` のような真偽値を射影する。
- **`to`（`from`）が null の値に当たる場合。** Prood の `to !== after` は、変更後の値が null なら「一致しない」としてスキップする。strict/1 の `eq` は、null に当たると `invalid`（`null_value`）を返す。Prood と同じ意味にするには、`isNotNull` を前に置いて守る必要がある。

  例えば「状態がレビュー待ちに変わり、担当者が空」の定義は `all: [changed eq true, statusAfter isNotNull, statusAfter eq 'review', assigneeAfter isNull]` で、4つの場合（一致・担当者あり・変更なし・変更後 null）すべてで Prood と同じ結果になった。守りを省くと、変更後 null の場合が `invalid` になる。

**判断。**
- **ノードに移さない。** 振り分けと適用直前の判定が Prood のトランザクションから外れ、保留記録（`condition`）と原子的な再確認が失われる。
- **Prood が純粋 API に置き換えることも、今は行わない。** 語彙は3項目でテンプレートから選ぶだけであり、置き換えても利用者に見える改善がない。一方で、null の扱いの違いを回帰データで固定する作業が要る。
- **見直す時期。** Prood が利用者定義の条件（任意の field・演算子）を加える時点で再検討する。そのときは、企画書のとおり、旧条件の意味を回帰データで固定してから移す。自動変換はしない。上の守りの書き方が、その回帰データの出発点になる。

## 上限の既定値（R1b-04 で確定）

結論：**R1a の既定値をそのまま据え置く**（[R1a 計画の表](rules-r1a-plan.md)）。

| 利用者 | 条件の総数 | 入力の field 数 | 定義のサイズ | 入力の値 |
| --- | --- | --- | --- | --- |
| I1a の期限変更ルール（企画書 6.3） | 2（`all` と葉1つ） | 1（`delayDays`） | 約 0.6 KB | 整数1つ |
| Prood の「もし」を strict/1 で書いた場合 | 最大で約 7（`all` と、変更・`from`・`to` とその守り・担当者の葉） | 最大で約 5 | 約 0.6 KB | ID 文字列（数十文字）と真偽値 |
| 既定の上限 | 256 | 128 | 64 KiB | 文字列 4,096 文字、入力 64 KiB |

- 実際の利用は上限より2桁ほど小さい。上限を下げても、守れるものはほとんど増えない。最悪の 256 条件でも評価は 1 回 0.2 ms 程度（R1a-04）で、時間の面でも余裕がある。
- 入力の上限 64 KiB は、Draflow が受け付ける業務配送の提案の上限（`apps/server/src/business.ts` の 65,536 バイト）と同じである。配送された提案をそのまま入力にしても、上限の違いで落ちることはない。
- 小さくしたいホストは、`createRuleEvaluateNode({ limits })` で下げられる。上限は Workflow の作成者や Rule の定義からは変えられない。
- 利用者定義の条件や決定表（R2）が入り、実データが変わった時点で見直す。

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

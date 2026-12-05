# I1b 計画　再利用検証（第二業務）

対象は Draflow main `26a66d5`（I1a-05 のマージ後）と Prood `4e3c0ce`（着手時の CI の `prood-integration` の固定コミット。I1b-03-P で `5b9908a` に上げた）。機能拡張企画書 v0.3 の I1b（第13.1節、第4.2節の `state`、第8章の末尾）を実装単位に分解する。

I1b の到達点は次のとおり。

- 期限変更とは別の業務（第二業務）が、I1a と同じ Draflow の部品だけで動く。部品とは、ワーカー、承認ノード、ホスト業務コマンドのノード、Rule Evaluate、run を越える副作用キー、適合試験キットである。
- 期限変更に固有の型・状態・権限が、Draflow の配布物とキットの契約に入っていない。I1a で入り込んだものは、この計画で取り除く（[第2節](#2-i1a-が残した期限変更固有の部分)）。
- `state` を独立パッケージにするかを判断する。I1a の D-I5 で先送りした「Workflow の状態一般を Prood に配送する仕組み」も判断する。どちらも結果を記録する。

**担当の分け方は I1a と同じである。**
- **Prood：** 業務記録・承認記録・適用を持つ（PO 決定 D1）。
- **Draflow：** 一般化、キットの契約、参照 workflow、縦断試験を受け持つ。
- **進め方：** Prood に求めることは、キットの契約と case として Draflow 側で先に定め、テスト用ホストで完了させる。その後、同じ試験を Prood に流す（I1a 計画の第5節）。

## 1. 着手時点の確認（2026-12-05）

| 対象 | 状態 |
| --- | --- |
| I1a | 完了。縦断試験・障害試験・ワーカーの試験・U-01 が、Prood `4e3c0ce` の上で SQLite と PostgreSQL の両方で `skipped` なしで通る（[I1a 計画](i1a-plan.md)） |
| H1b | 完了。Draflow 側は #76〜#79。Prood は P1 で複数人承認の 12 case に合格した（I1a 計画の第1節）。Prood のドメインには `single`・`all`・`any` のモードがある |
| キット | 0.2.0。実行時の依存はない。Prood はこの tarball を、ローカルパッチ0件で取り込んでいる（I1a-05） |
| `@draflow/rules/state` | I1a-02 で `@draflow/rules` の subpath に置いた。使っているのは Draflow の試験だけで、Prood は import していない（Prood `4e3c0ce` の `packages`・`apps` に `planTransition` も `@draflow/rules` もない） |
| Prood の MCP | `/mcp` で 40 以上のツールを提供する。うち書込みのツール（`update_task`・`move_task`・`purge_trash_item` など）は `prood:write` を要求する。MCP からの操作は `actorType: "agent"`・`channel: "mcp"` で記録される（Prood `packages/application/src/mcp.ts`） |

## 2. I1a が残した期限変更固有の部分

**調べ方：** Draflow `26a66d5` の `packages/*/src` と `apps/server/src` で、期限変更の語彙（`dueChange`・`dueOn`・`delayDays`・`calendar`）を探した。

**公開パッケージ：** `core`・`nodes`・`runtime`・`human-task`・`host-command`・`rules`・`rule-node` には、例示のコメントしか残っていない。

**それ以外：** 業務固有の前提が残っていたのは、サーバーのワーカーとキットである。

| 対象 | 現状 | I1b での扱い | 分類 |
| --- | --- | --- | --- |
| ワーカーの起動先 | `WorkflowWorker` の `start` は、workflow と trigger を1組だけ持つ（`apps/server/src/workflow-worker.ts:74`）。同じホストの2つ目の業務を起動できない | 業務の種類から起動先を選ぶ（[D-B2](#d-b2起動先の選び方)） | 小さな拡張 |
| 起動の検証 | `requestedItems` が `delayDays` を必須にしている（`workflow-worker.ts:130`）。期限変更以外の申請は `invalid` で捨てられる | 必須を外す。ワーカーが確かめるのは `operationId` だけにする。業務の値の検証は workflow とホストが持つ | 修正 |
| キットの `OperationRequested` | `previousSubject`・`requestedSubject` は文字列（期限の `YYYY-MM-DD`）で、`delayDays` は必須である（`packages/host-conformance/src/contract.ts:130-147`）。テスト用ホストは日数を自分で計算する（`test-host.ts:614`） | 業務の種類・申請内容・ホストが算出した事実に一般化する（[D-B3](#d-b3キットの契約の一般化キット-030)） | 設計判断 |
| キットのコマンド | 契約は `apply`・`close`・`record` の意味を文書で決めている（`contract.ts:150-165`）。`HostCommandPort` 自体は種類を文字列で受ける汎用の形 | `apply`・`close` は、operation の一生に共通の語彙として残す。`record` も外部への反映一般の記録として残す。第二業務で足りることを試験で確かめる | 確認 |
| `prood-worker.mjs` | 起動先の既定値が `due-change`・`request` で、環境変数で1組だけ変えられる（`apps/server/src/prood-worker.mjs:55`） | D-B2 の対応表を受け取れるようにする。既定値は移行の間だけ残す | 小さな拡張 |
| 承認対象の数 | キットも参照 workflow も、対象は1件（`resourceType`・`resourceId`）である | 第二業務が複数の対象を持つ場合は、[D-B1](#d-b1第二業務po) の案 A のとおり、対象ごとの版の照合をホストの責務としてキットの case にする | D-B1 次第 |
| `state` | `@draflow/rules/state` の subpath | [D-B4](#d-b4state-の独立パッケージ) で判断する | 判断 |
| Workflow の状態の配送 | D-I5 で I1b 以降に送った | [D-B5](#d-b5workflow-の状態一般の配送) で判断する | 判断 |

## 3. 決めること

推奨案を先に書く。PO の判断が要った D-B1 は、2026-12-05 に案 A で確定した。D-B2〜D-B5 は推奨案で進め、異論があればレビューで直す。

### D-B1　第二業務（PO）

企画書は「AI（MCP）操作の承認」を第二業務の第一候補とし、v0.3 の参照業務の選定では「複数対象の承認内容版の設計が重く、初期向きでない。I1b 以降の候補」と書いている。I1b はその重い部分を確かめる場所である。

- **推奨（案 A）：** Prood 上の「エージェントの変更セットの承認」。
  - **申請：** エージェントが MCP から複数タスクの変更（状態・担当者・期限。1回で 20 件まで）を一つの変更セットとして申請する。Prood のポリシーが承認を求める場合は、すぐに適用せず operation として保留する。
  - **適用：** 承認されたら、Prood が変更セット全体を1つのトランザクションで適用する。
  - **確かめられること：**
    - 対象が複数ある。
    - 申請者がエージェントで、その委任元が人である。
    - 期限変更とは別の Rule、別の承認ポリシー、別のコマンド入力を使う。
  - **stale の扱い：** 申請後に対象のどれか1件でも変わったら、`stale_subject` で拒否し、1件も適用しない。
  - **期限変更と変えないもの：** Draflow 側の承認ノード・コマンドノード・ワーカーは、期限変更と同じものを使う。
- **案 B：** MCP の単一操作の承認。例は `purge_trash_item`（エージェントによる完全削除）。
  - 利点：Prood 側の作業は小さい。
  - 欠点：対象は1件で、申請内容が期限以外になるだけである。企画書が重いとした複数対象の承認内容版を確かめられない。
- **案 C：** Prood 以外のホストでの第二業務。
  - 欠点：既存のホスト候補がない。Draflow の中に業務ホストを作ることは、企画書第4.2節（テスト用ホストを業務の参照実装にしない）に反する。
  - 扱い：実際のホストが現れるまで送る。

- **確定（2026-12-05、PO）：** 案 A で確定した。案 B は採らず、案 C は範囲外とする。

案 A で Prood が持つもの（変更セットの保存、承認者が見た内容の snapshot、対象ごとの版の照合、MCP のツール）は、[第6節](#6-prood-との契約)で契約にする。

### D-B2　起動先の選び方

- **推奨：** `operation.requested` の payload に、ホストが決める業務の種類 `operationType`（例：`task.dueChange`・`agent.taskChangeSet`）を持たせる。`WorkflowWorker` は `routes: { [operationType]: { workflowId, triggerNodeId } }` で起動先を選ぶ。
  - 対応表にない種類は `ignored`（理由付き）で confirm し、再配送させない。
  - 移行の間だけ、`operationType` のない配送は従来の `start` で起動する。Prood が新しい payload を出すまで、CI の `prood-integration` が落ちないようにするためである。
- **退けた案：**
  - 業務ごとに `eventType` を足す。キットの配送の型が、業務を足すたびに閉じた union として増える。
  - 1つの workflow の中で種類ごとに分岐する。業務ごとに公開・有効化・redrive を分けられない。

### D-B3　キットの契約の一般化（キット 0.3.0）

- **推奨：** `OperationRequested` を次の形にする。

  | 項目 | 内容 |
  | --- | --- |
  | `tenantId`・`operationId` | 変えない |
  | `operationType` | D-B2 |
  | `resourceType`・`resourceId` | 主な対象。変更セットでは、Prood が決めるプロジェクトなど |
  | `subject` | 申請内容（JSON object）。期限変更は `{ previousDueOn, requestedDueOn }`、変更セットは対象ごとの変更の配列 |
  | `subjectContentVersion` | 申請内容の版。変えない。対象ごとの版はホストの内部に持ち、キットは観測できる振る舞い（どれか1件が変われば `stale_subject`）だけを求める |
  | `facts` | ホストが算出した、Rule の入力になる値（JSON object）。期限変更の `delayDays` はここに移る。変更セットでは対象の件数など |

- **型の変化：** Draflow 側の型から `delayDays`・`previousSubject`・`requestedSubject` がなくなる。
- **参照 workflow：** I1a の参照 workflow は、Rule Evaluate の `inputs` で `delayDays` を `facts` から取る。Prood が公開した Rule `due-change.long-delay-route` revision 1 は、入力が `delayDays` のままなので変えなくてよい。
- **版：** 破壊的変更なので、キットの版は 0.3.0 にする。
  - 新しい case は、I1a と同じく capability で `skipped` にできる形で入れる。Prood が実装するまで、Draflow の CI を止めない。
  - Prood は I1a-05 と同じ手順で tarball を差し替える。
- **退けた案：** `delayDays` を残し、変更セット用の項目を横に足す。業務を足すたびにキットの型が増え、I1b の確認したいことに反する。

### D-B4　`state` の独立パッケージ

- **推奨：** I1b の実装を終えてから、次の基準で判断し、この計画に記録する（I1b-05）。
  - 第二業務の状態（Pending・Approved・Applied・Stale・Rejected・Expired・Canceled）を、`planTransition` の定義だけで書けるか。API の変更が要るか。
  - Rules と別に版を上げる必要が出たか。
  - Rule の評価器なしで使いたい利用者がいるか。
- **今の見込み：** subpath のままにする。
  - `planTransition` の guard は Rule の評価器を使うので、パッケージを分けても依存はなくならない。
  - 今の利用者は Draflow の試験だけである。
- **パッケージにする場合：** 公開する入口とサイズの予算を、その時点で決める。
- **判断（I1b-05、2026-12-05）：独立パッケージにしない。** `@draflow/rules/state` の subpath のままにする。基準ごとの結果は次のとおり。
  - **第二業務を書けるか：** 書けた。変更セットの状態（Pending・Approved・Applied・NotApplied・Rejected・Expired・Canceled）を `draflow.state` の定義として書き、`planTransition` で全遷移を計画できる（`packages/rules/test/fixtures/change-set-state.json`、`state.test.ts` の「a second business」）。適用の可否は、変わった対象の件数と委任元のユーザーが有効かという host の事実を guard が読む。定義の形式も `planTransition` の API も変えていない。
  - **Rules と別に版を上げる必要：** なかった。I1b の間、`packages/rules/src` は1行も変わっていない（I1b 着手時の `26a66d5` から）。
  - **評価器なしで使いたい利用者：** いない。Prood（`5b9908a`）の `packages`・`apps` に `planTransition` も `@draflow/rules` もない。Prood は申請の状態を自分の記録で持ち、Draflow の `state` を使っていない。今の利用者は Draflow の試験だけである。
  - **見直す条件：** Rule の評価器を使わない guard の利用者が現れたとき、または `state` だけ版を上げる変更が要るとき。そのときは別の計画で、入口とサイズの予算を決める。

### D-B5　Workflow の状態一般の配送

- **推奨：** 作らない。I1b-05 で「範囲外」として閉じる。
- **理由：**
  - 案 A でエージェントと承認者が知りたいことは、申請・承認・適用の状態である。いずれも Prood の記録から Prood が表示できる。
  - 外部への反映の結果は、I1a の D-I5 のとおり `record` コマンドで Prood に届く。
- **作る場合：** 第二業務の試験で、Prood の記録だけでは表示できない状態が見つかったときに限る。そのときは別の計画にする。
- **判断（I1b-05、2026-12-05）：作らない。範囲外として閉じる。** 第二業務の試験で、Prood の記録だけでは表示できない状態は見つからなかった。
  - **申請者と承認者が見る状態：** Prood の記録から Prood が表示している。変更セットの申請（`GET /api/v1/change-set-requests`）は `pending`・`approved`・`applied`・`notApplied`・`rejected`・`expired`・`canceled` を持ち、U-02 の受信箱は対象ごとの変更前後と snapshot を出す。いずれも Prood の承認記録・operation・業務記録から作られ、Draflow からの配送を待たない。
  - **Draflow の run の状態：** run の待ち・review・再送は、Draflow の operator が見るもので、申請者や承認者に見せるものではない。operator は Draflow の operator console で見る。
  - **外部への反映：** I1a の D-I5 のとおり `record` コマンドで Prood に届く。変更セットには外部への反映がない。
  - **見直す条件：** 業務の利用者に見せるべき状態のうち、Prood の記録から作れないものが出たとき。そのときは別の計画にする。

## 4. 参照 workflow

縦断試験の fixture（`apps/server/test/fixtures/i1b/`）に置く。I1a の `due-change.mjs` と同じく、テスト用ホスト用の値と Prood 用の値（Rule の digest）を分ける。

```text
Event(operation.requested, operationType: agent.taskChangeSet)
  → Rule Evaluate(agent-change.route@1, inputs: targetCount = facts.targetCount)
      ├─ Matched     → Approval(step: reviewer, policy: agent-change.workspace-admin)
      ├─ Not matched → Approval(step: reviewer, policy: agent-change.project-lead)
      └─ error       → 処理エラーで停止
  Approval の出力
      ├─ approved → Host command(apply) ─┬─ succeeded → 通知 mock（適用）
      │                                  └─ refused（stale_subject・forbidden など）→ 通知 mock（不成立）
      └─ rejected / expired / canceled → Host command(close, reason: 決定の結果) → 通知 mock（結果ごと）
```

- 外部カレンダーへの反映はない。第二業務は `record` を使わない。
- 期限変更の参照 workflow と同じワーカー・同じ台帳で動かす。それぞれの申請が、自分の workflow だけを起動することを確かめる。
- 方針の承認者は合成ユーザーで、委任元のユーザーを含めない。

## 5. Issue の分け方

I1a と同じく、末尾が `T` の Issue はテスト用ホストに対して進め、Prood を待たない。末尾が `P` の Issue は、Prood が契約を実装してから同じ試験を流す。

| Issue | 内容 | 担当 | 依存 | 完了条件 |
| --- | --- | --- | --- | --- |
| I1b-00 | 本計画 | Draflow | なし | レビューで合意される。D-B1 は PO が案 A に決定済み（2026-12-05） |
| I1b-01 | ワーカーの一般化：`delayDays` の必須を外し、D-B2 の `routes` を足す。業務語彙の境界試験 | Draflow | I1b-00 | 既存の I1a・ワーカー・Phase 8 の試験が同じ結果で通る。公開パッケージと `apps/server/src` に期限変更の語彙がないことを試験で確かめる。例外は `prood-worker.mjs` の移行用の既定値だけで、その例外も試験に明記する。**完了。** `WorkflowWorker` の `routes`（`start` は種類のない配送用で省略可）、`prood-worker.mjs` の `DRAFLOW_WORKFLOW_ROUTES`、`apps/server/test/business-vocabulary.test.mjs`、`i1a-worker.test.mjs` の経路の試験 |
| I1b-02 | キット 0.3.0（D-B3）と、テスト用ホストでの実装。第二業務の合成版（複数対象、対象ごとの版の照合）を含む | Draflow | I1b-01 | 期限変更の case が新しい形で通る。第二業務の case（どれか1件が変われば `stale_subject` で何も適用しない、同じ `commandId` の再送、委任元の権限の喪失）がテスト用ホストで通る。欠陥のあるホストの試験を足す。`package:check` が 0.3.0 の tarball を作る。**完了。** キット 0.3.0：`OperationRequested` は `operationType`・`subject`・`facts` を持つ。capability `changeSets` と 6 件の case（`change-set-cases.ts`）。参照 workflow は `facts.delayDays` と `subject.requestedDueOn` を読む。Prood がまだ I1a の形で送る間は、試験の Prood driver と U-01 の試験（`i1aRequestsAsCurrent`）、`prood-worker.test.mjs`（`i1aPayload`）が読み替える。どちらも I1b-03-P で消す |
| I1b-03-T | 第二業務の参照 workflow と、縦断・障害試験。I1a の試験を新しい payload に合わせる | Draflow | I1b-02 | 第7節の B-01〜B-03 と B-05 が、SQLite と PostgreSQL の両方でテスト用ホストに対して通る。**完了。** 参照 workflow は `apps/server/test/fixtures/i1b/change-set.mjs`。試験は `i1b.test.mjs`（B-01、B-03）と `i1b-faults.test.mjs`（B-02、B-05）で、I1a の harness の driver をそのまま使う。harness は両方の参照 workflow を1つの台帳で有効にし、種類で振り分ける。Prood の driver は、conformance host に `changeSets` がない間（CI の固定コミット `4e3c0ce`）は I1b の試験を `skipped` にする。I1a の試験は I1b-02 から新しい payload で動いている。キットの `prepare` が用意する対象は4件なので、5件以上の経路は、配送の `targetCount` を数え上げて確かめる。Rule そのものの判定は Rule Evaluate node の試験が受け持つ |
| I1b-04 | Prood：第6節の契約の実装と、キット 0.3.0 の取り込み | Prood | I1b-02 のキット | キット 0.3.0 の case が Prood で `skipped` なしで通る。tarball はローカルパッチ0件。**完了（Prood #44・`5b9908a`）。** [第6節の合意](#prood-の実装i1b-04u-02完了)を参照 |
| U-02 | Prood：変更セットの承認画面（承認者が見た内容を表示し、snapshot を残す） | Prood | I1b-04 | 承認者が対象ごとの変更を確認して回答できる。I1b の完了条件に含める。**完了（Prood #44）。** Draflow の確認用の試験は `apps/demo/test/prood-u02.spec.mjs` |
| I1b-03-P | I1b-03-T の試験を Prood に流し、CI の Prood 固定コミットを上げる。移行用の `start` と既定値を消す | Draflow | I1b-04 | 同じ試験が Prood で、SQLite と PostgreSQL の両方で `skipped` なしで通る。**完了。** CI の固定コミットは `5b9908a`。I1a の形の読み替え（`i1aRequestsAsCurrent`・`i1aPayload`）、`WorkflowWorker` の `start`、`prood-worker.mjs` の既定値（`DRAFLOW_WORKFLOW_ID`・`DRAFLOW_TRIGGER_NODE_ID`）と業務語彙の試験の例外を消した。ワーカーは `operationType` のない申請を `invalid` で confirm する。`prood-worker.mjs` は `DRAFLOW_WORKFLOW_ROUTES` がなければ Phase 8 の業務 run だけを動かす。ワーカーの試験は、Prood の MCP のユースケースで出した変更セットを、Prood の `agent-change.route` で振り分けて適用する。U-01・U-02 の試験は Prood のアプリの開き方を `apps/demo/test/prood-app.mjs` で共有する |
| I1b-05 | D-B4・D-B5 の判断の記録。README の非目標と企画書との対応を更新する | Draflow | I1b-03-T | 判断と理由が本計画に書かれる。**完了。** D-B4 は subpath のまま、D-B5 は範囲外（第3節）。根拠の試験は `state.test.ts` の第二業務。README の非目標と、[企画書との対応](#8-企画書との対応)を更新した |

### 完了の定義

- **Draflow の I1b 完了：** I1b-01・02・03-T・05 が終わり、受入表のすべての項目がテスト用ホストで、SQLite と PostgreSQL の両方で通る。
- **I1b の完了：** I1b-04・U-02・03-P が終わり、同じ試験が Prood で `skipped` なしで通る。

## 6. Prood との契約

I1b-02 でキットの契約と case にした（キット 0.3.0）。Prood（Antigravity）は I1b-04 で実装した（[下記](#prood-の実装i1b-04u-02完了)）。

- **型と case の分け方：** キットの契約の型（`OperationRequested`・`ChangeSets` など）は業務を名指ししない。業務の名前は、参照業務の case とテスト用ホストだけが持つ（`REFERENCE_OPERATIONS`：`task.dueChange`・`agent.taskChangeSet`）。B-04 は、この分け方で満たす。
- **変更セットの形：** 変更は対象ごとの `{ resourceId, value }` で、`value` は対象の subject である（Prood でどの項目に当てるかは Prood が決める）。1回に 1〜20 件で、同じ対象を2回含めない。配送の `subject` は `{ agent, changes: [{ resourceId, previous, requested }] }`、`facts` は `targetCount` を含む。
- **観測の手段：** `changeSets.prepare(scene)` が、エージェントと4件以上の対象を用意する。`changeSets.edit` は対象1件の直接の編集、`changeSets.records` は対象の今の状態である。
- **適用：** 変更セットはコマンド port の `apply` で適用する。章9の `execute`（版を指定する人の操作）では扱わない。

| # | 契約 | キットでの形 |
| --- | --- | --- |
| 1 | **新しい payload。** 期限変更と変更セットの両方の `operation.requested` に、`operationType`・`subject`・`facts` を入れる（D-B3）。期限変更の `delayDays` は `facts` に移す | 配送の case |
| 2 | **変更セットの申請。** エージェントが MCP から出した変更セットを、ポリシーが承認を求める場合に operation として保留し、申請の確定と同じトランザクションで配送に積む。保留した変更セットは変えられず、変えるなら新しい申請にする | 配送の case、`subjectContentVersion` |
| 3 | **対象ごとの照合。** `apply` は、申請時に記録した各対象の版と現在の版を照合する。1件でも違えば `stale_subject` で拒否し、1件も適用しない。全件の適用は1つのトランザクションで行う | コマンドの case。テスト用ホストには対象を1件だけ編集する観測手段を足す |
| 4 | **適用する主体。** 申請時に Prood が固定した委任元のユーザーで実行する（I1a の D-I4 と同じ）。エージェント自身と委任元のユーザーは承認できない | コマンドの case（委任元の権限を失えば `forbidden`）、承認の case（自己承認の拒否） |
| 5 | **adapter。** `createDraflowHostAdapter` の形は変えない。`resolveRule` が `agent-change.route` も返す | キットの対象外 |
| 6 | **画面（U-02）。** 承認者が対象ごとの変更を見て回答できる。見た内容を snapshot として残す（企画書第7.5節の `immutableSnapshotRef`） | キットの対象外 |
| 7 | **キットの取り込み。** 0.3.0 の tarball を I1a-05 と同じ手順で差し替える | — |

### Prood の実装（I1b-04・U-02、完了）

Prood #44 が `5b9908a` で main に入った（2026-12-05）。Draflow はその報告を Prood の main で確かめ、I1b-03-P で CI の固定コミットにした。

- **キット：** `packages/vendor/draflow-host-conformance-0.3.0.tgz` は、Draflow `b7925ce` で `pnpm package:check --out` が作るものとバイト単位で同じである（84,657 バイト、sha256 `988e5fbad982ee8f35ca7fc0df0f9e8413caf4797ac503b01413d8786c3efa86`）。`localPatches` は空。キットの試験は SQLite と PostgreSQL で 67 件すべて通り、`skipped` はない。
- **payload：** `operation.requested` は D-B3 の形になった。変更セットは `resourceType: "changeSet"`、`resourceId` は operationId。Prood は、移行前に積まれた未確認の行も claim のときに新しい形に直す。
- **申請：** MCP ツール `request_task_change_set`（`prood:write`）。変更できる項目は状態・担当者・期限で、1〜20 件、同じタスクは1回まで。申請は承認待ちとして保留し、配送への追加と同じトランザクションで確定する。
- **承認と適用：** `allowedStepIds` は `["manager", "reviewer"]`。方針は `agent-change.workspace-admin` と `agent-change.project-lead`。`apply` は委任元のユーザーとして実行し、各タスクの `subjectContentVersion` と snapshot を照合する（削除されたタスクも不整合とする）。
- **Rule：** `resolveRule` は `agent-change.route` revision 1 も返す。`contentDigest` は `sha256:34fb4a031aa016bbfa922c20278d74f677bedc227314a11b59de68f29e84752c`。5件以上は `workspaceAdmin`。この閾値は Draflow が依頼で提案し、Prood が採った。
- **U-02 の画面：** 受信箱の変更セットの行で「Review changes」を開くと、snapshot の参照（`asn_*`）と、タスクごとの変更前後の表（Task・Field・Before・After）が出て、Approve・Reject で回答できる。
- **U-02 の HTTP API：**
  - `GET /api/v1/approval-requests?workspaceId=…`：変更セットの行に `operationType`・`agent`・`reason`・`targetCount`・`immutableSnapshotRef`・`snapshotDigest`・`changes` が付く。
  - `GET /api/v1/approval-requests/:requestId?workspaceId=…`
  - `POST /api/v1/approval-requests/:requestId/answer?workspaceId=…`：応答に `immutableSnapshotRef` が付く。委任元のユーザーの回答は 403。
  - `GET /api/v1/approval-snapshots/:snapshotId?workspaceId=…`
  - `GET /api/v1/change-set-requests?workspaceId=…` と `GET /api/v1/change-set-requests/:operationId?workspaceId=…`：状態は期限変更と同じ値（`pending`・`approved`・`applied` など）。
- **Draflow 側の確認（I1b-03-P）：** Prood `5b9908a` の上で、I1a・I1b の縦断と障害の試験、ワーカーの試験、U-01・U-02 が、SQLite と PostgreSQL の両方で `skipped` なしで通る。

## 7. 受入の対応

| ID | 内容 | 確かめる Issue |
| --- | --- | --- |
| B-01 | 第二業務の正常・却下・期限切れ・取消が、一つの業務履歴として追跡できる。承認・申請状態・対象の状態が対応する | I1b-03-T、03-P |
| B-02 | 申請後に対象のどれか1件が変わると `stale_subject` で拒否し、1件も適用しない。応答喪失・停止・redrive から、同じ操作を一度だけ適用する | I1b-02、03-T、03-P |
| B-03 | 期限変更と第二業務が同じワーカー・同じ台帳で並んで動き、互いの workflow を起動しない。対応表にない種類は `ignored` で confirm される | I1b-01、03-T、03-P |
| B-04 | Draflow の公開パッケージ、`apps/server/src`、キットの契約に、業務固有の語彙と型がない（企画書の I1b の完了条件） | I1b-01、02 |
| B-05 | エージェントと委任元のユーザーは承認を成立させられない。Draflow の operator・admin も、resume・redrive で成立させられない（X-10） | I1b-02、03-T、03-P |
| P-01 | SQLite と PostgreSQL で同じ結果 | I1b-03-T、03-P |
| U-02 | 変更セットの承認画面と snapshot | U-02（Prood） |
| — | `state` の独立パッケージ（D-B4）と Workflow の状態の配送（D-B5）の判断 | I1b-05 |

I1a と同じく、拒否された要求では、業務レコード、承認の確定結果、成功用の outbox、外部 mock の副作用が変わらないことを各試験で確かめる。

## 8. 企画書との対応

機能拡張企画書 v0.3 の I1b に挙がっていることと、その結果を対応させる（2026-12-05、I1b-05）。

| 企画書 | 求めること | 結果 |
| --- | --- | --- |
| 第13.1節 I1b | 第二業務が、I1a と同じ Draflow の部品だけで動く | 満たした。エージェントの変更セットが、同じワーカー・承認ノード・ホスト業務コマンドのノード・Rule Evaluate・run を越える副作用キー・適合試験キットで動く。新しい部品はない（B-01〜B-03、B-05） |
| 第13.1節 I1b の完了条件 | 業務固有の型・状態・権限が、Draflow の配布物とキットの契約にない | 満たした。業務語彙の境界試験（`business-vocabulary.test.mjs`）に例外はない。キットの契約の型は業務を名指ししない（B-04、D-B3） |
| 第4.2節 `state` | 独立パッケージにするかの判断 | subpath のまま（D-B4） |
| 第8章の末尾 | Workflow の状態一般を host に配送する仕組みの判断（I1a の D-I5 で先送り） | 作らない（D-B5） |
| 第7.5節 `immutableSnapshotRef` | 承認者が見た内容を承認記録から参照できる | Prood が U-02 で実装し、Draflow の U-02 の試験が確かめる |
| — | SQLite と PostgreSQL で同じ結果 | テスト用ホストと Prood `5b9908a` の両方で確かめた（P-01） |

**I1b の状態：** Draflow 側（I1b-01・02・03-T・05）も Prood 側（I1b-04・U-02・03-P）も終わった。受入表の各項目は、テスト用ホストと Prood の両方で、SQLite と PostgreSQL の両方で `skipped` なしで通る。

## 検証コマンド

```bash
pnpm typecheck
pnpm test
pnpm build
node --test apps/server/test/i1b.test.mjs
DRAFLOW_TEST_POSTGRES=postgres://… node --test apps/server/test/i1b.test.mjs
PROOD_CHECKOUT=../Prood node --test --test-concurrency=1 apps/server/test/i1b.test.mjs
```

## 範囲外

- Prood 以外のホスト（D-B1 の案 C）
- 再割当・委任・差し戻し（H2）、State Designer（S2）
- 決定表と公開管理（R2）、条件ビルダー・シミュレーター・汎用 Inbox（R1c / U1）
- Draflow の組込みタスクストア（H1x）
- Draflow 自身が MCP サーバーになること。エージェントの操作を受けるのは Prood である

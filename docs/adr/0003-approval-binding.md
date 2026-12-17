# ADR 0003　承認 wait とホスト承認記録の結び付け（ADR-B）

- **状態**　採用（2026-12-01）。H1a-00〜H1a-05 で実装する。第10節（決定の理由）を H2-00 で追記し（2026-12-06）、H2-01 で実装した。
- **対象**　`packages/human-task`（`@draflow/human-task`）、`apps/server` の承認拡張、`packages/host-conformance`、`packages/core` の `SuspensionRequest` と `NodeType.pinnable`
- **関連**　機能拡張企画書 v0.3 第7章・第9章・第10章、[H1a 計画](../h1a-plan.md)（G0-03 の差分表を含む）、[H2 計画](../h2-plan.md)、[ADR 0002](0002-rule-node.md)

## 背景

企画書 v0.3 は、承認記録の正本をホスト（I1a では Prood）に置く（PO 決定 D1）。Draflow が担うのは次の3つである。

- 承認待ちの wait をホストの承認申請と結び付けること。
- ホストが確定した決定で、結果ごとの分岐に再開すること。
- 期限・取消・障害のすべての経路を、ホストの確定結果に合わせること。

Draflow は回答を受け取らず、承認者を認証しない。

G0-03 の差分表（H1a 計画）で、既存の資産について次のことが分かった。

- `continuations` は1 run に1行なので、同時に未解決の wait は既に1つに限られている。
- トークンで再開する経路（Webhook の `/resume`、運用 API の `resume`、CLI）は `waitInfo` を通る。`waitInfo` は `event` と `time` の wait だけを返す。
- 業務専用ホスト（Prood のワーカー）は、スケジュールを arm も tick もしない。
- 記録付き HTTP のキーは乱数で、内容からは導かない。
- ホストのイベントで、既存の run を再開する経路はない。
- `child`・`pages`・`return` は、すでにホストが扱う wait である。ledger が専用の mode で保存し、ホストが IO を行い、ノードは `reason: 'result'` で再開する。

ホストとの接続は、PO が 2026-12-01 に「承認 port を `NodeHost` に渡す」と決めた（H1a 計画）。

## 決定

### 1. パッケージと依存の向き

- **`@draflow/human-task`。** 承認 port と決定イベントの型、決定イベントの検証、承認ノードを置く。組込みのタスクストアと回答画面は持たない。依存は `@draflow/core` だけとし、core からは型だけを読む（ADR 0002 の rule-node と同じ規則）。
- **`apps/server` の承認拡張。** binding の保存、作成要求、決定イベントの受付と照合、照会期限、取消の伝播、照合の巡回を行う。承認 port を受け取らないホストでは何もしない（opt-in）。
- **`@draflow/host-conformance`（private）。** 適合試験キットと、合成データだけを扱う最小のテスト用ホストを置く。配布物には含めない。業務利用の参照実装として扱わない。
- **依存の向き。** core、nodes、runtime、storage、element、rules、rule-node は human-task を import しない。apps/server は型と決定イベントの検証のために human-task に依存してよい。境界試験で検査する。

### 2. core の拡張：ホストが扱う wait

`SuspensionRequest` に、汎用の1種類を足す。

```ts
| { mode: 'host'; kind: string; dueAt: number; request: JsonObject }
```

- **意味。** ノードがホストに処理を求めて停止する。`kind` はホストが登録した処理の種類（H1a では `'approval'`）、`request` はその入力、`dueAt` はホストが状態を照会する時刻（照会期限）である。
- **再開。** 既存の `reason: 'result'` で再開する。`data` に処理の結果、`failure` に失敗の理由が入る。`WaitResult` の理由は増やさない。`child` と `pages` と同じ形である。
- **engine は変えない。** engine はこの要求を `persistence.suspend` にそのまま渡す。型の追加だけで、実行の手順は変わらない。
- **未登録の種類。** ホストがその `kind` を扱えなければ、`suspend` は失敗し、run はエラーで終わる。黙って待ち続けない。
- core は human-task も「承認」という語も知らない。

### 2b. core の拡張：ピンと再利用を許さないノード

engine は、ピンしたノードを実行せず、ピンの item をそのまま出力 0 に流す。部分実行では、以前の成功した出力を再利用する。承認ノードでは、どちらも決定なしに `Approved` へ流れてしまう。そこで `NodeType` に次の任意プロパティを足す。

```ts
pinnable?: boolean; // 省略時 true
```

- **`false` の意味。** ノードの出力は、そのノードを実行した結果からだけ作る。
- **検証。** `validateWorkflow` は、そのノードのピン（`pinData`）を拒否する。
- **engine。** 実行時のピンも拒否する。部分実行では、そのノードとその後のすべてのノードを実行し直す。後のノードが以前の決定から作った出力を使い続けないためである（Codex レビューの指摘）。
- **既存のノード。** 宣言しなければ動作は変わらない。承認ノードは `pinnable: false` を宣言する。

### 3. 承認ノード

| 項目 | 決定 |
| --- | --- |
| type | `draflow.approval`、version 1、category `human`、`externalEffect: 'write'`（ホストに申請を作るため） |
| 出力 | `Approved`、`Rejected`、`Expired`、`Canceled` の4つ。task の Canceled と run の取消は別のものとする。run の取消では、どの出力にも流れない |
| 入力 | 1 item だけ。0件または2件以上は明示エラーにする（H-A02） |
| `approvalStepId` | `literal`。承認 step の ID |
| 承認方針の定義参照 | `policyId`・`policyRevision`、`literal`。ホストの承認方針（承認者の解決など）を固定する |
| `operationId` | 式で item から読む。ホストが申請時に発行し、イベントで届く値である |
| `occurrence` | `literal`、既定 1 |
| 照会期限 | ホストの設定（`NodeHost` の `approvalQueryMs`）で決まる。Workflow の作成者は変えられない。ノードの `dueAt` は `0` で、ホストは使わない |
| `errorModes` | `['errorOutput']`。`continue` で失敗が `Approved` に流れるのを防ぐ |
| 出力する item | 入力 item に `json.approval = { result, requestId, operationId, approvalStepId, decidedAt, recordRef }` を加える。決定に `reason` があれば、それも加える（10）。`recordRef` はホストの承認記録の参照である。業務更新を許可する証拠ではない |

### 4. binding

新しい表は `approval_bindings` の1つだけとする（企画書7.8）。

| 列 | 内容 |
| --- | --- |
| `operationId`、`approvalStepId`、`occurrence` | 主キー。組織は台帳で束縛されている（Phase 7.1）ので、列に持たない |
| `runId` | 待っている run。決定イベントが binding の保存より先に届いた場合は、空のまま行を作る |
| `idempotencyKey` | `sha256(JSON.stringify([organization, operationId, approvalStepId, occurrence]))`。retry や run ID に依存しない |
| `policyId`、`policyRevision` | 固定した承認方針 |
| `requestId` | ホストの申請 ID。作成の応答か、決定イベントで分かる |
| `createState` | `unsent`、`sent`、`confirmed`。ホストが拒否したときは `rejected` または `conflict`（H1a-02）。同じ要求を後の run が待つと、`unsent` に戻して同じキーで送り直す |
| `decision` | 確定した決定（JSON）。一度入ったら変えない |
| `cancelState` | なし、`requested`、`confirmed` |
| `queryAt` | 次に照会する時刻 |

SQLite は `CREATE TABLE IF NOT EXISTS` で、PostgreSQL は `ledger_version` 7 で追加する。`migrate.ts` の `optionalTables` にも加える。

### 5. 承認の開始

1. 承認ノードの `wait` が `{ mode: 'host', kind: 'approval', ... }` を返す。
2. ledger は、1つのトランザクションで checkpoint（mode `host`）と binding（`createState: unsent`）を保存し、run を `waiting` にする。
   - 同じ主キーの binding が既にあり、同じ定義なら、その行に接続する（redrive と再試行、H-A08）。
   - 違う定義なら、`idempotency_conflict` で失敗する。
3. トランザクションの後、ホストは `approvals.create(request, idempotencyKey)` を呼ぶ。
   - 応答があれば `requestId` を記録し、`confirmed` にする。
   - 結果が不明なら `sent` のまま残す。
   - 新しいキーでは送り直さない。照合の巡回が同じキーで再送する。ホストは同じキーに同じ申請を返す。
   - H1a-02 では、送る直前に `sent` を記録する。結果が不明なら、ホストの中で間隔を空けて（最長 60 秒）同じキーで送り直す。ホストの起動時と、共有台帳の巡回でも送る。業務専用ホストでの照会を含む巡回は H1a-04 で加える。
4. ホストが作成を拒否・競合とした場合は、理由を記録して run をエラーで終える。新しい申請へ自動的に変換しない。
   - H1a-02 では、待っている run を `reason: 'result'` と `failure` で再開する。承認ノードは失敗し、どの分岐にも流さない（`errorOutput` なら error 出力に流す）。理由は 500 文字までとする。

### 6. 決定イベントの受付

`NodeHost.acceptApprovalDecision(event)` は、Phase 8 と同じ配送ループから呼ばれる。

- **照合。** 次の値を照合する。
  - 組織：台帳の組織と一致すること。
  - 申請 ID：binding に `requestId` があれば一致すること。
  - `operationId` と承認 step。
- **一致した場合。** `decision` を記録し、run を `reason: 'result'` で再開する。承認ノードは結果に応じた出力に流す。
- **重複配送。** 同じ決定の重複は、何もせず受理する。
- **一致しない場合。** 別組織、未知の申請、別 step、異なる決定、終端済みの wait では、再開せずに理由とイベント ID を記録する。新しい表は増やさない。
  - **記録先（H1a-03）。** 既存の `operator_audit` に、`approval:<eventId>` を主キーとして1件ずつ記録する。一致して再開したイベントも記録する。
    - `actor` は `approval-host`、`action` は `approvalDecision`、`target` は分かれば run ID、`reason` は結果の理由。
    - `changeinfo` には ID と結果だけを置く。別組織のイベントは、イベント ID だけを置く。
    - 同じイベント ID の再配送には、最初の結果をそのまま返す。内容が違えば `event_id_reused` で拒否する。
  - **結果の種類。**
    - `resumed`：待っている run を再開した。
    - `held`：待っている run がない（`no_wait_yet`、`wait_finished`）。決定は binding に残り、後で同じ要求を待つ run はすぐにその決定で再開する。
    - `duplicate`：binding に同じ決定が既にある。
    - `ignored`：`organization_mismatch`、`request_mismatch`（申請 ID が binding と違う。または、その申請 ID を別の step の binding が持つ）、`decision_conflict`、`event_id_reused`。
  - 形が不正なイベント（必須項目の欠落など）は、記録せずに例外にする。配送側の誤りだからである。
- **今の wait との照合（H1a-03）。** 1つの run は、順に複数の binding に結び付くことがある（error 出力から別の承認ノードへ進む場合など）。承認 wait の continuation の `token` に binding の冪等キーを置き、決定・作成要求・作成の拒否は、その binding の wait だけを再開する。
- **binding より先に届いた場合。** `runId` が空の binding 行に決定を保持する。wait の保存時にその行が見つかれば、保存と同じトランザクションで決定を照合して再開する（H-A13）。
- **受け取らないもの。** 回答や承認者の資格情報は受け取らない。イベントに入っていても使わない（H-A11）。H1a-03 では、イベントから `organization`・`eventId` と決定の7項目だけを、getter を実行せずに読む（H2-01 からは `reason` も読む。10）。ほかの項目は読まない。

### 7. 照会期限・取消・照合の巡回

- **照会期限。** `queryAt` が来たら `approvals.query(requestId)` を呼ぶ。
  - 終端なら、決定イベントと同じ扱いで再開する。
  - pending なら次の `queryAt` を置く。
  - Draflow の時計だけで分岐に進むことはない。期限の判定はホストが行い、`expired` の決定で届く。
  - H1a-04 では次のように扱う。
    - 照会の間隔は `approvalQueryMs` で、既定は1日とする。決定は普通はイベントで届き、照会は届かなかった決定を回収するだけだからである。
    - 終端の答えは、`query:<申請 ID>` をイベント ID として、決定イベントと同じ照合を通す。
    - 照会した binding と違う申請の答えは使わず、`approval:query-mismatch` を run の transition に残す。
    - `unknown` の答えは `approval:query-unknown` を残し、次の照会を置く。
    - 照会が例外になった場合は、間隔を空けて送り直す。
- **取消。** run または親 run の取消では、`cancelState: requested` を保存してから `approvals.cancel(requestId, key)` を呼ぶ。
  - ホストが既に終端なら、その決定を記録する。
  - いずれの場合も run は取消として終わり、承認の分岐には進まない。
  - 結果が不明なら、巡回が同じキーで再送する。
  - H1a-04 では次のように扱う。
    - 取消 intent は `cancelTree` と同じトランザクションで保存する。親 run の取消も、呼び出しの木を辿って子の承認 wait に届く。
    - 取消のキーは作成のキーから決まる（`sha256(JSON.stringify(['cancel', key]))`）。
    - 作成を送っていない、またはホストが拒否した要求は、ホストに申請がないので、呼び出さずに確定する。
    - 作成の結果が不明な要求は、同じキーで作成を送り直して申請 ID を得てから取り消す。
    - 確定すると、run の transition に `approval:cancel-confirmed`、または `approval:cancel-terminal:<result>` を残す。
- **巡回。** 次のものを回収する。
  - 未送信・結果不明の作成要求
  - 届かない決定
  - 未確定の取消
  - 照会期限の到来

  業務専用ホストでも動かす。ほかのスケジュール（Webhook の時刻起動など）は、今までどおり業務専用ホストでは動かさない。
  H1a-04 では、巡回は承認専用のタイマー（最長1時間ごとに張り直す）で動く。次の機会にも動く：wait の保存後、取消の後、起動時、共有台帳の巡回。
  - 待機要求の準備中に取消が成立した場合、待機の保存前に中断を検査し、台帳でも待機登録と同じトランザクションで取消を確認する。登録済みの申請は上記の取消手順に従う。
  - PostgreSQL では組織と承認キーごとにセッションの advisory lock を取り、対象の再読込から作成・照会・取消の結果保存までを排他する。再試行の回数と次回時刻は組織別の `host_port_retries` で共有する。通信中にトランザクションは保持しない。セッション切断時はロックが解放されるので、同じキーへの冪等な応答は引き続き必要となる。

### 8. 承認の分岐に進めない経路

次の経路から、承認ノードの `Approved`・`Rejected`・`Expired`・`Canceled` には進めない。H1a の各 Issue で試験する（H-A04、H-A11、X-10）。

| 経路 | 閉じ方 |
| --- | --- |
| Webhook の `/resume`、運用 API の `resume`、CLI | `waitInfo` が `host` の wait を返さない。台帳の `resolveWait` も `host` を拒否する |
| タイマー | 期限切れの処理（`dueWaits`）は `event`・`time` だけを扱う。`host` は照会だけを行う |
| 運用者ロール | 承認の権限を持たない。redrive は同じ binding と決定を再利用するだけで、決定を作らない |
| 途中開始・ピン | 承認ノードは `pinnable: false` を宣言する（2b）。ピンは検証と engine で拒否され、部分実行は以前の出力を再利用しない。承認ノードは durable host でしか wait を作れないので、エディターのメモリ実行ではエラーになる |
| `onError: continue` | `errorModes` で拒否する |
| Draflow への直接の回答 | 回答を受け付ける API を持たない。決定はホストの確定済みイベントか照会結果だけから作る |

### 9. 承認 port

```ts
interface ApprovalPort {
  create(request: ApprovalCreateRequest, key: string, signal: AbortSignal):
    Promise<{ status: 'created' | 'existing'; requestId: string } | { status: 'conflict' | 'rejected'; reason: string }>;
  query(requestId: string, signal: AbortSignal):
    Promise<{ status: 'pending' } | { status: 'terminal'; decision: ApprovalDecision } | { status: 'unknown' }>;
  cancel(requestId: string, key: string, signal: AbortSignal):
    Promise<{ status: 'canceled' } | { status: 'alreadyTerminal'; decision: ApprovalDecision }>;
}
```

- **転送方式。** port は転送方式を規定しない。Prood のワーカーは in-process で接続する。HTTP の adapter は必要になれば同じ port の後ろに足す。
- **一時障害と拒否。** port の例外は一時障害として再試行する。`conflict` と `rejected` は再試行しない。
- **Prood で決める部分。** `ApprovalCreateRequest` と `ApprovalDecision` のうち Prood に依存する項目は、Prood の PR 20 と合わせて確定する。依存しない項目は、H1a 計画の案のとおりとする。

### 10. 決定の理由（H2）

H2 の差し戻し（[H2 計画](../h2-plan.md) の D-H2-2）のため、決定に任意の理由を足す。

- **型。** `ApprovalDecision` に任意の `reason` を足す。値は決まった集合で、当面は `'returned'`（差し戻し）だけである。自由文は載せない。`result` が `'rejected'` 以外の決定に `reason` があれば、形が不正な決定として扱う。
- **出力。** 承認ノードの出力は4つのまま変えない。差し戻しは `Rejected` に流れ、`json.approval.reason` に `'returned'` が入る。Workflow は `Rejected` の後に If ノードを置いて、差し戻しと却下を分ける。
- **受付。** 決定イベントの受付は、決定の7項目に加えて `reason` を読む（6）。照合の規則と binding への記録は変えない。同じ申請の決定で `reason` だけが違うものは、`decision_conflict` として扱う。
- **照会と取消。** `query` と `cancel` が返す `ApprovalDecision` にも、そのまま載る。
- **展開の順序。** H2-01 より前の Draflow は、決定を読むとき（`apps/server/src/host.ts` の `readDecision`。決定イベントの受付、`query`、`cancel` の応答のすべて）に知っている7項目だけを取り出す。`reason` は拒否されずに黙って捨てられ、差し戻しはただの却下として受理・記録される。後から届け直すこともない。このため、ホストは、自分を動かす Draflow がこの節を実装するまで、決定に `reason` を載せない。古い Draflow が安全に失敗すると考えてはならない。
- **業務更新の根拠にしない。** `reason` も、他の項目と同じく分岐を決める情報で、業務更新を許可する証拠ではない。差し戻した operation への業務更新は、ホストが承認記録で拒否する。

## 検討した代替案

| 案 | 採らなかった理由 |
| --- | --- |
| Wait ノード（event）とトークンを承認にも使う | トークンを持つ者が分岐を選べる。運用者の `resume` やタイマーでも進めてしまう。企画書7.4はトークンを承認の根拠にしないと定めている |
| core の `SuspensionRequest` に `approval` を足す | core が承認という業務概念を知ることになる。汎用の `host` なら、ほかのホスト処理（H1b、I1b）にも使える |
| `WaitResult` に `approved` などの理由を足す | 既存の `result` で足りる。core の型を承認の語彙で増やさない |
| ピンを禁止せず、ホストの最終検証だけに頼る | ホストの検証は業務更新を守るが、Workflow が `Approved` の分岐で通知などを実行してしまう。企画書 H-A04 は、ピンから承認の分岐へ進めないことを Draflow に求めている |
| 記録付き HTTP（Phase 4.3）で申請を作る | PO 決定で退けた。キーが乱数で、内容から導けない点も合わない |
| `business_receipts` に決定を記録する | 業務配送の重複排除と、承認記録の結び付けは別のものである（企画書7.8） |
| 早着した決定を別の表に保持する | 企画書は新しい表を binding に限る。`runId` が空の binding 行で保持できる |
| Draflow の時計で期限切れにする | 期限の判定はホストの権威時刻で行う（企画書5.4・7.4）。Draflow は照会するだけにする |

## 結果

- **得られること。** 承認の正当性はホストの中で完結する。Draflow は、ホストが確定した決定にだけ従って分岐する。トークン、タイマー、運用者の操作から承認の分岐に進む経路はない。
- **core の変更。** `SuspensionRequest` の型の追加と、`NodeType.pinnable` の2つである。どちらも、宣言しないノードと保存済みの checkpoint の意味を変えない。
- **既存例への影響。** `examples/approval.json` のトークン方式は残り、H-A12 の回帰試験で同じ結果を確かめる。
- **巡回の追加。** 業務専用ホストに、承認に限った巡回が加わる。照会の間隔の既定は1日とした（H1a-04）。
- **Prood との調整。** Prood の申請 API とイベントの形が決まるまで、テスト用ホストの形で進める。port の契約が変われば、adapter で吸収する。

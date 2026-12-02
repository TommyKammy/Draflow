# H1a 計画　単独承認（Draflow 側）

対象は Draflow main `6b6f08e`。機能拡張企画書 v0.3 の H1a（第7章、第13.1節、第13.3節 H1a-01〜05）を実装単位に分解する。G0-03（既存資産との差分表）もここで行う。

H1a の到達点は次のとおり。

- Workflow の承認ノードが承認待ちの wait を登録し、ホストに承認申請の作成を求める。
- ホストが確定した決定イベントを照合し、approved・rejected・expired・canceled の分岐で、一度だけ再開する。
- 期限、取消、障害後の回復のすべての経路が、ホストの確定結果に従う。

**正本の配置と分担。** 承認記録の正本はホスト（I1a では Prood）に置く（PO 決定 D1）。Draflow は回答を受け取らず、承認者も認証しない。Draflow が台帳に持つのは、wait とホストの承認申請を結び付ける記録（binding）だけである。

**P1 との関係。** Prood 側の準備（P1）は待たない。テスト用ホストに対して完成させ、Prood への接続は I1a で行う。

## PO 決定事項（2026-12-01）

| 論点 | 決定 | 退けた案 |
| --- | --- | --- |
| ホストとの接続 | `NodeHost` が承認 port `approvals: { create, query, cancel }` を受け取る。`executeBusiness` と同じ形である。冪等キー（`tenantId + operationId + approvalStepId + occurrence`）、再試行、結果不明の照合は Draflow 側に置き、転送方式には持たせない。Prood のワーカーは in-process で接続する。HTTP の adapter は必要になれば同じ port の後ろに足す。決定イベントは新しい `NodeHost.acceptApprovalDecision` で受け、Phase 8 と同じ配送ループから渡す | 記録付き HTTP（Phase 4.3）で直接 HTTP を送る。企画書の記述どおりだが、Phase 8 の Prood 連携は in-process で動いており、Prood に認証付きの HTTP API を新設させることになる |

企画書第7.8節が記録付き HTTP に求めているのは、安定した冪等キーと結果不明の照合である。この決定でも、その性質は port の契約として保つ。

## G0-03　既存資産との差分表

Phase 4.4 の承認業務例、Phase 4 の continuation、Phase 4.3 の記録付き HTTP、Phase 8 の業務配送と Phase 8.3 の受領記録の契約に対して、H1a が何をそのまま使い、何を足すかを示す。根拠は `apps/server/src` と `packages/core` の現行コードである。

| 既存資産 | 現状 | H1a での扱い | 分類 |
| --- | --- | --- | --- |
| `continuations` 表 | `runId` を主キーとし、`checkpoint`・`token`・`mode`・`dueAt`・`response` を持つ。1 run に 1 行だけで、同時に未解決の wait は1つになる（`ledger-schema.ts`） | そのまま使う。企画書の「1 run に未解決の wait は1つ」は、この主キーで既に満たされる。承認待ちには新しい `mode`（`approval`）を使い、既存の `event`・`time` とは別の経路で扱う | 小さな拡張 |
| Wait ノードとトークン方式（Phase 4.4） | `draflow.wait` は `event`・`time` で待つ。`waitInfo` が返す単回トークンを持つ者が `resolveWait` で再開できる。`examples/approval.json` はこれを使う | 変えない。H-A12 の回帰試験で、既存例と関連試験が同じ結果になることを確かめる。承認ノードは別のノードにする | 既存で充足 |
| トークンで再開する経路 | Webhook サーバーの `POST /resume/<runId>`、運用 API の `resume`（operator ロール）、CLI。いずれも `waitInfo` を通すが、`waitInfo` は `mode IN ('event','time')` だけを返す（`sqlite.ts`） | `approval` は `waitInfo` に出ないので、これらの経路からは構造的に再開できない。H-A04・H-A11 の試験で、401・404・409 になり分岐に進まないことを確かめる。台帳の `resolveWait` も `approval` を拒否するよう明示する | 小さな拡張 |
| 期限切れの処理 | スケジューラーが `dueWaits(now)` を `'timer'` で解決し、event の wait は `expired` で再開する | 承認 wait には使わない。期限の判定はホストが行う。承認 wait の `dueAt` は「照会期限」とし、到来したらホストに申請状態を問い合わせて照合する。Draflow の時計だけで分岐に進む経路は残さない | 設計判断 |
| 業務専用ホストのスケジュール | `businessOnly` のホストはスケジュールを arm も tick もしない（`host.ts` の `#prepareScheduleTimer`・`#schedules`）。Prood のワーカーはこの形で動く | 照会期限と照合の巡回は、業務専用ホストでも動く必要がある。承認 wait と binding に限った巡回を加える | 欠落 |
| run の取消（`cancelTree`） | 呼び出しの木を辿って `canceledRuns` に入れ、`waiting` の run を `queued` に戻して `finishCanceled` で終える | 承認 wait があれば、取消 intent を binding に保存し、ホストに申請の取消を求める。ホストで既に終端が確定していれば、その結果を記録する。承認の分岐には進めない | 小さな拡張 |
| 再起動時の回復（`recover`） | `waiting` の run には触れないので、wait は再起動を越えて残る | そのまま使う。binding の照合（未送信の作成要求・届かない決定・未確定の取消）を加える | 既存で充足＋小さな拡張 |
| 記録付き HTTP（Phase 4.3） | `effects` 表。キーは予約時の `randomUUID()` で、内容から導かない。結果不明は `unknown` から `review` に移し、`reconcile` で照合する | 性質（安定したキー、結果不明なら新しいキーで再送しない、照合）を引き継ぐ。ただしキーは決定的にする必要があるので、`effects` 表は使わない。作成要求の状態は binding に持つ | 設計判断 |
| 業務配送の受付（Phase 8） | `acceptBusiness` は組織を確かめ、`business_receipts` で重複を除き、常に新しい run を始める。待っている run を再開する経路はない | 配送ループと組織の確認は使う。決定イベントには `acceptApprovalDecision` を新設し、既存の run を再開する。企画書どおり `business_receipts` は承認記録に流用しない | 新規 |
| Phase 8.3 の受領記録の契約（ホスト側） | 操作キー、業務更新・受領記録・派生 outbox の同時コミット、同一キー異入力の競合、権限失効後の再取得を、SQLite と PostgreSQL で検証済み | 適合試験キットは、この既存契約の回帰と、企画書第9章の差分（operation の `open / committed / canceled`、承認記録の照合、内容版と recordVersion の分離）の両方を含む | 小さな拡張 |
| スキーマの更新 | SQLite は `CREATE IF NOT EXISTS`。PostgreSQL は `ledger_version` で 1〜6 を段階的に上げる。`migrate.ts` は追加の表を `optionalTables` に列挙する | binding の表を両方に足す。PostgreSQL は version 7 とする。`migrate.ts` の `optionalTables` にも加える | 小さな拡張 |
| 組織の境界（Phase 7.1） | SQLite は `ledgerOrganization`、共有 PostgreSQL は組織ごとの schema で、台帳を1つの組織に束縛する | 企画書の `tenantId` は組織 ID とする。決定イベントの組織は台帳の組織と照合し、異なれば拒否する | 既存で充足 |
| 運用者ロール（Phase 7.3） | viewer・operator・publisher・admin。承認者の概念はない | 承認者の権限を運用者ロールに足さない。operator の resume・redrive で承認の分岐に進めない（X-10） | 既存で充足 |

## ADR-B（案）　承認 wait とホスト承認記録の結び付け

G0-02c で [ADR 0003](adr/0003-approval-binding.md) として確定した。以下は確定前の案で、確定版では次の点を詳しくした。

- core の拡張は `SuspensionRequest` の `host` だけとした。再開は既存の `reason: 'result'` を使い、理由は増やさない（`child`・`pages` と同じ形）。
- binding より先に届いた決定は、`runId` が空の binding 行に保持する。新しい表は増やさない。
- 承認ノードの出力 item（`json.approval`）、パラメーター名（`policyId`・`policyRevision`）、`externalEffect: 'write'` を決めた。
- ピンと部分実行の再利用を閉じるため、core に `NodeType.pinnable` を加えることにした。engine はピンしたノードの item をそのまま出力 0 に流すので、承認ノードでは決定なしに `Approved` へ流れてしまう。
- 照合に失敗したイベントの記録先は H1a-03 で決めた（`operator_audit`。ADR 0003 §6）。

ADR と以下の案が食い違う場合は、ADR に従う。

- **パッケージ。** 企画書第4.2節に従う。
  - `packages/human-task`（`@draflow/human-task`）：承認 port の型、決定イベントの検証、承認ノード。組込みのタスクストアは持たない。
  - `apps/server` の opt-in 拡張：binding の保存、決定イベントの受付と照合、照会期限、取消の伝播。
  - `packages/host-conformance`（private、配布しない）：適合試験キットと、合成データだけを扱う最小のテスト用ホスト。
- **依存の向き。** core から human-task への依存は加えない。core には、ホストが扱う wait を表す汎用の拡張だけを加える。

  例えば `SuspensionRequest` に `{ mode: 'host'; kind: string; dueAt: number; request: JsonObject }` を足す（確定版では、再開の理由は増やさず `result` を使う）。apps/server はこの宣言を受けて binding を保存する。どの `kind` を受け付けるかはホストが登録する。
- **承認ノード。**
  - **出力。** `Approved`・`Rejected`・`Expired`・`Canceled` の4つ。task の Canceled と run の取消は別のものとして扱う（企画書7.3）。
  - **入力。** 1 item だけ受け付け、複数 item は明示エラーにする（H-A02）。
  - **パラメーター。** `approvalStepId` と承認方針の定義参照（id・revision）は `literal`。`operationId` は item から読む。ホストが申請時に発行し、イベントで届く値である。`occurrence` は `literal` で既定 1 とする。
  - **`errorModes`。** `['errorOutput']` とする。`continue` で失敗が `Approved` に流れるのを防ぐ。
- **binding。** 新しい表 `approval_bindings`。
  - 列：`runId`、ホストの申請 ID、`operationId`、`approvalStepId`、`occurrence`、定義 revision、冪等キー、作成要求の状態（未送信・送信済み・確定）、決定、取消 intent、照会期限。
  - 一意制約：`(operationId, approvalStepId, occurrence)`。冪等キーは `tenantId + operationId + approvalStepId + occurrence` から決まり、retry や run ID に依存しない。
- **開始。** checkpoint と binding を、同じ台帳トランザクションで保存する。その後、port の `create` を冪等キー付きで呼ぶ。結果が不明なら同じキーで照合し、新しいキーで送り直さない。
- **決定イベント。** `acceptApprovalDecision(event)` は次の値を照合し、一致したときだけ分岐を決めて再開する。
  - 照合する値：組織、申請 ID、`operationId`、承認 step。
  - 不一致、未知の申請、終端済みの wait：再開しない。理由を記録する。
  - 重複配送：冪等に扱う。
  - binding の保存前に届いたイベント：保持し、保存後に照合する（H-A13）。
- **照会期限と照合。** 承認 wait の `dueAt` に照会期限を置き、到来したら `query` でホストの状態を確かめる。巡回は、未送信の作成要求、届かない決定、未確定の取消 intent を回収する。業務専用ホストでも動かす。
- **取消。** run または親 run の取消では、取消 intent を保存して `cancel` を呼ぶ。ホストで既に終端なら、その結果を記録する。承認の分岐には進めない。
- **閉じる経路。** 次の経路では、承認の分岐に進めない（H-A04、H-A11、X-10）。
  - 汎用の resume（Webhook の `/resume`、運用 API、CLI）
  - タイマー
  - 運用者ロール
  - 途中開始とピン
  - `onError: continue`
  - Draflow への直接の回答送信

  Draflow は利用者の資格情報を受け取る経路を持たない。

## 承認 port（案）

```ts
interface ApprovalPort {
  // 冪等。同じキーの再送には既存の申請を返す。同じキーで内容が違えば conflict。
  create(request: ApprovalCreateRequest, key: string, signal: AbortSignal):
    Promise<{ status: 'created' | 'existing'; requestId: string } | { status: 'conflict' | 'rejected'; reason: string }>;
  // 照会。終端なら決定イベントと同じ内容を返す。
  query(requestId: string, signal: AbortSignal):
    Promise<{ status: 'pending' } | { status: 'terminal'; decision: ApprovalDecision } | { status: 'unknown' }>;
  // 冪等。既に終端なら、その結果を返す。
  cancel(requestId: string, key: string, signal: AbortSignal):
    Promise<{ status: 'canceled' } | { status: 'alreadyTerminal'; decision: ApprovalDecision }>;
}
```

- **`ApprovalCreateRequest`。** `tenantId`、`operationId`、`approvalStepId`、`occurrence`、承認方針の定義参照、`runId`・`nodeId`（追跡用）を持つ。承認対象の内容と承認者は持たない。ホストが `operationId` から自分の記録で決める（企画書7.4・7.5）。
- **`ApprovalDecision`。** 申請 ID、`operationId`、承認 step、結果（approved・rejected・expired・canceled）、決定時刻、承認記録の参照を持つ。業務更新を許可する証拠ではない（企画書5.3の3）。
- **一時障害と拒否。** port の一時障害は再試行し、拒否・競合は理由を記録して止める。新しい申請へ自動的に変換しない。

Prood の承認記録に依存する部分（申請を作る API、決定イベントの内容、最終検証）の具体形は、Prood の PR 20（通常承認）の設計と合わせて詳しく決める。Draflow 側はこの port の契約までを確定し、テスト用ホストで検証する。

## Issue 分割

1 issue = 1 delta とする。G0-02c を先に確定し、H1a-00 から順に進める。H1a-05 の適合試験キットは、H1a-02 以降と並行してよい。

| ID | 変更 | 主なファイル | 受入の中心 |
| --- | --- | --- | --- |
| G0-02c | ADR-B（ADR 0003） | `docs/adr/0003-approval-binding.md` | 本書の ADR-B 案がレビューで合意される。確定済み |
| H1a-00 | パッケージの骨組みと検査への登録 | `packages/human-task`、`packages/host-conformance`、境界試験、`size-report.mjs`、`package-check.mjs` | 空の entry が build・pack を通る。依存の向き（core は human-task を import しない、配布物に host-conformance を含めない）を検査する |
| H1a-01 | ホストが扱う wait と `pinnable` の core 拡張、binding 表 | `packages/core/src/{node.ts,engine.ts,validate.ts}`、`apps/server/src/{ledger-schema.ts,sqlite.ts,postgres.ts,migrate.ts}` | `host` の wait が checkpoint と binding と同じトランザクションで保存される。`pinnable: false` のノードはピンと再利用を拒否する。PostgreSQL version 7 と SQLite の更新。トークンの経路・タイマーから再開できない（H-A04 の一部）。`examples/approval.json` の回帰（H-A12） |
| H1a-02 | 承認ノードと作成要求 | `packages/human-task/src/*`、`apps/server/src/host.ts` | 決定的な冪等キーでの `create`。結果不明時の同じキーでの照合。複数 item の拒否（H-A02 の Draflow 分）。作成の障害境界（企画書7.8の表の上3行） |
| H1a-03 | 決定イベントの受付と照合 | `apps/server/src/host.ts`・`sqlite.ts` | H-A11、H-A13。早着・重複・不一致・終端済み・別組織。4つの分岐へ一度だけ再開する |
| H1a-04 | 照会期限・取消の伝播・業務専用ホストでの巡回 | `apps/server/src/host.ts`・`sqlite.ts` | H-A04、H-A10（Draflow 分）。run と親 run の取消、照会期限の到来、照合巡回、再起動後の回収 |
| H1a-05 | 適合試験キットとテスト用ホスト | `packages/host-conformance/*` | 企画書第7章の承認記録契約と第9章の業務更新契約を、テスト用ホストに対して実行できる。Phase 8.3 の既存契約の回帰を含む。H-A05・H-A08・H-A13 のテスト用ホストに対する分 |

### 各 Issue の補足

- **H1a-00**　次の内容で実施した。
  - **公開する値。** `@draflow/human-task` は `APPROVAL_NODE_TYPE`（`'draflow.approval'`）と `APPROVAL_WAIT_KIND`（`'approval'`）だけを公開する。`@draflow/host-conformance` は private で、確かめる契約の一覧だけを持つ。
  - **境界試験**（`packages/human-task/test/boundary.test.ts`）は次を検査する。
    - human-task の実行時依存が core だけで、core からは型だけを読むこと
    - 時刻・乱数・IO・ホストのグローバルを参照しないこと
    - 配布する Workflow のパッケージ（core、nodes、runtime、storage、element、rules、rule-node）が human-task に依存しないこと
    - host-conformance が private で、配布するパッケージと apps/server がそれに依存しないこと
    - `package-check.mjs` が host-conformance を pack しないこと
  - **apps/server。** ADR 0003 のとおり human-task に依存してよいので、この試験では禁止しない。
  - **`package:check`。** 空のホストが human-task を import でき、`standardNodes` に承認ノードが入っていないことを確かめる。
  - **サイズ。** `pnpm size` の一覧に human-task を加えた。ノードができる H1a-02 で、単体バンドルの予算を決める。

- **H1a-01**　次の内容で実施した。
  - **core。**
    - `SuspensionRequest` に `HostWaitRequest`（`{ mode: 'host', kind, dueAt, request }`）を足した。engine はそのまま `persistence.suspend` に渡す。
    - `NodeType.pinnable` を足した。`false` のノードは `validateWorkflow` が `PIN_NOT_ALLOWED` を返し、engine は実行時のピンを拒否する。部分実行では、そのノードとその後のすべてのノードを実行し直す（Codex レビューの指摘）。
  - **human-task。** ADR 0003 の port と要求・決定の型、`parseApprovalWaitRequest` を加えた。`parseApprovalWaitRequest` は5項目だけの plain object を、getter を実行せずに検査する。
  - **apps/server。**
    - `NodeHost` に `approvals`（承認 port）を足した。組織が必要である。
    - ledger の `suspend` は `host` の wait を受け、`kind` が `approval` で port があるときだけ、checkpoint（mode `host`）と binding を同じトランザクションで保存する。それ以外は run をエラーにする。
    - binding の表は、SQLite では組織付きの台帳に、PostgreSQL では version 7 で作る。`migrate.ts` にも加えた。
    - `NodeHost.approvalBinding(runId)` で、待っている binding を読める。
  - **binding の競合。**
    - 同じ要求を、別の run が待っている間に待つと `Approval binding conflict` で失敗する。別の方針（id・revision）で待った場合も同じである。
    - 待っていた run が終わった後（取消・redrive の前提）は、新しい run が同じ行と同じキーを引き継ぐ。
  - **閉じた経路。**
    - `waitInfo`・`resolveWait`・`dueWaits`・`nextScheduleTime` は、もともと `event`・`time` だけを扱う。そのため `host` の wait は、Webhook の `/resume`（404）、運用 API の `resume`（409、guidance にも出ない）、タイマーのいずれからも再開できない。
    - これを `apps/server/test/approval-binding.test.mjs` で確かめた。
  - **PostgreSQL。** 同じ試験を PostgreSQL 18.4 でも実行した。version 6 の台帳から version 7 への更新も試験した。CI の shared-ledger の手順にこの試験を加えた。
  - **H-A12。** 既存の `continuation.test.mjs`（`examples/approval.json` の 4.4 を含む）は変更なしで通る。
  - **まだ扱わないこと（H1a-04 で対応済み）。** 承認を待っている run を取り消すと、run は取消で終わり、binding は終わった run を指したまま残る。ホストへの取消の伝播は H1a-04 で加えた。

- **H1a-02**　次の内容で実施した。
  - **承認ノード**（`@draflow/human-task` の `approvalNode`）。
    - ADR 0003 の表のとおりである（4つの出力、`pinnable: false`、`errorModes: ['errorOutput']`、`externalEffect: 'write'`）。
    - `operationId` は式で item から読む。ほかの4つのパラメーターは `literal` である。
    - 入力が1 item でなければ、wait を作らずに失敗する（H-A02）。
    - 再開時は、`parseApprovalDecision` で決定を検査する。待った要求（`operationId`・承認 step・`occurrence`）と一致するときだけ、結果の出力に `json.approval` を付けて流す。ホストの失敗、不正な決定、別の要求への決定は、どの分岐にも流さない。
    - durable host でなければ動かない（`package:check` でも確かめる）。
  - **照会期限。** ホストの設定 `approvalQueryMs` で決める（既定値は H1a-04 で1日に決めた）。ノードの `dueAt` は使わない。
  - **作成要求**（`apps/server`）。
    - binding の保存後、ホストは `approvals.create` を冪等キー付きで呼ぶ。送る直前に `sent` を記録する。
    - 応答で `requestId` を記録し、`confirmed` にする。
    - 例外や読めない応答は結果不明として、同じキーで送り直す（1 秒から倍々、最長 60 秒）。
    - 送る機会は3つある：wait の保存直後、ホストの起動時、共有台帳の巡回。いずれも run の worker lease の外で行う。
  - **拒否と競合。**
    - binding を `rejected`・`conflict` にし、run を `failure` 付きで再開する。承認ノードは失敗し、再送はしない。
    - 同じ要求を後の run が待つと、`unsent` に戻して同じキーで送り直す。ホストが改めて判断する。
  - **企画書7.8の表の上3行。**
    - commit 前の停止：binding もホスト申請もない。`create` は binding の commit 後にだけ呼ばれることを試験した。
    - 作成要求の前の停止：再起動したホストが同じキーで送る。
    - 応答前の停止：同じキーで同じ申請が返り、申請は1つだけになる。
  - **H-A08 の Draflow 分。** 待っていた run の後に同じ要求を待つ run は、確定済みの申請を再利用し、`create` を呼ばない。
  - **`approvalBinding(runId)`。** run が再開した後も、その run の binding を返すようにした（拒否の確認のため）。
  - **サイズ。** human-task の単体バンドルは 1.65 KB（gzip）である。予算を 2.0 KB とし、core のコードを含まないことも検査する。
  - **試験。**
    - `packages/human-task/test/node.test.ts`
    - `apps/server/test/approval-create.test.mjs`（SQLite と PostgreSQL 18.4。CI の shared-ledger の手順に加えた）

- **H1a-03**　次の内容で実施した。
  - **`NodeHost.acceptApprovalDecision(event)`。**
    - イベントは `{ organization, eventId, decision }` である。`decision` の7項目（申請 ID、`operationId`、承認 step、`occurrence`、結果、決定時刻、承認記録の参照）だけを読み、`parseApprovalDecision` で検査する。ほかの項目は読まない（H-A11）。
    - binding は `operationId`・承認 step・`occurrence` で探し、申請 ID の一致を確かめる。
    - 一致して待っている run があれば、決定を binding に記録し、同じトランザクションで `reason: 'result'` で再開する。transition に `approval:<result>` を残す。
  - **早着（H-A13）。** binding がなければ、`runId` が空の行に決定を保持する（`createState` は `confirmed`）。wait の保存時にその行が見つかれば、保存と同じトランザクションで再開する。ホストへの作成要求は送らない。
  - **終端済みの wait。** 取消などで run が待っていなければ、再開しない（`held`、`wait_finished`）。決定は binding に残る。
  - **記録先。** 照合の結果は `operator_audit` に記録する（ADR 0003 §6）。新しい表は増やさない。
  - **Codex レビューの指摘で加えた規則。**
    - 申請 ID を別の binding が持っていれば、対象の binding があっても `request_mismatch` にする。対象の binding の申請 ID がまだ分からない場合も同じである。
    - 承認 wait の continuation の `token` に binding の冪等キーを置く。決定・作成要求の送信・作成の拒否で run を再開できるのは、run が今待っている binding だけである。error 出力から別の承認ノードに進んだ run が、前の binding への遅れた決定で再開されることはない（`held`・`wait_finished`）。
    - それ以前に保存された承認 wait は `token` が空である。台帳を開くときに、その run の binding のうち、`queryAt` が continuation の `dueAt` と一致し、拒否（`rejected`・`conflict`）も決定もされていないもののキーで埋める。
      - 決定の受付がなかった H1a-02 までは、run が承認 wait を抜けるのは作成の拒否だけである。そのため、前の binding はすべて拒否済みで、今の binding は1つに決まる。同じミリ秒に保存されて `queryAt` が同じでも同じである。
      - 1つに決まらない wait には触れない。
  - **試験。** `apps/server/test/approval-decision.test.mjs`（SQLite と PostgreSQL 18.4。CI の shared-ledger の手順に加えた）。次のことを確かめた。
    - 4つの分岐への再開
    - 再配送と重複
    - 別組織、申請 ID や step の不一致、決定の競合
    - 早着
    - 取消後
    - 回答や資格情報を読まないこと
    - 形の不正
    - 受付直後に停止しても一度だけ再開すること

- **H1a-04**　次の内容で実施した（ADR 0003 §7）。
  - **照会。** binding の `queryAt` が来たら、確定済みで未決定の、run が待っている binding の申請を `approvals.query` で照会する。
    - 終端の答えは、決定イベントと同じ照合を通る（イベント ID は `query:<申請 ID>`）。
    - pending の答えは、次の照会を1間隔後に置く。
    - `unknown` と、別の申請への答えは、分岐に進めず、run の transition に残す。
  - **取消の伝播。**
    - run と親 run の取消で、待っている承認の binding に取消 intent を保存する（`cancelTree` と同じトランザクション）。
    - その後、作成とは別の決定的なキーで `approvals.cancel` を呼ぶ。
    - ホストが既に決定していれば、その決定を binding に記録する。run は取消で終わり、どの分岐にも流さない。
    - 作成を送っていない要求はホストを呼ばずに確定する。作成の結果が不明な要求は、同じキーで作成して申請 ID を得てから取り消す。
  - **巡回。**
    - 作成・取消・照会を1つの巡回で行う。
    - 承認専用のタイマーで動くので、業務専用ホストでも動く。起動時と共有台帳の巡回でも動く。再起動後の未確定の取消も回収する。
    - 照会の答えが待ちの間に溜まっても、巡回が空回りしない（1回に 100 件、進まなければタイマーを待つ）。
  - **既定値。** 照会の間隔 `approvalQueryMs` の既定を1日に決めた。
  - **Codex レビューの指摘で加えた規則。**
    - 取消済みの run の後に同じ要求を待つ run は、確定した取消（または、ホストに申請がない取消）を引き継がない。照会も作成も止まらない。照会でホストの終端（`canceled` など）を知る。
    - 照会が失敗したら、binding の `queryAt` を再試行の時刻に移す。失敗し続ける要求が、照会の1回分（100 件）を占め続けない。
    - 取消への `alreadyTerminal` の答えは、取り消す binding と申請 ID・`operationId`・承認 step・`occurrence` が一致するときだけ使う。一致しなければ `approval:cancel-mismatch` を残し、取消を送り直す。
    - 巡回の間に照会の時刻が来たら（ホストが遅いときなど）、その照会のために巡回を張り直す（少なくとも1秒後）。
    - 照会の失敗による待ち時間の延長は、その要求が今回の 100 件から外れても、再試行の時刻までは消さない。失敗し続けるホストへの照会が1秒間隔に戻らない。
    - 取消の途中で作成の結果を知り、その作成が拒否だったときは、要求を引き継いだ run を再開し、ワーカーを起こす。
    - 作成の結果は、送った run ではなく、いま binding を持つ run に記録する。取消のための作成の途中で別の run が要求を引き継いでも、申請 ID を失わず、その run は照会で終端を知る。
  - **試験。** `apps/server/test/approval-query-cancel.test.mjs`（SQLite と PostgreSQL 18.4。CI の shared-ledger の手順に加えた）。次のことを確かめた。
    - 照会の時刻前には照会しない。pending なら次の照会を置く。
    - 照会の失敗後に終端を受けて、一度だけ再開する。
    - `unknown` と別申請の答え
    - run の取消
    - ホストが既に決定していた場合の取消
    - 親 run の取消
    - 作成の結果が不明な取消
    - 再起動後の取消の再送
    - 未送信の作成の取消
    - 業務専用ホストでの照会
    - 失敗し続ける照会が、今回の 100 件から外れても待ち時間を延ばし続ける
    - 取消の途中で知った作成の拒否が、要求を引き継いだ run を再開する
    - 取消のための作成の途中で要求を引き継いだ run が、申請 ID を得て照会で終端を知る

- **H1a-05**　次の内容で実施した。
  - **ホストとのつなぎ方。** キットは `ConformanceHost`（`packages/host-conformance/src/contract.ts`）を通してだけホストを観測する。ホストの記憶方式・ロック・ID の形には立ち入らない。
    - ホストは自分のアプリケーション層の上にこの型を実装する（I1a では Prood）。
    - 承認 port は組織ごとに渡す（`approvals(tenantId)`）。別の組織の申請は見えず、取り消せない。
    - 合成データは `setup()` が用意する。申請者・承認者・割当のない利用者・別組織の利用者、承認方針（1人・0人・2人・申請者自身）、承認対象を持つ1件の業務レコードである。
    - 障害の注入（`faults`）は任意とする。commit 前の停止、commit 後に応答だけを失う停止、承認記録の照会の一時障害の3つを扱う。注入できないホストでは、該当するケースを失敗ではなく skipped にする。
  - **ケース。** `conformanceCases` に 28 件ある。どのテストランナーからも使えるよう、各ケースは契約違反で例外を投げる関数とした。`runConformance` は結果を一覧で返す。
    - **承認記録の契約（第7章、16 件）。**
      - 作成：キーでの冪等性と、同じキーの別内容の競合。作成を拒否する場合（承認者0人・2人、自己承認、未知の方針・operation・step、別組織）
      - 終端：承認・却下・期限・task 取消。終端は変わらず、同じ回答の再送には保存した結果を返す。
      - 回答の認可：別組織、未割当、申請者、権限を失った承認者
      - 期限：期限ちょうどの回答は期限切れが勝つ。止まっていた巡回は、期限を過ぎた task を一度だけ期限切れにする。
      - Draflow からの取消：キーでの冪等性。先に決まった決定を返す。
      - 競合と分離：同時の二重回答、回答と取消の競合、組織の分離
      - 決定イベント：読み直しても ID が変わらない。
      - 回答・作成・期限の巡回の障害境界。巡回は1回分をまとめて確定するか、何も確定しない。
    - **業務更新の契約（第9章と Phase 8.3、12 件）。**
      - 確定：承認済み operation の更新・operation の確定・outbox を同時に確定する。イベントは第9.2節の項目を持つ。
      - 冪等性：古い版の検査より先に、保存した結果を返す。同じキーの別内容は競合とし、別の command でも同じ operation を二重に確定しない。
      - 承認記録の照合：受領記録がない、未承認、却下、偽の参照、別の operation の受領記録を拒否する。
      - 版：無関係な更新で `recordVersion` だけが進んだ場合と、承認対象が変わった場合（`stale_subject`）を区別する。
      - 取消と確定：取消が先なら更新を拒否し、確定が先なら取消は `alreadyCommitted` を返す。どちらでも承認記録は変わらない。
      - 決定による operation の終了と、申請者による取下げ（待っている申請も取り消す）
      - 認可：別組織と権限を失った利用者。保存した結果の再取得にも認可をかける。
      - 更新と取下げの障害境界と、承認後の一時障害からの redrive。期限を過ぎた申請の期限切れは、取下げと同じ確定に含める。
    - **拒否の確認。** 拒否されたケースでは、業務レコード・業務イベント・決定イベントが変わらないことも確かめる。
  - **テスト用ホスト**（`createTestHost`）。合成データをメモリに持つ最小の実装で、業務用の参照実装ではない。
    - 各呼出しは検査を済ませてから1つの同期処理で状態を変える。そのため、1つのトランザクションと同じく原子的である。
    - 時計は手で進める。`idPrefix` で、同じ Draflow 台帳を使う複数のホストの ID を分ける。
  - **キットが違反を見つけることの確認。** テスト用ホストの振る舞いを1つずつ壊すと、対応するケースが失敗する。壊したのは次の8つである。
    - 同じキーで別の申請を作る。
    - 誰でも承認者として回答できる。
    - 期限後でも承認する。
    - 期限の巡回が止まったことを隠す。
    - 別組織の申請に届く。
    - 再配送でイベント ID が変わる。
    - 再送を同じ command と認識しない。
    - 保存した結果を、認可し直さずに返す。
  - **Draflow との結合**（`apps/server/test/approval-conformance.test.mjs`、SQLite と PostgreSQL 18.4）。`NodeHost` の承認 port にテスト用ホストをつなぎ、次のことを確かめた。
    - ホストの承認で Approved に一度だけ進み、決定イベントを再配送しても重複になる。その受領記録で業務更新が確定する。
    - 却下・期限・task 取消で、それぞれの分岐に進む。
    - 決定イベントが届かなくても、照会で一度だけ再開し、遅れて届いたイベントは重複になる（H-A13）。
    - 作成の応答を失っても、ホストの申請は1つだけになる（H-A05）。
    - run の取消で、ホストの申請が取り消される（H-A10）。
    - 承認後の一時障害の後の redrive は、作成も照会も呼ばず、binding が持つ決定で Approved に進む。同じ command の再試行で更新が確定する（H-A08）。
  - **依存。** apps/server は host-conformance に試験のためだけに依存する（devDependencies）。`src` からは import しない。境界試験はこれまでどおり通る。CI の shared-ledger では、`tsc -b` で host-conformance も build する。
  - **I1a で行うこと。** Prood に `ConformanceHost` を実装し、同じ `conformanceCases` を実行する。ホスト担当の H-A01・03・06・07・09 と両方担当の項目は、この結果で完了を判定する。

### 企画書の H1a-01〜05 との対応

企画書第13.3節の H1a-01〜05 は候補である。本書では、core の拡張と binding 表を1つの delta（H1a-01）にまとめ、承認ノードと作成要求を H1a-02 に分けた。企画書との対応は次のとおり。

| 企画書の ID | 本書の ID |
| --- | --- |
| H1a-01（binding 表と移行） | H1a-01 |
| H1a-02（承認 port と作成要求） | H1a-02 |
| H1a-03（決定イベント） | H1a-03 |
| H1a-04（照会期限・取消伝播・再開配送） | H1a-04 |
| H1a-05（適合試験） | H1a-05 |

企画書にない H1a-00 と G0-02c を、前に足した。

## H1 受入条件との対応

| ID | 担当 | H1a で確かめること | Issue |
| --- | --- | --- | --- |
| H-A02 | 両方 | 複数 item と、未対応の複数待機構造を拒否する（Draflow 分） | H1a-02 |
| H-A04 | Draflow | generic resume、タイマー、run・親 run の取消、途中開始、ピン、エラー継続、運用者ロールから承認の分岐に進めない | H1a-01、H1a-04 |
| H-A05 | 両方 | 企画書7.8の障害境界から、重複申請・重複再開なしで回復する（Draflow 分とテスト用ホスト分） | H1a-02〜05 |
| H-A08 | 両方 | 承認後の一時障害を本番 redrive で回復し、同じ操作はホストの申請を再利用する | H1a-02、H1a-05 |
| H-A10 | 両方 | 照会期限と取消伝播の回収と観測（Draflow 分） | H1a-04 |
| H-A11 | Draflow | 組織・binding・承認 step が一致するときだけ再開する。資格情報を受け取る経路がない | H1a-03 |
| H-A12 | Draflow | `examples/approval.json` と関連試験が同じ結果になる | H1a-01 |
| H-A13 | 両方 | 決定の早着と、届かないまま照会期限が来る場合も、一度だけ再開する | H1a-03、H1a-04 |
| H-A01・03・06・07・09 | ホスト | 適合試験キットに試験を用意し、テスト用ホストで通す。Prood での完了判定は I1a | H1a-05 |

## 検証コマンド

```bash
pnpm typecheck
pnpm test
pnpm build
pnpm size
pnpm package:check
```

H1a-01 以降は、共有台帳の試験を CI と同じ手順で PostgreSQL に対しても実行する。

## 互換性への影響

- **Wait ノードとトークン方式。** `examples/approval.json` は、今までどおり動く（H-A12）。
- **core の拡張。** `SuspensionRequest` に `host` の種類が、`NodeType` に `pinnable` が増える（ADR 0003）。再開理由は増やさない。既存のノードと保存済みの checkpoint の意味は変えない。
- **台帳のスキーマ。** 表が1つ増える。PostgreSQL は version 7 に上がる。version 6 以前からの更新を試験する。
- **既存パッケージと `standardNodes`。** 承認ノードは human-task パッケージに置き、`standardNodes` には加えない。

## H1a でやらないこと

- 複数人承認（H1b）
- 再割当・委任・差し戻し（H2）
- 組込みのタスクストア（H1x）
- 回答画面と受信箱（ホストの責務、U1）
- Prood 側の実装（P1）と Prood への接続（I1a）
- State 判定（S1a）
- 記録付き HTTP の adapter

## 未決事項

- **Prood で決める部分。** 申請を作る API の入力、決定イベントの形、承認記録の参照の形は、Prood の PR 20 の設計と合わせて確定する。それまではテスト用ホストの形で進め、port の契約が変われば adapter で吸収する。
- **`occurrence` の決め方。** H1a では1つの operation の同じ承認 step は1回だけなので、既定 1 とする。同じ step を繰り返す業務が現れた時点で、決め方を ADR に追記する。
- **照会期限の既定値。** H1a-04 で1日に決めた。照会は、届かなかった決定を回収するためだけに行うからである。ホストは `approvalQueryMs` で変えられる。

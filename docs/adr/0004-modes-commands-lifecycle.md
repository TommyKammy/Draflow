# ADR 0004　実行モード、ホスト業務コマンド、台帳の更新と復元（ADR-C）

- **状態**　採用（2026-12-03）。I1a-01b・I1a-01c・I1a-03 で実装する。
- **対象**　`apps/server` の台帳（SQLite・PostgreSQL）とホスト、新しい `packages/host-command`（`@draflow/host-command`）、`packages/nodes` の記録付き HTTP、`packages/host-conformance`
- **関連**　機能拡張企画書 v0.3 第7.6節・第7.7節・第9章・第10章・第12章・第15.1節、[I1a 計画](../i1a-plan.md)の D-I3 と第6節、[ADR 0003](0003-approval-binding.md)

## 背景

企画書第15.1節は、ADR-C で次のことを I1a 着手前に決めるとしている。

- 実行モードと取消（推奨は「simulation と本番の復旧を分け、commit と取消はホストで直列化する」）
- スキーマの更新・保持・復元（推奨は「旧参照を保持し、混在の可否と回復方法を明示する」）

I1a 計画で、ここに次の2つを加えた。

- ホストの業務コマンドを Workflow から呼ぶ port（D-I3）
- run を越えて同じ値になる副作用キー

Draflow `main`（`8398745`）のコードを調べて、次のことが分かった。

- **simulation がない。** `ExecutionEngineOptions.preview` は、エディター向けに式の文脈を残すだけである（`packages/core/src/engine.ts`）。`previewPublication` は、グラフをたどって副作用を分類するだけで、何も実行しない（`apps/server/src/preview.ts`）。副作用を隔離するフラグはない。
- **手動実行の扱い。**
  - エディターの実行はメモリ上で動く。`host` の wait と記録付き HTTP は、「durable host が必要」というエラーになる。
  - テスト Webhook（`listenTest`）は durable な run で、副作用は本物である。
- **redrive は同じ run で行う。** `host.redrive` は同じ run ID を開き直し、`effects` の行とキーをそのまま使う。
- **run が替わる場合がある。** 次の場合は、同じ論理操作に新しい run ID が付く。
  - 配送の重複排除期間（`dedupMs`、既定 24 時間）を過ぎて、同じイベントが届いた場合。
  - 運用者が `start` で起動し直した場合。
- **副作用のキーは run ごとである。** `effects` は `(runId, nodeId, visit, item)` が主キーで、`key` は予約時の `randomUUID()` である。
- **業務コマンドの手段がない。** Workflow から呼ぶ手段はない。Phase 8 の `executeBusiness` は業務 run 専用である。
- **台帳の版の扱い。**
  - PostgreSQL は `ledger_version` を開くときに1段ずつ上げる（現在 7）。知らない版は拒否する。
  - SQLite には版の番号がない。
- **削除の仕組みがない。** `runs`、`effects`、`approval_bindings`、`business_receipts`、`operator_audit` を消す処理はない。
- **未知のノードは止まる。** 起動時と claim 時の `restore` が失敗し、ワーカーが止まる。

ホストの側では、Prood と適合試験キットのテスト用ホストが次のように答える。

- 既に閉じた operation への `cancelOperation` には、`{ status: 'canceled', replayed: true }` を返す。
- 適用済みの operation には `alreadyCommitted` を返す。

## 決定

### 1. 実行モードの対応

企画書第10章の各行に、Draflow の経路を次のように対応させる。

| 企画書の操作 | Draflow の経路 | 決定 |
| --- | --- | --- |
| 履歴参照・リプレイ | 実行一覧と `execution-replay` は、記録した結果を再生するだけ | 変更しない |
| 明示的 simulation | ない | I1a では作らない（下記） |
| 手動・部分実行 | エディターのメモリ実行 | 承認とホスト業務コマンドは `host` の wait なので、durable host でないとエラーになる。両ノードは `pinnable: false` とし、部分実行では以前の出力を使わない（ADR 0003 §2b） |
| 手動・部分実行 | テスト Webhook（durable、副作用は本物） | `host` の wait（`approval`・`command`）を拒否する。試験の run で、本番の承認申請や業務更新を作らない |
| ピン利用 | `pinData` | 上と同じ。承認の結果にも、業務コマンドの結果にもならない |
| 本番 redrive | 同じ run ID と同じ `effects` 行 | 変更しない。§3 のキーで、別の run でも同じ結果を得る |
| 別の run による再処理 | 重複排除期間後の再配送、運用者の `start` | 承認 binding（ADR 0003）、業務コマンド（§2）、operation 単位の副作用（§3）は operation から決まるキーで同じ記録に接続する。承認を作り直さず、適用を二重に送らない |
| 結果不明の外部処理 | `effects` の `unknown` と `review`・`reconcile` | 業務コマンドは、同じ `commandId` で照会と再送を行う（§2）。副作用は既存の照合に従う |
| 未 commit の業務取消 | run の取消 | §4 |
| commit 後の補償 | Phase 4 の compensation | 新しい業務操作として扱う。I1a では作らない |

**simulation を作らない理由。** I1a の受入（I-01〜I-03）は、本番の経路と mock のカレンダーで確かめる。simulation が要るのは、定義の作成者が本番に書かずに試したいときである。その場合は、承認 port・業務コマンド port・HTTP を mock に差し替えるモードを、別の ADR で定義する。それまでは、`preview` という名前のオプションを simulation と呼ばない（企画書第10章）。

### 2. ホスト業務コマンド

#### パッケージ

`@draflow/host-command` に、port の型、コマンドの検証、ノードを置く。依存は `@draflow/core` の型だけとし、`human-task` とは独立させる。core、nodes、runtime、storage、element、rules、rule-node、human-task は、このパッケージを import しない。apps/server は依存してよい。境界は、ADR 0003 §1 と同じ試験で検査する。

#### port

```ts
interface HostCommandPort {
  execute(command: HostCommand, signal: AbortSignal): Promise<HostCommandOutcome>;
  result(ref: { type: string; commandId: string }, signal: AbortSignal):
    Promise<HostCommandOutcome | { status: 'unknown' }>;
}

interface HostCommand {
  type: string;        // ホストが登録したコマンドの種類
  commandId: string;   // 下記の規則で Draflow が導く
  operationId: string;
  input: JsonObject;   // 種類ごとの入力。4 KiB まで
}

type HostCommandOutcome =
  | { status: 'succeeded'; data: JsonObject; replayed: boolean }
  | { status: 'refused'; reason: string }
  | { status: 'retryable' };
```

- **組織と主体。** port は組織ごとに作る（`ApprovalPort` と同じ）。`actor` は渡さない。コマンドを実行する主体は、ホストが申請記録から解決する（I1a 計画 D-I4）。
- **Prood での対応。** adapter が次のように対応させる。
  - `apply` は `executeOperation` に渡す。`committed` は `succeeded` になり、`data` に `recordVersion` が入る。
  - `close` は `cancelOperation` に渡し、`input.reason` を理由にする。`canceled` は、`replayed` の値によらず `succeeded` になる。`alreadyCommitted` は `refused`（`already_committed`）になる。
  - `record` は、反映済みを記録するコマンド（I1a 計画 第6節の5）に渡す。
  - `result` は `getCommandResult` に渡す。
- **拒否と一時障害。**
  - `refused` は終端で、再送しない。`stale_subject`、`forbidden`、`operation_canceled` などの理由は、そのまま分岐の item に入れる。
  - port の例外と `retryable` は一時障害として、同じ `commandId` で再送する。
  - `stale_version` は、版を求めない入口（I1a 計画 第6節の4）では起きない。届いた場合も `refused` とし、`commandId` を変えない。

#### ノード

| 項目 | 決定 |
| --- | --- |
| type | `draflow.hostCommand`、version 1、category `network`（core の型を増やさない）、`externalEffect: 'write'`、`pinnable: false` |
| 出力 | `Succeeded`、`Refused` の2つ。一時障害は出力に流さず、待ち続ける |
| 入力 | 1 item だけ。0件または2件以上は明示エラー |
| `commandType` | `literal`。ホストが登録した種類 |
| `step` | `literal`。Workflow の中でこのコマンドを区別する名前（例：`apply`、`close`、`calendar-recorded`）。ノード ID を名前替えしても、`commandId` は変わらない |
| `operationId` | 式で item から読む |
| `input` | 式を使える JSON object。評価後に 4 KiB まで |
| `errorModes` | `['errorOutput']`。`continue` で失敗が `Succeeded` に流れるのを防ぐ |
| 出力する item | 入力 item に `json.hostCommand = { type, step, commandId, status, data?, reason?, replayed }` を加える |

#### `commandId`

```text
commandId = sha256(JSON.stringify(['command', organization, operationId, commandType, step]))（16進）
```

- run ID、workflow の revision、`input` は含めない。同じ論理操作の同じ step は、どの run から呼んでも同じ `commandId` になる（企画書第7.6節）。
- 同じ `commandId` に違う `input` が来た場合、台帳は送らずに `idempotency_conflict` で失敗する。ホストに届いても `conflict` で拒否される。
- 長さは 64 文字で、Prood とキットの ID の上限（256）に収まる。

#### 保存と送信

業務コマンドは、既存の `host` の wait（ADR 0003 §2）を `kind: 'command'` で使う。core と engine は変えない。

1. ノードの `wait` は `{ mode: 'host', kind: 'command', dueAt: 0, request: { type, step, operationId, input } }` を返す。
2. 台帳は、1つのトランザクションで次のものを保存する。
   - checkpoint
   - 新しい表 `host_commands` の行（`state: unsent`）。評価済みの `input` をそのまま保存する。
   - 送信・照会・再送は、この行の `operationId` と `input` だけから要求を組み立てる。式を評価し直さず、run の checkpoint も読まない。checkpoint は wait の要求そのものを持たないうえ、取消で run が終わると `finish` が消すが、§4 のとおり `sent` のコマンドはその後も確定させる必要がある。
3. 同じ `commandId` の行が既にあり、`input` が同じなら、次のように扱う（別の run、redrive）。
   - 行が確定済み（`settled`）なら、ホストを呼ばずに、保存した結果ですぐに再開する。待つ run を記録する必要はない。
   - 未確定で、行の `runId` が別の run で、その run がまだ終わっていない（`finished`・`interrupted` でない）なら、接続せずに `host_command_conflict` で失敗する。承認 binding の「another run is waiting on this request」と同じ規則である。確定したときに再開する run は、常に1つになる。
   - 未確定で、行の `runId` がこの run か、終わった run なら、`runId` をこの run に替えて、その行の送信を続ける。
4. 送る直前に `sent` を記録してから、`execute` を呼ぶ。
   - 結果が返れば、`settled` と結果を保存する。そのうえで run を `reason: 'result'` で再開する。
   - 結果が分からなければ（例外、`retryable`、応答の喪失）、`sent` のまま残す。巡回は、まず `result` で照会する。`unknown` なら、間隔を空けて同じ `commandId` で `execute` を送り直す。新しい `commandId` は作らない。
5. 巡回は承認と同じタイマーで動かす。次の機会にも動く：保存の後、起動時、共有台帳の巡回。
   - PostgreSQL では ADR 0003 §7 と同じ方式で、組織と `commandId` ごとに排他する。対象の再読込、結果照会、必要な再送、結果保存までを同じワーカーが担当する。ワーカーが切断された場合に備え、ホストは同じ ID の要求が並行して届いても業務更新を一度だけ確定する。

| `host_commands` の列 | 内容 |
| --- | --- |
| `commandType`、`commandId` | 主キー。組織は台帳で束縛される |
| `operationId`、`step` | 照会と表示のため |
| `input` | 評価済みの入力（JSON、4 KiB まで）。送信と再送はこれを使う |
| `fingerprint` | `sha256(JSON.stringify(input))`。別の run が接続するときの比較に使う |
| `runId` | 待っている run（未確定の間は1つだけ） |
| `state` | `unsent`、`sent`、`settled`、`abandoned` |
| `outcome` | 確定した結果（JSON）。一度入ったら変えない |
| `attempts`、`nextAt` | 再送の回数と、次の照会時刻 |

### 3. run を越える副作用キー

記録付き HTTP（Phase 4.3）に、operation 単位のキーを選べるようにする。

- **ノードのパラメータ。**
  - `operationKey`：式で item から読む文字列。1〜256 文字。省略すれば、今までどおり run 単位のキーを使う。
  - `effectStep`：`literal`。省略時はノード ID。
- **キー。** 次の式で導く。

  ```text
  key = sha256(JSON.stringify(['effect', organization, workflowId, operationKey, effectStep]))
  ```

  workflow の ID を含めるのは、`effectStep` の既定値のノード ID が workflow の間で重なりうるためである。revision は含めない。`keyed` の配信では、これが `Idempotency-Key` になる。
- **保存。** operation 単位の副作用は、新しい表 `operation_effects` に置く。主キーは `key` で、ほかに `fingerprint`、`mode`、`state`、`result`、`runId`、`nodeId`、`visit`、`item`、`retryRun` を持つ。`runId` から `item` は持ち主の run を指す。
  - **run ごとの行。** この副作用に届いた run は、今までどおり `effects` に自分の行を持ち、新しい列 `operationKey` でこの表の行を指す。`review`、`reconcile` の対象、`finish` の検査は、この行で行う。`effects` の主キーと一意制約は変えない。
  - **補償。** `operationKey` を持つノードには補償を付けられない。後の run が結果を再利用するので、補償すると別の run の送信を取り消してしまうためである。
  - **空のキー。** `operationKey` を設定したノードで、式が空の値になったら失敗する。run 単位のキーに戻さない。
  - **組織。** 組織に結び付いた台帳でだけ使える。組織のない台帳を後で結び付けると、キーが変わってしまうためである。
  - **増分取り込み。** 増分取り込みの子 workflow では使えない。受信側のキーの有効期間は取り込みの scope ごとに決まるので、共有の副作用を別の scope から期限の後に再送しうるためである。
  - **認証の結び付け。** `fingerprint` には、要求に加えてノードの認証方式と資格情報の結び付けを含める。認証ヘッダーは要求の後で付くので、別のアカウントへの要求が結果を共有しないようにするためである。
- **`beginJournal` の規則。**
  - **行がない。** `unsent` で作り、この run を持ち主にする。
  - **`success` で `fingerprint` が同じ。** 送らずに、保存した結果を出力にする。
  - **`success` で `fingerprint` が違う。** 同じ論理 step に違う要求が来たので、送らずに `idempotency_conflict` で失敗する。
  - **`unknown`。** この run を `review` にする。`reconcile` は、その行を対象に既存の3つの操作（`applied`、`notApplied`、`retryKeyed`）を行う。
    - `retryKeyed` は、run 単位の記録と同じく、`unknown`・`fingerprint`・キーを変えない。そのうえで、行の `retryRun` に再開する run を記録する。これが再送の許可になる。
    - `unknown` で、`retryRun` がこの run、配信が `keyed`、`fingerprint` が同じなら、`review` にせずに同じキーで送る。成功すれば `success` にし、`retryRun` を消す。結果がまた不明なら、`retryRun` を消して、この run を `review` に戻す。
    - それ以外の `unknown`（ほかの run、許可のない再実行）は、今までどおり `review` にする。自動の再送はしない。
  - **`unsent` で、持ち主がこの run。** 同じキーで送る。ワーカーが予約の後・送信の前に止まって同じ run が checkpoint から再開した場合や、`reconcile(notApplied)` で `unsent` に戻って持ち主の run が再び実行された場合である。run の実行は、既存の claim（lease）で1つのワーカーに限られる。
  - **`unsent` で、持ち主が別の run で、その run が終わっている（成功、エラー、取消、回復で終わった `interrupted`）。** 持ち主をこの run に移し、同じキーで送る。
  - **`unsent` で、持ち主が別の run で、その run がまだ終わっていない。** `effect_in_progress` で失敗する。2つの run が同じ副作用を同時に送らない。
- **`reconcile` の規則。** `reconcile` は run ごとの行を指定し、その行が指す `operation_effects` の行に次のことを行う。同じ副作用で `review` にある別の run の行は変えない。その run は再開したときに、行の新しい状態を読む。
  - `applied`：まだ `success` でなければ、与えた結果で `success` にする。既に `success` なら、保存した結果をこの run の出力にする。
  - `notApplied`：`unknown` なら `unsent` に戻し、この run を持ち主にする。
  - `retryKeyed`：`unknown` で `keyed` のときだけ、`retryRun` にこの run を記録する。既に `success` なら行わない（`applied` を使う）。
  - **送信中の持ち主。** 共有の行が `unknown` で、持ち主が別の run でまだ `running` なら、`notApplied` と `retryKeyed` は受け付けない。持ち主の要求がまだ届く途中かもしれないので、別の run に送らせない。
  - **要求が違う run。** run ごとの行の `fingerprint` が共有の行と違えば、どの決定も共有の行を変えない。共有の行が `unknown` の間は `reconcile` を受け付けない。確定した後は run ごとの行を `unsent` に戻すだけにする。再開した run は共有の行に改めて出会い、`success` なら `idempotency_conflict` で失敗する。別の要求の結果を受け取ることはない。
- **結果の保持。** `finish` は `effects.result` を消すが、`operation_effects.result` は残す。後の run が出力として使うためである。大きさの上限は、run 単位の記録と同じにする。

I1a の参照 workflow は、通知 mock とカレンダー mock の両方で `operationKey` に `operationId` を指定する。

### 4. 取消

commit と取消の勝者は、ホストの operation 行で決める（企画書第7.7節）。Draflow は、run の取消を業務の取消として報告しない。

- **承認を待っている run の取消。** ADR 0003 §7 のとおり `ApprovalPort.cancel` を呼ぶ。Prood は同じトランザクションで operation も閉じる（I1a 計画 第6節の7）。
- **決定の後の run の取消。** run に決定（`approved`・`rejected`・`expired`・`canceled` のどれでも）を持つ binding があれば、`cancelTree` はその binding にも `cancelState: requested` を記録する。巡回は同じキーで `ApprovalPort.cancel` を呼ぶ。
  - 決定の後の分岐で、operation を閉じるコマンド（`apply` か `close`）が `unsent` のまま取り消されることがあるからである。そのコマンドは下のとおり `abandoned` になるので、operation を閉じる手段をこの取消で残す。
  - operation がまだ open なら、Prood は承認の記録を変えずに operation を閉じ、`alreadyTerminal`（元の決定）を返す。閉じる理由は、`approved` なら `canceled`、`rejected`・`expired` なら決定と同じ理由とする。キットの `business.close-by-decision` と同じ区別である。
  - operation が既に閉じているか、適用が先に確定していれば、何も変えずに `alreadyTerminal` を返す。
  - 第6節の7をこの範囲に広げることを、Prood に依頼する。
  - キットの `business.port-cancel-closes` が、保留中・承認後・却下後・適用後の4つを確かめる。閉じる理由は契約から読めないので、キットでは確かめず、Prood の試験で確かめる。
- **業務コマンドを待っている run の取消。**
  - `unsent` の行は、`cancelTree` と同じトランザクションで `abandoned` にし、送らない。送信の直前に `sent` を記録する処理と同じ台帳で直列化するので、両方が起きることはない。
  - `sent` の行は、送ったコマンドを取り消せないので、巡回が照会を続けて結果を確定させる。run は取消として終わり、`Succeeded`・`Refused` のどちらにも進まない。確定した結果は、run の transition に `command:settled-after-cancel:<status>` として残す。
- **Prood からの取下げ。** 変更しない。取下げの決定イベントで `Canceled` の分岐に進み、`close` コマンドは `canceled`（`replayed: true`）を受け取って成功とする。
- **表示。** run の取消後、operation が閉じたか適用が先に確定したかは、ホストの答えで初めて分かる。それまでの運用 UI では、取消を「処理中」と表示する。

### 5. スキーマの更新

版12では両 DB の `deliveries` に `fingerprint` と `operationEvent` を追加する。業務イベント `operation.requested` は組織内でイベント ID を永続的に予約する。経路を変えて再送しても新しい実行を作らない。通常の受付は従来のスコープを維持し、厳密な公開版または `verifyContent` の指定時に内容を比較する。

照合には保存する items の JSON を使い、オブジェクトのキー順だけを揃えて SHA-256 を記録する。配列順は保持し、実行への入力、HTTP 本文、コマンドの既存の照合規則は変えない。異なる内容は `event_id_reused`、旧台帳などで元の内容を証明できない場合は `event_content_unverified` として停止する。元の受付を上書きせず、組織の台帳には衝突件数を記録する。旧台帳の未確認の配送は発行元と突き合わせてから移行する。

- **PostgreSQL。** `ledger_version` 8 で `host_commands` を足す（I1a-01b の最初の変更）。9 で `operation_effects` と `effects.operationKey` を足す（§3）。10 で `runs.restoredAt` を足す（§7）。開くときの自動の段階更新は、今までどおりとする。SQLite も同じ表と列を足す。
- **SQLite。**
  - `PRAGMA user_version` に台帳の版を記録し始める。I1a のバイナリは、表を作った後で 8 を書く。
  - 自分より新しい版を見たら、開くのを拒否する。
  - 7 以前のバイナリは版を確かめないので、新しいファイルを古いバイナリで開くことは保証しない（下記の手順で防ぐ）。
- **移行。** `migrate.ts` の `optionalTables` に2つの表を足す。
- **版の混在。** 版の違うワーカーを同じ台帳で同時に動かすことは保証しない。
  - 7 のバイナリは、8 の PostgreSQL 台帳を開くときに拒否する。
  - ただし、既に開いているプロセスは確かめ直さない。
- **更新の手順。** README に次の順序を書く。
  1. 台帳を使うすべてのホストを `close` で止める。
  2. 台帳をバックアップする。
  3. 新しいバイナリを1つ起動して、台帳を更新させる。
  4. 起動時の検査が通ったことを確かめる。
  5. 残りのホストを起動する。
- **長く待つ run は終わらせない。** 承認待ちの run を終わらせることを、更新の前提にしない。checkpoint、binding、`host_commands` は版をまたいでそのまま読める。
- **戻せないこと。** downgrade は行わない。戻すときは、更新前のバックアップから復元する（§7）。
- **未知のノードと wait。** 既存の検査に頼る。
  - 未知のノード型を持つ revision を待つ run があれば、起動時と claim 時の検査でホストが止まる。
  - 扱えない `host` の wait の種類は、`suspend` で失敗する。

### 6. 保持

I1a では削除の仕組みを足さない。次の行は、run の終了後も残す。

| 表 | 残す理由 |
| --- | --- |
| `publications` | 待っている run と、redrive・再配送の対象の revision を解決するため（既存の起動検査） |
| `approval_bindings` | 別の run が同じ operation の承認に接続するため |
| `host_commands` | 別の run が同じコマンドの結果を受け取るため |
| `operation_effects` | 別の run が同じ副作用を二重に送らないため |
| `business_receipts`、`deliveries` | 配送の重複排除 |

将来、削除を足す場合は、次の条件をすべて満たす行だけを対象にする。

- run が終端にある。
- ホストが operation の終了（committed または canceled）を返している。
- ホストの再配送期間を過ぎている。

消したキーに後から届いた要求を、新しい操作として実行しない（企画書第12.1節）。そのため、operation 単位の表では、行を消しても、キーと終端の状態だけは残す。

### 7. 復元

台帳をバックアップから戻すと、外部で既に行った処理を台帳が知らない状態になりうる。

- **承認と業務コマンドは、そのまま再送してよい。** キーは決定的に導くので、同じキーで送ればホストが保存した結果を返す。
- **副作用は再送しない。** 復元した台帳には、2種類の危うい副作用がある。
  - `effects` と `operation_effects` で `success` でない行。バックアップの後に送られたかもしれない。
  - 行がない副作用。バックアップの後に予約して送ったものは、復元した台帳に行がない。たとえば、承認を待っていた run が、バックアップの後で再開して HTTP を送った場合である。復元した承認から同じ run が再開すると、§3 の「行がない」規則では送ってしまう。
- **CLI。** 復元の後、ホストを起動する前に、`markRestored`（`apps/server/dist/mark-restored.js`）を実行する。このコマンドは、1つのトランザクションで次のことを行い、件数を返す。
  - `operation_effects` の `success` でない行は、すべて `unknown` にする。照合は持ち主の run の行から行う。持ち主が終わっていれば、その run の行も `unknown` にし、run を開き直さずに確定させる。持ち主がノードを過ぎてまだ動いていれば、run が終われるように行を `unsent` のまま残し、run が終わるときに `unknown` にする。それまでは、同じ要求の別の run が自分の行から照合できる。
  - その行をまだ送れる run（記録付きのノードの中にいる run、`review` の run、下の開き直せる終わった run）の `effects` で、`success` でない行をすべて `unknown` にする。`retryKeyed` で与えた再送の許可も取り消す。ノードを過ぎた run と、ほかの終わった run の `unsent` の行は、もう送られないので変えない。照合できない `unknown` の行が残ると、run が終わるときに止まるからである。
  - 終わった run（`finished` と、回復で終わった `interrupted`）の `unknown` の行は、`reconcile` の `applied` か `notApplied` で、run を開き直さずに確定できる。運用 UI もこの2つだけを示す。確定するまでは、その run の補償を始められない。
  - 例外は、operation 単位のノードで、run がまだ取得（claim）していない行である。operation のキーはノードが式を評価するまで分からないので、`unsent` のまま残し、run を `review` にしない。run は再開し、下の規則で共有の行を `unknown` にしてから `review` になる。共有の行がないまま照合で `applied` にすると、別の run が送ってしまうからである。
  - 記録付きのノードの中で止まった run（checkpoint が `effect`）のうち、`unknown` の行を持つものを `review` にする。そのノードを過ぎた run は、ノードを再び実行するときに `review` になる。
  - 復元した台帳で終端でない run すべてに、復元の印（`runs.restoredAt`）を付ける。終わった run でも、開き直せるものには付ける。確定した補償の段を持ち、補償が済んでいない root（`compensations` の行がまだないものを含む）、redrive の地点（`recoveryPoints` の `data` が残るもの）を持つ run、その地点が開き直す子の run、失敗した補償の段の子の run（`retryCompensation` が開き直す）、まだ動いている並列の波の中で失敗した子の run（波が終わると redrive の地点になる）である。補償の各段と redrive が起動する子は印を受け継ぐ。バックアップの後で、既に redrive や補償を行ったかもしれないからである。
- **復元の印を持つ run の新しい副作用。** `beginJournal` が行を新しく作るとき、`unsent` ではなく `unknown` で作り、送らずに run を `review` にする。
  - 印は消さない。redrive で開き直した run も同じに扱う。
  - run が起動する子 Workflow と補償の run は、印を受け継ぐ。バックアップの後で、子の run が既に送っているかもしれないからである。
  - 要求を記録していない行（`markRestored` の前に送っていない行と、印で作った行）には、`retryKeyed` を拒否する。バックアップの後の送信が、別のキーを使ったかもしれないからである。
  - 運用者は、相手側の記録と照らして `reconcile` する（`applied` か `notApplied`）。`notApplied` の後は、今までどおり同じキーで送る。
  - 例外は、`operation_effects` の `keyed` の配信だけである。キーは operation から決まり、バックアップの前後で同じなので、受信側が重複を除く。run 単位のキーは予約のたびに乱数で作るので、例外にしない。
  - operation 単位の行は、印があっても `unsent` で予約する。`manual` の配信は、まだ取得していなければ、共有の行がないときは `unknown` で作り、`unsent` で持ち主が終わっているときは `unknown` にして自分を持ち主にし、`review` になる。持ち主がまだ終わっていなければ、送信の途中（待機による遅延など）かもしれないので、通常の引き継ぎと同じく行を変えない。印のない run も、照合が済むまで送らない。成功を保存した行なら、その結果を使う。
  - 印のない run が、印のある run より先に同じ operation の段に届くと、共有の行がまだないので送る。ホストを起動した直後の短い間だけで、印のある run が再開すれば閉じる。
  - 承認の作成と業務コマンドも、キーが決定的なので、印があっても止めない。
- **README の手順。** 「停止 → 復元 → `markRestored` → 起動 → review の照合」の順に書く。

## 検討した代替案

| 案 | 採らなかった理由 |
| --- | --- |
| 業務コマンドを記録付き HTTP（`effects`）で送る | Prood はインプロセスで接続する。`commandId` を HTTP のキーにするだけでは、結果の照会（`result`）と終端の拒否を扱えない |
| core の `SuspensionRequest` に `command` を足す | 既存の `host` で足りる。core が業務コマンドを知る必要はない |
| `commandId` に run ID を含め、run が替わったら新しい ID にする | 再配送や再起動の後で、同じ適用を別のコマンドとして送ることになる。ホストは operation で二重の確定を防ぐが、2回目は `already_committed` で拒否される。成功した適用が `Refused` に流れる |
| `effects` の主キーを `key` に替える | 既存の redrive、`reconcile`、運用 UI が `(runId, nodeId, visit, item)` に依存している。operation 単位の副作用だけを別の表に分けるほうが影響が小さい |
| `previewPublication` を simulation として扱う | 静的な分類で、実行しない。企画書第10章は「名前だけで安全な simulation と判断しない」としている |
| 版の混在を保証する | 試験の費用に見合う運用上の必要がまだない。止めてから更新する手順で足りる |
| 復元後に副作用を自動で再送する | 企画書第12.2節に反する。キーを受け付けない宛先では二重送信になる |

## 受入試験

| 試験 | Issue |
| --- | --- |
| テスト Webhook の run で、承認と業務コマンドの wait が拒否され、ホストに何も届かない | I1a-01b |
| エディターの実行・ピン・部分実行から、`Succeeded`・`Refused` に進めない | I1a-01b |
| 同じ operation の別の run が、確定済みのコマンドの結果をホストに送らずに受け取る | I1a-01b |
| 結果不明のコマンドを、照会と同じ `commandId` での再送で確定させる。新しい ID を作らない | I1a-01b |
| `unsent`・`sent` のコマンドを持つホストを止めて起動し直すと、保存した `input` で同じ要求を送る。run が取消で終わり checkpoint が消えた後も、`sent` のコマンドを照会と再送で確定させる | I1a-01b |
| `stale_subject`・`forbidden` が `Refused` に流れ、再送されない | I1a-01b |
| `unsent` のコマンドを持つ run を取り消すと、ホストに送られない。`sent` のコマンドは照会で確定し、分岐に進まない | I1a-01b |
| 決定（承認・却下・期限切れ）の後で、`apply`・`close` が `unsent` のまま run を取り消すと、open の operation が決定に応じた理由で閉じる。適用が先に確定していれば何も変わらない | I1a-01b（キット）、I1a-01d（Prood） |
| operation 単位の副作用は、別の run から同じキーで送られ、成功済みなら送られない。結果不明なら `review` になる | I1a-01b、I1a-03（I-03） |
| PostgreSQL 7 から 8 への更新で、承認待ちの run がそのまま再開する。7 のバイナリは 8 の台帳を拒否する | I1a-01b |
| SQLite で自分より新しい `user_version` を拒否する | I1a-01b |
| `markRestored` の後、`success` でない副作用が送られず、`review` になる | I1a-03 |
| バックアップの後で送った副作用を持つ run を復元して再開すると、その副作用は行がなくても送られず、`review` になる。operation 単位の `keyed` の副作用は同じキーで送られる | I1a-03 |
| 予約の後・送信の前に止まった run を回復すると、持ち主の run として同じキーで送る。`reconcile(notApplied)` の後も同じ | I1a-01b |
| operation 単位の `unknown` の副作用に `retryKeyed` を行うと、再開した run が同じキーで1回送る。ほかの run や許可のない再実行は `review` になる | I1a-01b |
| 未確定のコマンドに、待っている別の run が接続しようとすると `host_command_conflict` で失敗する。確定済みなら、どの run もすぐに再開する | I1a-01b |

## 結果

- **得られること。**
  - 同じ論理操作は、run が替わっても同じ承認、同じコマンド、同じ副作用のキーに結び付く。
  - 承認と業務の取消の勝者は、常にホストが決める。
- **core の変更。** ない。`host` の wait に `kind: 'command'` が加わるだけである。
- **台帳の変更。**
  - 表が2つと、`runs` の列が1つ増える（PostgreSQL は版 8 から、使う変更ごとに1つずつ上げる）。
  - SQLite は版の番号を持ち始める。
- **記録付き HTTP の変更。** 任意のパラメータが2つ増える。指定しない既存の Workflow の動作は変わらない。
- **Prood への依頼の変更。** I1a 計画 第6節の7を、決定の後の取消にも広げる。業務コマンドの port は、第6節の3〜5のコマンドを1つの adapter で受ける。
- **残ること。**
  - simulation のモード。
  - 削除の仕組み。
  - 版の混在の保証。
  - いずれも、必要になった時点で別の ADR で扱う。

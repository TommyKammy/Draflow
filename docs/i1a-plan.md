# I1a 計画　期限変更申請の縦断例（Prood）

対象は Draflow main `3336e68`（P1 ブリーフの固定まで）と Prood main `525804e80fd311f8e908ed1b1b636c396185b412`（P1-01〜03 のマージ後）。機能拡張企画書 v0.3 の I1a（第13.1節、第13.2節、第14.2節の I-01〜I-03、第15.1節の ADR-C）を実装単位に分解する。

I1a の到達点は次のとおり。

- Prood のタスクで出された期限変更申請が、Draflow の Workflow で経路選択（Rule）、1名承認、期限の適用、通知と外部カレンダー mock への反映まで、一つの業務履歴としてつながる。
- 正常・却下・期限切れ・取消・対象変更（`stale_subject`）・応答喪失・強制停止後の復旧を、SQLite と PostgreSQL の両方で通す。
- H-A の両方担当の項目（H-A02・05・08・10・13）を、テスト用ホストではなく Prood で完了させる。

**担当の分け方。** 承認記録・申請状態・期限の更新は Prood の責務で、Draflow は持たない（PO 決定 D1）。Draflow が I1a で行うのは、Workflow の結線、ワーカーの構成、ホストの業務コマンドを呼ぶ手段、縦断試験である。Prood に求める契約は[第6節](#6-prood-との契約)にまとめ、Prood の進み具合に Draflow の作業を依存させない（[第5節](#5-issue-の分け方)）。

## 1. 着手時点の確認（2026-12-03）

### Prood 側（P1）

Prood からの完了報告を、Prood リポジトリで次のとおり確かめた。

- Prood `origin/main` は `525804e`（Prood PR #37 のマージ）で、このコミットの CI は成功している。
- `packages/vendor/draflow-host-conformance` は Draflow `b93fd2a` の `packages/host-conformance` と同じである。差分は `UPSTREAM.json` に記録された2点だけ。
  - `@draflow/human-task` の型を `src/human-task-approval.ts` に複製した。複製元の `packages/human-task/src/approval.ts` と完全に一致する。
  - 上の複製に合わせて import 文を書き換えた。
- `tests/contracts/p1-01-draflow-conformance.test.ts` は、全 case で `unsupported(host, check)` が `undefined` であることを確かめてから実行する。このため、報告の「40/40 PASS・0 skipped」は試験そのものが保証している。case 数は承認記録 16、業務更新 12、複数人承認 12 で、キットと一致する。

### Draflow 側

| 成果 | 状態 | I1a での使い方 |
| --- | --- | --- |
| R1b の Rule Evaluate ノード（`@draflow/rule-node`） | 完了。`prood-worker.mjs` の registry に1行足せば登録できることを R1b-03 で確かめた | 経路選択（手順2） |
| H1a の承認ノード・binding・決定イベントの受付・照会期限 | 完了（ADR 0003） | 承認待ち（手順3〜4） |
| H1b の複数人承認 | 完了。Draflow 側の変更なし | I1a は1名承認。追加作業なし |
| 適合試験キット | 完了。Prood が 40/40 に合格 | X-09 とホスト担当の H-A は P1 の結果で完了 |

## 2. 現状との差分

企画書第13.2節の手順を、既存の資産で何がそのまま動き、何が足りないかで整理する。根拠は Draflow `3336e68` と Prood `525804e` のコードである。

| 対象 | 現状 | I1a での扱い | 分類 |
| --- | --- | --- | --- |
| Workflow の起動（手順2） | Phase 8 の配送（Prood の `deliverNext`）は `automation_deliveries` だけを読む。ここに積まれるのは Prood の自動化ルール（`when` が `task.created` などの閉じた語彙、`action` が `statusId`・`assigneeId`）に一致したものだけである。Draflow の `acceptBusiness` は、その提案から固定の業務 workflow を組み立てて実行する | `dueChange.requested` はこの形に乗らない。Prood に Workflow 向けの配送を足し、Draflow は `host.accept(workflowId, trigger, { key: eventId, items })` で参照 workflow を起動する | 新規（両方） |
| 決定イベントの配送（手順4） | `approval.decision.committed` は Prood の `outbox_events` に書かれる。これを読むのは Prood ワーカーの `outboxDispatcher`（Retraced への監査配送）だけで、Draflow には届かない | 起動と同じ配送で受け取り、`host.acceptApprovalDecision({ organization, eventId, decision })` に渡す | 新規（両方） |
| `delayDays`（手順2） | `dueChange.requested` の payload は `operationId`・`taskId`・`previousDueOn`・`requestedDueOn`・`subjectContentVersion` で、`delayDays` がない | 企画書第6.3節のとおり、プロジェクトのタイムゾーンで換算した整数を Prood が payload に入れる。Draflow は日付の計算をしない | Prood に依頼 |
| ワーカーの実行レーン | `prood-worker.mjs` は `businessOnly: true` で、業務 run（`business` レーン）しか実行しない | I1a の参照 workflow は通常の run である。`businessOnly` を外し、`prepareBusiness` を渡したまま `all` レーンで動かす（[D-I2](#d-i2ワーカーの実行レーン)） | 小さな拡張 |
| 承認ノードと port（手順3） | `prood-worker.mjs` は承認ノードを登録せず、`approvals` も渡していない。Prood の `createApprovalPort(workspaceId)` は `ApprovalPort` と構造的に互換 | `approvalNode` を registry に足し、`approvals: createWorkflowApprovalUseCases(deps).createApprovalPort(organization)` を渡す。adapter は要らない | 既存で充足 |
| 経路から承認者へ（手順2〜3） | Rule Evaluate は出力 0 が Matched、出力 1 が Not matched、invalid は error 出力（ADR 0002）。承認ノードの `policyId` はノードのパラメータ。Prood の `allowedStepIds` の既定は `["manager"]` | 2つの承認ノードを置き、Matched 側は管理者の方針、Not matched 側は依頼者の方針を指す。step は両方 `manager` のままにし、Prood の `allowedStepIds` は変えない | 既存で充足 |
| 適用コマンドの呼出し（手順5） | Workflow からホストの業務コマンドを呼ぶ手段がない。Phase 8 の `executeBusiness` は業務 run 専用で、引数が自動化ルールの配送に結び付いている | ホスト業務コマンドの port とノードを足す（[D-I3](#d-i3適用コマンドの呼び方)）。設計は ADR-C で決める | 新規 |
| 取消・取下げ | Prood の取下げは、待っている承認申請と operation を同じトランザクションで閉じ、`canceled` の決定イベントを出す。Draflow の run の取消は ADR 0003 §7 で `ApprovalPort.cancel` を呼ぶが、閉じるのは承認申請だけである。取り消した run は承認の分岐に進まないので、[参照 workflow](#4-参照-workflow) の close も通らない。キットのテスト用ホストも、承認申請の取消では operation を open のまま残す | Prood からの取下げはそのまま使う。Draflow からの取消では、Workflow 由来の承認申請を port で取り消したとき、Prood が同じトランザクションで operation も `canceled` で閉じるよう、ホストの契約を広げる（[第6節](#6-prood-との契約)の7）。キットに case を足し、テスト用ホストで通す | 小さな拡張 |
| 通知と外部カレンダー mock（手順6） | 記録付き HTTP（Phase 4.3 の `effects`）で、キーと結果不明の照合がある。ただし `beginJournal` は effect を run ID・ノード・visit・item で予約し、キーは予約時の `randomUUID()` である | 同じ run の中の再送はそのまま使える。本番 redrive などで別の run に替わると、同じ反映が新しいキーで送られる（I-03 に反する）。副作用のキーを、論理操作と副作用 step（`operationId` とノード）から決まる値にし、run を越えて同じ予約を使う（企画書第9.2節）。設計は ADR-C で決める。mock サーバーは試験の中に置く。反映結果は [D-I5](#d-i5失敗時の表示) のとおり `record` コマンドで Prood に伝える | 設計判断 |
| 表示（企画書第11.2節・第13.2節） | Prood の受信箱は Workflow 由来の承認を同じ受信箱に出す（D1）。申請・回答・適用の HTTP API と Web UI は未実装 | 「承認済みだが期限未更新」「期限更新済みだが外部カレンダー未反映」を示す必要がある（[D-I5](#d-i5失敗時の表示)） | Prood に依頼 |
| 状態機械（S1a） | 未実装。企画書 v0.3 で S1a は I1a に統合され、純粋関数だけを作る | `planTransition` と定義検証を rules の subpath に置く（I1a-02） | 新規 |
| ADR-C | 企画書第15.1節は「I1a 着手前」に確定するとしている | [ADR 0004](adr/0004-modes-commands-lifecycle.md)（I1a-00）で提案した | 新規 |
| CI の `prood-integration` | Prood を `af79a32` に固定している | `90d5162` に上げ、I1a の縦断試験と U-01 を SQLite と PostgreSQL で流す（2026-12-05）。I1a-05 の後は `4e3c0ce` | 小さな拡張 |

## 3. 決めること

推奨案を先に書く。PO の判断が要った D-I5 と D-I6 は、2026-12-04 に推奨案で確定した。残りは ADR-C と Prood との合意で確定する。

### D-I1　Workflow 向けの配送経路

- **推奨：** Prood に、Draflow 向けの配送キューを Phase 8 と同じ形（claim・lease・confirm）で足す。`dueChange.requested` と `approval.decision.committed` を、outbox への追記と同じトランザクションで積む。ワーカーは自動化ルールの配送と同じループで処理する。
- **理由：** Phase 8 と同じ原子性と再送の契約をそのまま使える（企画書第9.2節）。Retraced への監査配送とは独立に再送・停止できる。確認（confirm）に残す値には、起動では run ID、決定ではイベント ID と結果を使う。
- **退けた案：**
  - Prood の `outboxDispatcher` に Draflow への配送を相乗りさせる。dispatcher は1つで、Retraced への配送と配送済みの印を共有する。片方の失敗で両方が再送され、監査配送の停止が Workflow を止める。
  - Draflow が Prood の `outbox_events` を直接読む。Prood の DB の内部形式に依存し、Prood の境界を越える。

### D-I2　ワーカーの実行レーン

- **推奨：** `prood-worker.mjs` を1つの NodeHost のまま、`businessOnly` を外して `all` レーンにする。Phase 8 の業務 run と I1a の run を同じ台帳で実行する。
- **確認すること：** `businessOnly` を外すと、スケジュールを arm し tick する（`#prepareScheduleTimer`・`#schedules`）。I1a の参照 workflow はスケジュールを使わないが、既存の `prood-business.test.mjs` と `business-effects.test.mjs` が同じ結果になることを I1a-01b で確かめる。
- **退けた案：** I1a 用に2つ目の NodeHost と台帳を立てる。組織ごとの台帳が2つになり、運用 UI と復旧の対象が分かれる。

### D-I3　適用コマンドの呼び方

- **推奨：** Draflow に、ホストの業務コマンドを呼ぶ汎用の port とノードを足す。設計は ADR-C（ADR 0004）で決める。要点は次のとおり。
  - port は `execute`（コマンドの実行）と `result`（保存した結果の照会）を持つ。Prood の `executeOperation`・`cancelOperation`・`getCommandResult` に対応する。
  - `commandId` は、`operationId`・コマンドの種類・承認 step から決定的に導く。run ID は含めない。本番 redrive や再起動で別の run になっても、同じ論理操作は同じ `commandId` で再送され、Prood が保存した結果を返す（企画書第10章）。
  - 結果が不明なら新しい `commandId` で再送せず、`result` で照合する。H1a の作成要求（ADR 0003 §5）と同じ性質である。
  - 結果のうち `stale_subject` と `forbidden` は終端の失敗として分岐する。`stale_version` は、版を求めない委任主体の入口（[第6節](#6-prood-との契約)の4）を使うので起きない。届いた場合も終端の失敗とし、`commandId` を変えて再送しない。
- **退けた案：**
  - `prood-worker.mjs` の中に Prood 専用のノードを書く。適合試験キットとテスト用ホストで検証できず、次のホストで作り直しになる。
  - Code ノードから Prood を呼ぶ。冪等性と結果不明の照合を Workflow の作者に任せることになる。

### D-I4　適用コマンドを実行する主体

`executeOperation` の `actor` は Prood のユーザー ID で、Prood がその現在の権限を検証する。Draflow は利用者を認証しないので、誰の名前で適用するかは Prood が決める。

- **推奨：** Phase 8 の自動化ルールの `delegate` と同じく、申請時に Prood が固定した委任主体（申請者）とする。Prood は申請記録からこの主体を解決し、Draflow は申請の `operationId` だけを渡す。
- **理由：** Draflow が actor を指定する形にすると、Workflow の定義やイベントの改ざんで別人の名前を使える。企画書第9.3節の「Draflow がホストへ要求する申請作成・適用コマンドは、ホストのサービス主体・委任の契約（Phase 8.2）に従う」に合わせる。

### D-I5　失敗時の表示

企画書第13.2節は、「承認済みだが期限未更新」と「期限更新済みだが外部カレンダー未反映」を表示できることを求める。

- **推奨：**
  - 前者は Prood の申請状態（Approved のまま Applied でない）から Prood が表示する。Draflow からの情報は要らない。
  - 後者は、Draflow がカレンダーへの反映を終えた後に、Prood の別のコマンド（元の `operationId` を参照し、別の `commandId`）で反映済みを記録する。Prood はタスク画面にこれを表示する。期限の更新を再 commit しない（企画書 v0.2 第13.2節の手順5と同じ扱い）。
  - Draflow の Workflow の状態一般（承認待ち・外部反映待ちなど）を Prood に配送する仕組みは、I1a では作らない。必要なら I1b で判断する。
- **代替案：** 後者を Draflow の運用 UI の run 状態だけで示す。Prood 側の作業は減るが、利用者は Prood で未反映に気付けない。
- **確定（2026-12-04、PO）：** 推奨案で確定した。企画書第11.2節の「Workflow の状態を Prood に表示するための情報は Prood へ配送する」は、この推奨で満たすとみなす。

### D-I6　申請・回答の画面と HTTP

Prood の報告では、期限変更の申請・承認の回答・適用コマンドの HTTP API と Web UI は未実装である。企画書第11.2節は、I1a の申請・回答画面を Prood の受信箱・タスク画面としている。

- **推奨：** Draflow と Prood の結線（I1a-01・03）は、インプロセスの呼出しで先に進める。Prood には、申請と回答の HTTP API と画面（U-01）を並行して依頼する。適用コマンドは Draflow がインプロセスで呼ぶので、HTTP にしない。
- **完了の条件：** I1a の完了判定には U-01 を含める。結線の試験は画面の完成を待たない。
- **確定（2026-12-04、PO）：** 推奨案で確定した。U-01 を I1a の完了条件に含め、I1b には送らない。

## 4. 参照 workflow

`examples/` ではなく、縦断試験の fixture（`apps/server/test/fixtures/i1a/`）に置く。Rule 定義は企画書第6.3節の `due-change.long-delay-route` revision 1 をそのまま使う。

```text
Event(dueChange.requested)
  → Rule Evaluate(due-change.long-delay-route@1, input: delayDays)
      ├─ Matched     → Approval(step: manager, policy: due-change.project-admin)
      ├─ Not matched → Approval(step: manager, policy: due-change.task-requester)
      └─ error       → 処理エラーで停止（invalid を通常経路に流さない）
  Approval の出力
      ├─ approved → Host command(apply) ─┬─ applied → 通知 mock → カレンダー mock → Host command(反映済みの記録)
      │                                  └─ stale_subject / forbidden など → 通知 mock（不成立）
      └─ rejected / expired / canceled → Host command(close, reason: 決定の結果) → 通知 mock（結果ごと）
```

- 2つの承認ノードは同じ run の中で排他的に通るので、「1 run に未解決の wait は1つ」（ADR 0003）に反しない。
- 承認の終端と operation の終了は別である。キットの `business.close-by-decision` のとおり、却下・期限切れの後も operation は open のまま残り、`cancelOperation`（`reason` は `rejected`・`expired`）で閉じる。通知の前にこれを呼び、申請・承認・operation の状態をそろえる（I-01）。
  - `commandId` は D-I3 と同じく `operationId` と結果から導くので、再送しても保存した結果が返る。
  - `canceled` は、申請者の取下げ（`withdrawn`）で operation が既に閉じている場合がある。Prood とテスト用ホストは、既に閉じた operation に `{ status: 'canceled', replayed: true }` を返す。Draflow はこれを成功として扱う（[ADR 0004](adr/0004-modes-commands-lifecycle.md) §2）。
- 方針の承認者は合成ユーザーとし、Prood の `upsertPolicy` で fixture として登録する。
- 承認の各分岐の後で成功用の処理に進まないこと（手順7）を、各結果の試験で確かめる。

## 4.1 状態機械（I1a-02）

企画書第8章の S1a を、`@draflow/rules` の subpath `@draflow/rules/state` に置く。独立パッケージは作らない（I1b で判断）。純粋関数だけで、ホストの確定（認可、guard の再検証、版の照合、outbox）は Prood が持つ。

**定義（`draflow.state`、`schemaVersion` 1、`semanticsVersion` `flat/1`）。**
- `states` は配列で、ID の重複を検出できる。`terminal` は省略時 false。
- `initial` は1つで、終端であってはならない。
- `transitions` は `from`・`event`・`to` と、任意の `guard`（Rule の `id` と `revision`）を持つ。
- 同じ `(from, event)` の遷移は1件に限る。期限変更申請の「Approved → apply → Applied／Stale」も、`apply` と `markStale` の2つの event に分けた。
- guard は Rule の `matched` だけを許可とし、`notMatched` は不成立、`invalid` は判定不能とする。Rule の出力は見ない。

| 検証 | 結果 |
| --- | --- |
| ID の重複、参照先のない状態、終端からの遷移、終端の初期状態、曖昧な遷移、状態が0個 | `invalid_definition`（`duplicate_id`・`unknown_state`・`transition_from_terminal`・`initial_terminal`・`ambiguous_transition`・`no_states`） |
| guard の Rule が渡されていない、使われていない、同じ revision が2つある | `missing_guard`・`unused_guard`・`duplicate_guard` |
| guard の Rule 自体の不正 | Rule の検証結果に、`guards` での位置（`guard`）を付けて返す。使われない遷移の guard も検証する |
| 状態数・遷移数・定義サイズの上限（256・1024・64 KiB） | `limit_exceeded`。ホストが `stateLimits` で設定し、定義からは変えられない。遷移数の上限より多い guard は、1件も読まずに `too_many_guards` で拒否する |
| 初期状態から届かない状態 | 警告（`unreachable_state`）。guard を無視した静的な到達性で、エラーにしない |
| 循環、明示的な自己遷移 | 許容 |

**`planTransition(resolved, snapshot, event, options)`。**
- `resolved` は `{ definition, contentDigest, guards }` で、`guards` は遷移が参照する Rule を、ホストが参照どおりの revision で解決した `ResolvedRuleDefinition` の配列である。取得はしない。
- 定義と全 guard を検証し、`snapshot`（`state`・`recordVersion`・`facts`）と `event`（`type`）を検証してから、遷移を1件探す。
- guard には、`facts` のうちその Rule の入力スキーマにある field だけを渡す。1つの snapshot で、スキーマの違う guard を扱える。
- 結果は次の3つである。
  - `planned`：`from`・`to`・`event`・`expectedRecordVersion`（= `snapshot.recordVersion`）と、定義・遷移・guard の評価の証跡。
  - `notAllowed`：`noTransition` か `guardNotMatched`。業務更新を起こさない（S-04）。
  - `invalid`：入力の誤りは `{ snapshot, event }` を指す。guard の入力の誤りは `guard` と field を持つ。
- `planned` は更新案で、認可や書込みの成功ではない。Prood は確定するトランザクションの中で、権限・guard・版・関連行を検証し直す（企画書第8.2節）。

**期限変更申請の定義**は `packages/rules/test/fixtures/due-change-state.json` に置いた。第13.2節の6遷移（取消は2つの元状態から出る）と、2つの guard（`due-change.apply-guard`・`due-change.stale-guard`）を持つ。guard が読む `dueOnUnchanged`・`contentVersionMatches` は、Prood が現在のデータから作る事実である。

**配布物。** `size` は `@draflow/rules/state` を単独でバンドルして計る（Rule の評価器を含めて 7.33 KB gzip、予算はその20%増しの 8.8 KB）。`package:check` は、tarball から入れた `@draflow/rules` で subpath を import して計画できることを確かめる。ブラウザと Node が同じ結果を返すことは、`rules-equivalence.spec.mjs` で確かめる。

## 5. Issue の分け方

企画書第13.3節の I1a-01〜03 を、PR の単位に分ける。番号の枝番は Draflow 側の便宜で、企画書の ID とは I1a-01〜03 で対応する。

**Prood の進み具合に Draflow の作業を依存させない（2026-12-04 決定）。** Draflow が Prood に求めることは、適合試験キット（`packages/host-conformance`）の契約と case として Draflow 側で先に定める。テスト用ホストがその契約を実装し、Draflow の結線・縦断試験・障害試験はテスト用ホストに対して完了させる。Prood には同じ試験を後から流す。H1a で、テスト用ホストに対して Draflow 担当の項目を先に完了させ、Prood との完了判定を I1a に回したのと同じやり方である。

- 末尾が `T` の Issue はテスト用ホストに対して進め、Prood を待たない。
- 末尾が `P` の Issue は、Prood が対応する契約を実装してから、同じ試験を Prood に対して流す。Prood の adapter は対応付けだけの薄いものにする。
- キットの case は、ホストが対応していない機能（capability）を求めるとき失敗ではなく `skipped` になる（`kit.ts` の `unsupported`）。このため、Prood が未実装でもキットと縦断試験を配れる。

| Issue | 内容 | 担当 | 依存 | 完了条件 |
| --- | --- | --- | --- | --- |
| I1a-00 | ADR 0004（ADR-C） | Draflow | なし | 完了（#83） |
| I1a-01b | ホスト業務コマンドの port とノード、run を越える副作用キー、port による取消で operation を閉じる case | Draflow | I1a-00 | 完了（#84〜#86） |
| I1a-02 | S1a：`planTransition` と定義検証、Rule guard | Draflow | なし | 完了（#88） |
| I1a-03（復元） | 復元後の副作用の印付け（ADR 0004 §7） | Draflow | I1a-00 | 完了（#87） |
| I1a-04 | キットへの契約の追加（[第6節](#6-prood-との契約)の1〜5）と、テスト用ホストでの実装 | Draflow | I1a-01b | 完了（#90） |
| I1a-01c-T | ホストの adapter（承認 port、コマンド port、配送）を受け取るワーカーの構成と、参照 workflow。D-I2 の実行レーン | Draflow | I1a-04 | 完了（#91）。`WorkflowWorker`（`apps/server/src/workflow-worker.ts`）と、参照 workflow・テスト用ホストの adapter（`apps/server/test/fixtures/i1a/due-change.mjs`） |
| I1a-01d-T | 縦断試験（I-01、Draflow からの取消を含む）を、ホストを引数に取る形で書く | Draflow | I1a-01c-T | 完了（#92）。`apps/server/test/i1a.test.mjs`。ホストは `harness.mjs` の driver で渡す |
| I1a-03-T | 障害境界と redrive（I-02・I-03・X-04・X-05・X-07・X-10）を、同じ形で書く | Draflow | I1a-01d-T | 完了（#93）。`apps/server/test/i1a-faults.test.mjs` |
| I1a-01a | Prood：第6節の契約の実装 | Prood | I1a-04 のキット | 完了（Prood `b3bcc5e`）。キット `559c9b2` の case が Prood で `skipped` なしで通る |
| I1a-01c-P | `prood-worker.mjs` を、I1a-01c-T の構成に Prood の adapter を渡す形にする | Draflow | I1a-01a・01c-T | 完了（Prood `90d5162`）。既存の Prood 業務試験が同じ結果。`apps/server/test/prood-worker.test.mjs` で、`prood-worker.mjs` のプロセスが Prood の `createDraflowHostAdapter` の上で、参照 workflow を申請からカレンダーの反映の記録まで進める（SQLite と PostgreSQL） |
| I1a-01d-P・03-P | I1a-01d-T・03-T の試験を Prood に対して流し、CI の Prood 固定コミットを上げる | Draflow（試験）、Prood（必要な修正） | I1a-01c-P | 完了（Prood `90d5162`）。同じ試験が Prood で、SQLite と PostgreSQL の両方で `skipped` なしで通る |
| U-01 | Prood：申請・回答の HTTP API と画面（D-I6）。仕様は [i1a-u01.md](i1a-u01.md) | Prood | I1a-01a | 完了（Prood `90d5162`）。`prood-u01.spec.mjs` が SQLite と PostgreSQL で `skipped` なしで通る。申請と回答を Prood の HTTP API と画面から行える。「承認済みだが期限未更新」と「期限更新済みだが外部カレンダー未反映」を Prood のタスク画面に表示する（D-I5） |
| I1a-05 | キットの配布を .tgz + `pnpm.overrides` に移す（[第6節](#キットの受け渡し)） | Draflow、Prood | I1a の完了 | 完了（Draflow #97、Prood `4e3c0ce`）。キット 0.2.0 は実行時の依存を持たず、Prood は tarball をローカルパッチ0件で取り込んだ |

### 完了の定義

- **Draflow の I1a 完了：** 末尾が `T` の Issue と I1a-04 が終わり、受入表のすべての項目がテスト用ホストで、SQLite と PostgreSQL の両方で通る。
- **I1a の完了：** 末尾が `P` の Issue が終わり、同じ試験が Prood で `skipped` なしで通る。H-A の両方担当の項目、X-09、P-01 を Prood で閉じる。U-01 も終わっている（D-I6）。
- 待つしかないものは、Prood 固有の挙動の確認だけである。Draflow の作業は止めない。

### テスト用ホストを甘くしない

テスト用ホストだけで通る試験にしないため、次を守る。

- 成功の経路だけでなく、lease 切れ、重複配送、逆順、確定済みの結果の返却、`stale_subject`、取消との競合をキットの case にする。Prood は同じ case で検証される。
- テスト用ホストは合成データだけの最小実装に留め、業務の参照実装にしない（企画書第4.2節）。Prood の実装方法（テーブル、ロック）を規定しない。
- 縦断試験は、ホストの内部を読まず、キットの `ConformanceHost` と adapter を通して観測する。

## 6. Prood との契約

I1a-04 で、次をキットの契約と case として定めた（1〜7）。Prood は、キットの追加 case に合格することをもって I1a-01a の完了とする。型は I1a-04（#90）で確定した形である。8 はキットの外の、ワーカーの起動の約束である。1〜8 と U-01 の仕様は、Prood（Antigravity）が変更なしで合意した（2026-12-04）。

| # | 契約 | キットでの形 | 主な case |
| --- | --- | --- | --- |
| 1 | **配送キュー（D-I1）。** `dueChange.requested` と `approval.decision.committed` を、outbox と同じトランザクションで積む。Phase 8 と同じ claim・lease・confirm で取り出す。読み直しても `eventId` は変えない | capability `workflowDelivery`：`claim({ tenantId, leaseToken, leaseMs })` が配送を1件返し、`confirm({ tenantId, deliveryId, leaseToken, receipt })` が真偽を返す。配送は `deliveryId`・`eventId`・`eventType`・`attempt`・`payload` を持つ | 業務の確定と同時に積まれ、`beforeCommit` の障害では積まれない。lease 切れで同じ `eventId` が再配送される。lease を失った confirm は効かない。confirm の再送は同じ結果 |
| 2 | **`delayDays`。** `dueChange.requested` の payload に、プロジェクトのタイムゾーンで換算した整数で入れる | 起動の配送の `payload` に `operationId`・`subjectContentVersion`・`delayDays` を含める | `delayDays` が安全な整数で、申請の期限と申請時の期限の差に一致する |
| 3 | **委任主体での適用（D-I4）。** Draflow は `actor` を渡さない。Prood が申請記録から固定した主体で、`executeOperation` と `cancelOperation` を実行する | capability `commands`：`commands(tenantId)` が `HostCommandPort`（`@draflow/host-command`）を返す。コマンドの種類は `apply`・`close`・`record` | 主体を渡さずに適用できる。申請者の権限が失われていれば `forbidden` |
| 4 | **`expectedRecordVersion` を求めない。** 適用で照合するのは内容版とタスクの現在の `dueOn` で、期限以外の更新で `recordVersion` が進んだだけなら適用する | `apply` の入力に版を含めない | 別の項目の編集の後でも適用できる。期限の手動変更の後は `stale_subject` で拒否し、業務も成功用の outbox も変えない |
| 5 | **反映済みの記録（D-I5）。** 外部カレンダーへの反映の結果を、元の `operationId` を参照する別のコマンドで記録する。期限を再 commit しない | `record` の入力は反映先・結果・外部のキー。観測に `reflections(tenantId, operationId)` を足す | 記録しても `recordVersion` と `subjectContentVersion` が変わらない。同じ `commandId` の再送は保存した結果を返す。適用前の operation には記録できない |
| 6 | **画面と HTTP（D-I6）。** 申請・回答の HTTP API と画面を U-01 として作る。I1a の完了条件に含める | キットの対象外 | — |
| 7 | **port による取消で operation を閉じる。** | I1a-01b で追加済み（`business.port-cancel-closes`） | 追加済み |
| 8 | **ワーカーへの adapter の受け渡し（I1a-01c-P）。** `@prood/application` が `createDraflowHostAdapter(deps, workspaceId)` を export する。`deps` は `createWorkUseCases` と同じもの | 戻り値は `{ approvals, commands, delivery, resolveRule? }`。`approvals` は `ApprovalPort`、`commands` は 3 の `HostCommandPort`、`delivery` は 1 の `claim`・`confirm` から `tenantId` を除いた形、`resolveRule` は Rule Evaluate ノードの `resolve`（Prood が公開したルールの版を返す）。すべて `workspaceId` に固定する | キットの対象外。`prood-worker.mjs` は、この export があれば `WorkflowWorker` で動き、なければ業務 run だけを動かす |

**前倒しした Draflow 側の作業：** Prood の I1a-01a を待たずに、次を用意した。I1a-01a の後は、動かして `skipped` が消えることを確かめるだけでよい。

- `prood-worker.mjs` は、8 の export があれば `WorkflowWorker` で動く（I1a-01c-P）。workflow は `DRAFLOW_WORKFLOW_ID`（既定 `due-change`）と `DRAFLOW_TRIGGER_NODE_ID`（既定 `request`）で指定する。
- Rule Evaluate ノードは、`resolveRule` があるときだけ `prood-worker.mjs` が読み込んで登録する（2026-12-04 確定）。`packages/rule-node/test/boundary.test.ts` は、この1ファイルだけを例外にする。`apps/server` は依存として宣言せず、ほかの `src` からの import も引き続き禁じる。読み込むには、ワークスペース全体をインストールした checkout が要る（R1b-03 の「registry に1行足す」想定のとおり）。
- I1a-01d-T・03-T の試験に Prood の driver を足した（I1a-01d-P・03-P）。Prood の `tests/contracts/prood-conformance-host.ts` を開き、`workflowDelivery` と `commands` がなければ理由を付けて `skipped` にする。CI の `prood-integration` でも流す。固定コミットを上げれば Prood で走る。

**Prood が公開したルール（2026-12-05）：** `resolveRule` が返す `due-change.long-delay-route` は revision `1`、`contentDigest` は `sha256:8aa31896db19581f8a8743f283375031bfe96d3476adaec7e4f30b9a735fe257` である。Prood の上で動かす参照 workflow の `route` ノードは、この digest を固定する。テスト用ホストの `due-change.mjs` の digest（`sha256:due-change-long-delay-route-1`）はテスト用ホストだけの値である。

7 の詳細は [ADR 0004](adr/0004-modes-commands-lifecycle.md) §4 のとおりである。`ApprovalPort` と `ApprovalDecision` の型は変えない。Prood の `allowedStepIds` の既定（`["manager"]`）のままで足りる。

**退けた案（4 について）：** `stale_version` を受けた Draflow が現在の版を取得して再送する。キットの業務更新契約では、`stale_version` の結果も保存され、版が command の fingerprint に入る（`test-host.ts`、`business.stale-version`）。D-I3 の固定した `commandId` で版を変えて再送すると `conflict` になり、通すには新しい `commandId` が要る。そうすると、結果不明の再送で同じ `commandId` を使うという D-I3 の前提と、確定した拒否の後だけ別の ID を許す規則を両立させなければならない。

### キットの受け渡し

- **I1a の間：** 現行のソースの vendoring を続ける。Prood の `packages/vendor/draflow-host-conformance` に写し、差分を `UPSTREAM.json` に記録する（P1 と同じ）。I1a の間はキットの契約が頻繁に変わるので、配布の形を変えるより安い。
- **I1a の後（I1a-05）：** キットの契約の型を、ほかのパッケージに依存しない形にする。今 Prood が複製している `@draflow/human-task` の型（`src/human-task-approval.ts`）を不要にする。そのうえで、Prood が TimelineKit・Nobita で採っている「ローカルパッチ0件の .tgz + `pnpm.overrides`」の方式に移す。

**I1a-05 の Draflow 側（キット 0.2.0）：**

- 承認の契約の型（`ApprovalWaitRequest`・`ApprovalCreateRequest`・`ApprovalResult`・`ApprovalDecision`・`ApprovalPort`）を、キットの `src/approval.ts` に置いた。キットの入口から export する。`@draflow/human-task` への依存はなくなり、キットは実行時の依存を持たない。
- 型が離れないよう、`packages/host-conformance/test/types.test.ts` で照合する。承認の型は `@draflow/human-task` と双方向に代入できること。コマンドの型は、`@draflow/host-command` の port がキットの port として使えることと、項目名と結果の `status` が同じことを確かめる（キットの値の型は `unknown` で、Draflow の JSON 型より緩い。これは I1a-04 からの形である）。どちらかを変えると `pnpm typecheck` が失敗する。
- `pnpm package:check` がキットを単独で pack する。実行時の依存がないこと、空のプロジェクトにキットだけが入ること、Node の型なしで型検査が通ること、入れた tarball から全 case がテスト用ホストに合格することを確かめる。`pnpm package:check --out <dir>` で tarball を残し、sha256 を表示する。
- キットは引き続き npm に公開しない（`private: true`）。`private` は公開を止めるだけで、pack はできる。

**I1a-05 の Prood 側（完了、Prood #43・`4e3c0ce`）：**

1. `packages/vendor/draflow-host-conformance`（ソースの写し）を消す。
2. Draflow が渡す `draflow-host-conformance-0.2.0.tgz` を `packages/vendor/` に置き、TimelineKit と同じ形の `draflow-host-conformance-UPSTREAM.json`（コミット、PR、sha256、pack に使った Node と pnpm、`localPatches: []`）を足す。
3. ルートの `package.json` の `@draflow/host-conformance` を `file:./packages/vendor/draflow-host-conformance-0.2.0.tgz` にし、`pnpm.overrides` にも同じ指定を足す。
4. Prood のキットの試験を SQLite と PostgreSQL で流し、コミット SHA を連絡する。Draflow は CI の固定コミットを上げ、I1a の試験と U-01 が `skipped` なしで通ることを確かめて I1a-05 を閉じる。

Prood の `packages/vendor/draflow-host-conformance-0.2.0.tgz` は、Draflow `ba05b49` で `pnpm package:check --out` が作るものとバイト単位で同じである（sha256 `24e11c5c93ff77d725cb59c88358c7f82ebc488c985ac47884a7f458234217dd`）。`draflow-host-conformance-UPSTREAM.json` の `localPatches` は空である。Prood のキットの試験は SQLite と PostgreSQL で 61 件すべて通り、Draflow の I1a の試験、ワーカーの試験、U-01 も、Prood `4e3c0ce` の上で両方のデータベースで `skipped` なしで通る（2026-12-05）。キットの契約を変えるときは、版を上げて tarball を作り直し、Prood が同じ手順で差し替える。

## 7. 受入の対応

| ID | 内容 | 確かめる Issue |
| --- | --- | --- |
| I-01 | 正常・却下・期限切れ・取消が一つの業務履歴として追跡でき、承認・申請状態・タスクの期限が対応する | I1a-01d-T、01d-P |
| I-02 | 申請後の手動の期限変更は `stale_subject` で拒否して Stale にする。応答喪失・停止・redrive から同じ操作を正しく完了する | I1a-03-T、03-P |
| I-03 | 期限の更新後のカレンダー mock への反映と再送で、期限を再 commit せず、反映を二重に送らない。未反映を表示できる。カレンダーへの反映が成功し、反映済みの記録コマンドが失敗した後に、別の run で復旧しても、mock が受け取るキーは1つだけである | I1a-03-T、03-P |
| I-01（Draflow からの取消） | 承認待ちの run を運用者が取り消すと、承認申請と operation が両方閉じる。成功用・不成立用の分岐はどちらも通らない | I1a-01d-T、01d-P |
| H-A02・05・08・10・13 | 両方担当の項目を Prood で完了する | I1a-01d-P・03-P |
| X-04・X-05 | 業務更新直後の停止で outbox が残り後で配送される。イベントの重複・逆順・自己トリガーを consumer の規則で処理する | I1a-04（キット）、I1a-03-T、03-P |
| X-07 | 履歴・simulation・部分実行・redrive が企画書第10章のモード別契約を満たす | I1a-00（契約）、I1a-03-T、03-P |
| X-09 | 適合試験キットを Prood に適用する | I1a-01a（I1a-04 の追加分） |
| X-10 | Draflow の operator・admin が resume・redrive で承認を成立させられない | I1a-03-T、03-P（H1a の試験を Prood の上で再実行） |
| S-01・S-04 | 状態機械の定義検証と、guard 未一致で業務更新を起こさないこと（純粋関数分） | I1a-02（完了） |
| P-01 | SQLite と PostgreSQL で同じ結果 | I1a-01d-T・03-T、01d-P・03-P |
| U-01 | 申請・回答の画面と、未適用・未反映の表示 | U-01（Prood）。I1a の完了条件に含める（D-I6） |

拒否された要求で、業務レコード、承認の確定結果、成功用の outbox、外部 mock の副作用が変化しないことも、各試験で確かめる（企画書第14.2節の末尾）。

## 検証コマンド

```bash
pnpm typecheck
pnpm test
pnpm build
```

縦断試験と障害試験は、ホストを引数に取る1つの試験として書く。末尾が `T` の Issue ではテスト用ホストに対して、SQLite と PostgreSQL の両方で流す。

```bash
node --test apps/server/test/i1a.test.mjs
DRAFLOW_TEST_POSTGRES=postgres://… node --test apps/server/test/i1a.test.mjs
```

末尾が `P` の Issue では、CI の `prood-integration` と同じ手順で、Prood を固定コミットで checkout して同じ試験を流す。Prood が未実装の契約を求める case は `skipped` と表示され、I1a の完了の時点でだけ `skipped` を0件にする。

```bash
PROOD_CHECKOUT=../Prood node --test --test-concurrency=1 apps/server/test/i1a.test.mjs
```

## 範囲外

- 再割当・委任・差し戻し（H2）
- Workflow の状態一般を Prood に配送する仕組み（D-I5 で I1b 以降に送る）
- `state` の独立パッケージ、State Designer、定義の移行支援（I1b で判断）
- Draflow の組込みタスクストア（H1x）

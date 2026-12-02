# H1b 計画　複数人承認

対象は Draflow main `99ef70e`（H1a-05 のマージ後）。機能拡張企画書 v0.3 の H1b（第7.1節、第7.4節、第13.1節、H-B01）を実装単位に分解する。

H1b の到達点は次のとおり。

- 一つの承認申請（task）の中で、固定した複数の承認者が回答し、ALL または ANY で集約して終端を一度だけ確定する。
- 重複した承認者、最後の回答の競合、未回答者の失効、期限、取消が、企画書第7.4節の集約表どおりに処理される。
- Draflow が受け取る決定イベントと、それによる分岐・再開は H1a と変わらない。

**担当の分け方。** H-B01 の担当はホストである。集約・割当・回答はホストの承認記録の責務（第7.0節、PO 決定 D1）で、Draflow は回答を受け取らない。Draflow 側の作業は次の2つに限る。

- 適合試験キットに H-B01 の契約を加え、テスト用ホストで通す。
- 承認者が複数でも、NodeHost の待機・照会・取消・redrive が H1a のまま正しく動くことを、端から端までの試験で確かめる。

Prood での完了判定は、Prood がこのキットに合格することで行う。H1b の範囲は企画書のとおり一つの task の中の ALL/ANY に限り、独立した複数の承認ノードを同時に待つ構造は H1a と同じく拒否する。

## PO 決定事項（2026-12-02）

| 論点 | 決定 | 退けた案 |
| --- | --- | --- |
| 集約方式（ALL/ANY）と承認者集合を固定する場所 | ホストのポリシー（`policyId` と `policyRevision`）が決める。Draflow の承認 port・承認ノード・binding は H1a のまま変えない。企画書第7.5節の「必要な承認はホストの信頼できるポリシーで決め、workflow の自己申告を根拠にしない」に従う | 承認ノードの設定で ALL/ANY を指定し、作成要求に含める。port の型と ADR 0003 の改訂が要り、workflow の定義で承認の強さを変えられることになる |
| 解決した承認者集合に申請者が含まれる場合 | 作成エラーとする（H1a の自己承認拒否と同じ）。業務上必要な例外はホストの明示ポリシーだけで認める | 申請者を集合から除いて作成する。ALL の意味が黙って変わり、第7.4節の「人数を減らさない」とも揃わない |

## H1a からの差分

H1a の成果物に対して、H1b が何をそのまま使い、何を足すかを示す。

| 対象 | H1a の現状 | H1b での扱い | 分類 |
| --- | --- | --- | --- |
| 承認 port（`@draflow/human-task`） | `create`・`query`・`cancel`。作成要求は `policyId`・`policyRevision` を持ち、承認者も方式も持たない | 変えない。方式と承認者集合はポリシーの中身である | 既存で充足 |
| 承認ノードと binding（ADR 0003） | 一つの承認ノードの実行は一申請・一 item。binding は申請 ID・operation・step・occurrence・ポリシーを持つ | 変えない。ADR 0003 の改訂も要らない | 既存で充足 |
| 決定イベントと `ApprovalDecision` | 終端の確定と同時にホストが1件出す。結果は4種類 | 変えない。途中の回答では決定イベントを出さない（ホストの契約として適合試験で確かめる） | 既存で充足 |
| 照会（`query`）と照会期限 | 照会期限に `pending` が返れば、次の照会期限まで待つ | 変えない。途中まで回答がある申請も `pending` である。端から端までの試験で確かめる | 既存で充足 |
| run の取消と `cancel` | 取消 intent を保存し、ホストに申請の取消を求める | 変えない。途中の回答はホストの記録に残り、承認の分岐には進まない | 既存で充足 |
| 適合試験の `create-refusals` | `pairPolicy`（承認者2人）の作成を拒否することを H1a の契約として確かめる | 複数人承認に対応しないホスト（H1a 水準）でだけ実行する。対応するホストでは H-B01 の試験を実行する | 小さな拡張 |
| 適合試験の `AnswerOutcome` | `accepted` は回答が task を終端にしたことを表す | 回答を受理したが task がまだ `pending` の場合を表す `recorded` を足す | 小さな拡張 |
| 適合試験の `Receipt` | `decisions` は回答者と回答。期限切れと取消では空 | 固定した割当（`assignees`）と集約方式（`mode`）を足す。期限切れ・取消でも、それまでに受理した回答を `decisions` に残す（第7.3節「受理済み回答は不変」） | 小さな拡張 |
| 適合試験の `Scene` | 承認者は `approver` の1人。`policy`・`emptyPolicy`・`pairPolicy`・`selfPolicy` | 2人目の承認者と、ALL・ANY・重複・申請者を含む集合のポリシーを足す | 小さな拡張 |
| 割当の固定の観測 | 手段がない | 承認者集合の元（ロールやグループの構成員）を作成後に変える操作を、`ConformanceHost` に足す。作成済みの task の割当が変わらないことを確かめる（第7.6節） | 新規 |
| テスト用ホスト | 承認者が2人以上のポリシーを `multiple_approvers` で拒否する | ALL・ANY の集約、割当ごとの一回答、失効した承認者の扱いを実装する | 新規 |

## 適合試験の契約の変更（案）

`packages/host-conformance/src/contract.ts` に次を足す。名前は H1b-01 で確定する。

```ts
interface ConformanceHost {
  // 複数人承認に対応するホストだけが持つ。無いホストは H1a 水準として扱う。
  readonly multiApproval?: {
    /** ポリシーが承認者を解決する元（ロール・グループ）を、作成済みの申請と無関係に変える。 */
    setApprovers(tenantId: string, policyId: string, users: string[]): Promise<void>;
  };
}

interface Scene {
  secondApprover: string;
  allPolicy: PolicyRef;       // [approver, secondApprover] の ALL
  anyPolicy: PolicyRef;       // [approver, secondApprover] の ANY
  duplicatePolicy: PolicyRef; // [approver, secondApprover, approver] の ALL。正規化で2人になる
  groupSelfPolicy: PolicyRef; // [approver, requester] の ANY。作成エラー
}

type AnswerOutcome =
  | { status: 'accepted'; result: ApprovalResult; replayed: boolean }
  | { status: 'recorded'; replayed: boolean } // 受理した。task はまだ pending
  | ...;

interface Receipt {
  mode: 'single' | 'all' | 'any';
  assignees: string[]; // 作成時に固定し、正規化した集合
}
```

`multiApproval` を持たないホストでは、H-B01 の試験は `skipped` になり、`create-refusals` の「承認者2人の拒否」を実行する。持つホストでは逆になる。fault injection と同じ扱いで、どちらの結果も `runConformance` が case ごとに報告する。

## H-B01 の試験（案）

企画書第7.4節の集約表を、次の case にする。どの case も、途中の回答で決定イベントが出ないことと、終端で決定イベントが1件だけ出ることを確かめる。

| case | 確かめること |
| --- | --- |
| `approval.all-approve` | ALL で1人目の承認は `recorded`、2人目の承認で `approved`。receipt の `decisions` に2件、`assignees` に2人 |
| `approval.all-reject` | ALL で1人目の承認の後、2人目の却下で `rejected`。1人目の却下だけでも即 `rejected`。以後の回答は `closed` |
| `approval.any-approve` | ANY で1人目の承認で `approved`。2人目の回答は `closed` |
| `approval.any-reject` | ANY で1人目の却下は `recorded`。全員の却下で `rejected`。1人目の却下の後、2人目の承認で `approved` |
| `approval.duplicate-approvers` | 重複した承認者は1人に正規化される。同じ人が2回答えても集約は進まず、2回目は `conflict` |
| `approval.multi-self` | 申請者を含む集合は作成エラー（PO 決定）。H1b-01 で `create-refusals` に入れた |
| `approval.assignment-fixed` | 作成後に `setApprovers` で集合の元を変えても、割当は変わらない。新しく加わった人は回答できず、外れた人は回答できる。同じキーの再作成は既存の申請を返す |
| `approval.lapsed-approver` | 未回答者を `revoke` しても人数は減らない。ALL は `pending` のまま期限で `expired`、ANY は残る有効者の承認で `approved`。失効した人の回答は拒否される |
| `approval.answer-before-lapse` | 回答の後に回答者を `revoke` しても、受理済みの回答は残り、集約に数える |
| `approval.last-answer-race` | ALL の最後の2回答を同時に送ると、終端は1回で、両方の回答が残る。ANY の承認と却下を同時に送ると、順序によらず `approved` になる。ALL の承認と却下を同時に送ると、順序によらず `rejected` になる |
| `approval.last-answer-expiry` | 期限の到来と最後の回答が重なると、`now >= dueAt` なら期限切れを優先する。途中の回答は receipt の `decisions` に残る |
| `approval.partial-cancel` | 途中まで回答がある申請の task 取消・port の取消で `canceled`。途中の回答は残る |
| `approval.multi-answer-faults` | 途中の回答の commit 前後で止めても、回答の重複や決定イベントの重複がない（fault injection が要る） |

あわせて、欠陥のあるホストを kit が見つける試験を足す。途中の回答で決定イベントを出すホスト、失効者の分だけ人数を減らすホスト、作成後に割当を入れ替えるホストを、それぞれ失敗にする。

## Issue 分割

1 issue = 1 delta とする。H1b-01 から順に進める。

| ID | 変更 | 主なファイル | 受入の中心 |
| --- | --- | --- | --- |
| H1b-00 | 本計画 | `docs/h1b-plan.md` | PO 決定と issue 分割がレビューで合意される |
| H1b-01 | 適合試験の契約とテスト用ホストの集約 | `packages/host-conformance/src/{contract.ts,test-host.ts,approval-cases.ts}` | 上の契約の変更を入れ、テスト用ホストが ALL・ANY を集約する。H1a の28件はそのまま通る。`create-refusals` は `multiApproval` の有無で分かれる |
| H1b-02 | H-B01 の適合試験 | `packages/host-conformance/src/approval-cases.ts`（または `multi-cases.ts`）、`test/kit.test.ts` | 上の表の case をテスト用ホストで通す。欠陥のあるホストの試験を足す。H-B01 の網羅を kit の試験で検査する |
| H1b-03 | Draflow での端から端までの試験 | `apps/server/test/approval-conformance.test.mjs` | SQLite と PostgreSQL で、ALL・ANY の申請に対して次を確かめる。途中の回答では run が `waiting` のまま。照会期限の照会は `pending` を返し、run は再開しない。最後の回答で一度だけ再開する。途中で run を取り消すと申請は `canceled` になり、承認の分岐に進まない。承認後の redrive は作成も照会も呼ばない。`src` の変更が要れば、この issue で直す |

### 各 Issue の補足

- **H1b-01**　次の内容で実施した。
  - **契約の名前。** 案のとおり、`multiApproval.setApprovers`、`Scene` の `secondApprover`・`allPolicy`・`anyPolicy`・`duplicatePolicy`・`groupSelfPolicy`、`AnswerOutcome` の `recorded`、`Receipt` の `mode`（`single`・`all`・`any`）と `assignees` とした。H1a の `pairPolicy` は `allPolicy` と同じ役割になるので外した。`ConformanceCase.needs` に `multiApproval` を足し、無いホストでは case を `skipped` にする。
  - **テスト用ホスト。** `Task` は単数の承認者に代えて、作成時に正規化した `assignees`、ポリシーの `mode`、受理した回答の列を持つ。回答の保存・集約・終端の確定は1つの `commit` で行う。期限切れと取消でも、それまでの回答を receipt の `decisions` に残す。`createTestHost({ multiApproval: false })` は H1a 水準のホストで、承認者が2人以上のポリシーを `multiple_approvers` で拒否し、`multiApproval` を持たない。
  - **作成の拒否。** 正規化した集合に申請者が含まれれば `self_approval`、失効した利用者が含まれれば `no_valid_approver` で拒否する。
  - **回答の結果。** 同じ割当の2回目の回答は、task が終端でも `pending` でも `conflict` とする。他の割当の回答が既に終端を決めていれば `closed` とする。同じ request key の再送は、保存した結果（`accepted` または `recorded`）を `replayed: true` で返す。
  - **既存の case。** `create-refusals` は、申請者を含む集合の拒否をどちらの水準でも確かめ（H-A03 を加えた）、承認者2人の拒否は `multiApproval` の無いホストでだけ確かめる。`approve` の receipt の比較に `mode` と `assignees` を加えた。
  - **試験。** kit の試験に、H1a 水準のテスト用ホストで全 case が通ること（複数人承認の case は `skipped`）と、テスト用ホストの集約（ALL・ANY の承認と却下、重複の正規化、割当の固定、期限切れで途中の回答が残ること、申請者を含む集合の拒否）を足した。H-B01 の case そのものは H1b-02 で足す。
- **H1b-02**　次の内容で実施した。
  - **case。** `packages/host-conformance/src/multi-approval-cases.ts` に12件を置き、`conformanceCases` の承認記録の case の後に並べた。すべて `needs: ['multiApproval']` を持ち、`multi-answer-faults` は `faults` も要る。表の `approval.multi-self` は独立させず、H1b-01 で `create-refusals` に入れた「申請者を含む集合の拒否」で確かめる。
  - **観測の仕方。** `pending` の間は、照会が `pending`、その申請の決定イベントが0件、receipt が無いことを確かめる。`assignees` は順序を契約にしないので、並べ替えて比べる。`decisions` は受理した順とする。
  - **失効。** 既存の `revoke` で表す。`answer` は回答時に本人のアカウント有効性を確かめ直す（第7.4節）。
  - **同時の回答。** `Promise.all` で送る。H1a の `concurrent-answers` と同じく、どちらの順序でも結果が集約表を満たすことを確かめる。ALL の承認と却下は `rejected`、ANY の承認と却下は `approved` になる。
  - **欠陥のあるホスト。** kit の試験に4件を足した。ALL を最初の承認で終える（ANY と同じ集約）、途中の回答で決定イベントを出す、失効者を人数から外す、作成済みの申請が承認者の元の変更に従う。それぞれ該当する case が失敗する。kit の網羅の試験に H-B01 を加えた。
- **H1b-03**　次の内容で実施した。
  - **試験。** `apps/server/test/approval-conformance.test.mjs` に5件を足した。ワークフローのポリシーを場面から選べるようにし、テスト用ホストの `allPolicy`・`anyPolicy` で次を確かめる。
    - ALL で1人目の承認の後、決定イベントは出ない。照会期限の照会は `pending` を返し、`queryAt` が次の間隔に進み、run は `waiting` のまま分岐に進まない。2人目の承認で一度だけ再開し、再配送は重複として何も再開しない。
    - 集約の結果どおりの分岐に進む。ALL の承認と却下は Rejected、ANY の却下と承認は Approved、ANY の全員の却下は Rejected。
    - ALL で未回答者が失効しても run は待ち続け、ホストの期限切れで Expired に進む。
    - 途中まで回答がある run を取り消すと、ホストの申請は `canceled` になり、受理済みの回答は receipt に残る。run は分岐に進まない。
    - ANY の承認の後の redrive は、作成も照会も呼ばず、同じ申請を使って Approved に進む。
  - **NodeHost。** 変更は要らなかった。決定イベントの形、照会の結果、取消の結果が H1a と同じだからである。
  - **実行。** SQLite と PostgreSQL 16 で通した。CI の shared-ledger は、この試験を既に PostgreSQL で実行している。

## H1 受入条件との対応

| ID | 担当 | H1b で確かめること | Issue |
| --- | --- | --- | --- |
| H-B01 | ホスト | ALL/ANY、重複承認者、最後の回答競合、未回答者失効を集約表どおりに処理する。テスト用ホストで通し、Prood での完了判定はキットの実行で行う | H1b-01、H1b-02 |
| H-A02 | 両方 | 複数 item と、独立した複数の承認ノードの同時待機は、H1b でも拒否する。H1a の試験がそのまま通る | H1b-03 |
| H-A03 | ホスト | 申請者を含む集合の拒否、割当外の回答の拒否 | H1b-02 |
| H-A05 | 両方 | 途中の回答の障害境界から、重複回答・重複イベントなしで回復する | H1b-02、H1b-03 |
| H-A06 | ホスト | 割当ごとの一回答、最後の回答と期限の同時到達 | H1b-02 |
| H-A13 | 両方 | 途中の回答の間に照会期限が来ても、最終結果どおりに一度だけ再開する | H1b-03 |

## 検証コマンド

```bash
pnpm typecheck
pnpm test
pnpm build
pnpm size
pnpm package:check
```

H1b-03 は、共有台帳の試験を CI と同じ手順で PostgreSQL に対しても実行する。

## 互換性への影響

- **Draflow の公開 API と台帳。** 変わらない。`@draflow/human-task` の型、承認ノード、binding 表、PostgreSQL の version はそのままである。
- **適合試験キット（private）。** `ConformanceHost`・`Scene`・`AnswerOutcome`・`Receipt` に項目が増える。`multiApproval` を持たないホストは、H1a と同じ case を同じ結果で実行できる。I1a で Prood が実装する `ConformanceHost` は、H1a 水準で始め、複数人承認に対応した時点で `multiApproval` を足せばよい。

## H1b でやらないこと

- 独立した複数の承認ノードの同時待機、子 run による並列承認
- 回答の変更・取り消し（H1 では一つの割当に一回答で変更不可）
- 再割当・委任・差し戻し（H2）
- 定足数（N 人中 M 人）や重み付けなど、ALL・ANY 以外の集約
- 承認者の解決規則そのもの（ロール・組織階層の扱いはホストの責務）
- Prood 側の実装（P1）と Prood への接続（I1a）

## 未決事項

- **Prood で決める部分。** ポリシーの中での方式の持ち方、受信箱での途中経過の表示、`setApprovers` に当たる Prood の操作は、Prood の PR 20 の設計と合わせて決める。キットが要求するのは観測できる振る舞いだけである。
- **ANY で全員が失効した場合。** 企画書どおり自動却下せず、期限または取消で終える。ホストが早く取消を促す通知を出すかは、ホストの運用に任せる。

# Prood R2-P2 対応ブリーフ　公開の入口と R2 の締め

Draflow の R2-P2 の完了を受けて、Prood 側で行う作業を Prood リポジトリの開発担当に委託するための文書である。R2-P1 で作った公開の処理を、動いている Prood から使えるようにし、R2 の結果を Prood の記録に残す。

- **基準の版。** Draflow main `8d8c733`（R2-P2、#116 のマージ後）、Prood main `1a90f32`（#48）、[ADR 0005](adr/0005-decision-tables-publication.md)、[R2 計画](rules-r2-plan.md)、[R2-P1 依頼書](r2-p1-handoff.md)。
- **読む人。** Prood の実装担当（エージェントを含む）と、委託する PO。最後の「指示文」は、そのまま渡せる形にした。
- **PO の決定（2026-12-05）。** D-R2-5：定義は Prood が保存し、公開する。D-R2-6：R2 では画面を作らない。D-R2-4：既存2ルールは今の digest のまま使う。

## 1. R2-P2 で確かめたこと

- **CI の固定。** Draflow の CI の `prood-integration` は Prood `1a90f32` を固定し、R2 の縦断試験（`apps/server/test/r2.test.mjs`）を SQLite と PostgreSQL の両方で流している。
- **結果。** Prood の上で、決定表の公開、4つの承認経路への振り分け、保存テストの不合格による公開の停止、revision 1 で待っている run が revision 2 の公開と再起動のあとも revision 1 で進むこと、の3件が `skipped` なしで通る。I1a・I1b の縦断と障害の試験、ワーカーの試験、U-01・U-02 の画面の試験も、SQLite と PostgreSQL の両方で通る。
- **Draflow 側で直したこと。** R2-P1 で `createDraflowHostAdapter(...).resolveRule` が Promise を返すようになったため、Draflow の試験（`prood-worker.test.mjs`）が結果を `await` するように直した。Draflow のワーカーはもともと Promise を受け付けるので、本体は変えていない。この変更は Prood の報告に書かれていなかった（第4節）。

## 2. 残っていること

R2-P1 の公開の処理は、`createRulePublicationUseCases`（`publishRuleDefinition`・`resolveRule`・`listRevisions`）と、キットのホスト（`tests/contracts/prood-conformance-host.ts`）からしか呼べない。`apps/server` には公開や一覧の route がない。

そのため、動いている Prood ではワークスペースの管理者が規則や決定表を公開できない。Workflow が新しく固定できる revision もない。R2-P1 の依頼書は、公開の入口の形を Prood に任せ、R2-P1 には含めなかった（依頼書の第7節・第8節）。本書で、その入口を頼む。

## 3. 作業範囲

### 3.1　公開の API（headless）

`apps/server` に、ワークスペースの規則と決定表を公開・参照する API を足す。画面は作らない（D-R2-6）。形（path・HTTP の status・認証の方式）は Prood の既存の API に合わせて Prood が決める。次の3つを満たすこと。

| 操作 | 入力 | 結果 |
| --- | --- | --- |
| 公開 | `definition`（wrapper のない `draflow.rule` か `draflow.decisionTable`）、任意の `tests`（`draflow.ruleTests`） | `publishRuleDefinition` を通す。公開できたら `id`・`revision`・`contentDigest`。拒否なら `reasons` を、use case が返した並びのまま返す |
| revision の一覧 | `ruleId` | その ID の `revision`・`contentDigest`・`publishedBy`・`publishedAt` を revision の順に返す |
| revision の取得 | `ruleId`、`revision` | その revision の `definition` と `contentDigest`（保存テストを保存していれば、それも返してよい）。なければ「見つからない」 |

- **権限。** 公開は R2-P1 と同じく、無効化されていないワークスペースの `admin` だけに許す。権限の判定は use case の中で行い、route で判定を重ねて変えない。一覧と取得を誰に許すかは Prood が決める（ワークスペースのメンバーなど）。
- **「最新」で解決する API を作らない。** 一覧で一番大きい revision を見せるのはよい。しかし Workflow が固定する参照は、必ず `(ruleId, revision, contentDigest)` で指定する。`latest` を受け付けて定義を返す入口は作らない（ADR 0005、R1a からの責務）。
- **拒否の扱い。** 拒否は失敗の応答として返し、何も保存しない。HTTP の status は Prood が決める。たとえば `forbidden` は 403、`revision_conflict`・`already_published`・`revision_not_newer` は 409、`invalid_definition`・`invalid_tests`・`tests_failed` は 422 が考えられる。どの場合も `reasons` を本文に入れる。
- **大きさの上限。** 本文の大きさに上限を置く。定義の行数や条件の数の上限は `checkPublication` が検証する（`maxRows` など）。
- **監査。** 公開は R2-P1 の outbox の記録（`rule.definition.published`）に残る。Prood の監査ログの画面や API に出すかは Prood が決める。

### 3.2　既存の2ルール（D-R2-4）

- **一覧と取得。** `due-change.long-delay-route@1` と `agent-change.route@1` は、どのワークスペースでも revision 1 として解決できる（R2-P1）。新しい一覧と取得の API でも、この2つを revision 1 として返すことを推奨する。返さない場合は、その理由を Prood の文書に書く。
- **digest の注記。** この2つの digest は算出規約より前の `JSON.stringify` によるもので、規約の digest と一致しない。そのことを、コード（`draflow-adapter.ts` の定数）と Prood の文書の両方に明記する。今のコメントは「legacy built-in」とだけ書いている。一覧に、規約外の digest であることを示す項目を足してもよい。

### 3.3　Prood の記録

Prood の文書（Draflow との境界を書いた ADR など、置き場所は Prood が決める）に、次を記録する。

- Draflow R2 の結果：キット 0.4.0、`@draflow/rules` 0.1.0、公開の流れ（`checkPublication`、直列化、変えない・消さない）、Draflow の CI が固定した Prood のコミット。
- D-R2-4 の扱い（3.2）。
- 公開の API の形と権限。

## 4. Draflow との境界の変更の知らせ方

Draflow の CI は Prood の固定コミットを checkout し、次を直接 import している。

- `packages/application/dist/index.js` の `createDraflowHostAdapter`・`createWorkflowApprovalUseCases`・`createWorkUseCases`・`createSystemIdGenerator`・`deliverNext`
- `apps/server/dist/index.js` の `selectDatabaseClient`・`createApp`・`createNodeAppListener`・`mountWebShellAssets` と、`packages/persistence/postgres/dist/index.js`
- `tests/contracts/prood-conformance-host.ts` の `openProodConformanceHost`
- U-01・U-02 の画面の試験が開く `tests/contracts/prood-u01-app.ts` の `openProodU01App`
- 画面の試験が開くページとその表示：`/automation/review`（ルールの試し）と、`/projects/:projectId/automation` から開く統合 Automation Studio（ルールの試験・公開・実行履歴・Keep / Undo・停止）。ボタンやラベルの文言で操作するので、ルートの廃止・移動と文言の変更も含む（H2-P2 で追記。Prood #54 で単独のエディタのルートが統合 Studio への転送になったことは、知らせのないまま Draflow の試験を壊した）

これらの名前・引数・戻り値の形を変えるときは、PR の本文に「Draflow への影響」として書く。R2-P1 の `resolveRule` のように、同期の戻り値を Promise に変える変更もこれに含む。Draflow の試験を壊す変更は、実装の前に知らせる。

## 5. 合格の基準

- **公開の API の試験。** Prood の契約試験として、SQLite と PostgreSQL の両方で、少なくとも次を確かめる。
  - `admin` が決定表を公開すると、成功の応答に `contentDigest` が載る。その revision を `createDraflowHostAdapter(...).resolveRule` で同じ内容と digest で解決できる。
  - `admin` でない利用者、無効化された `admin`、別ワークスペースの利用者の公開は `forbidden` で拒否され、一覧に行が増えない。
  - 検証に通らない定義、保存テストの不合格、同じ revision の別の内容は、それぞれの `reasons` で拒否され、何も保存されない。
  - 一覧が revision の順に公開者と時刻を返す。取得が頼んだ revision だけを返し、ない revision と ID は「見つからない」になる。
  - 既存の2ルールの扱いが 3.2 のとおりである。
- **キット。** キット 0.4.0 の 66 件が、SQLite と PostgreSQL で `skipped` なしで通り続ける。
- **Draflow の縦断。** Prood のマージ後、Draflow は新しいコミットで `prood-integration` を流し、通れば CI の固定コミットを上げる。Prood の作業として求めるのは、第4節の知らせ方を守ることである。

## 6. やらないこと

- 管理画面と決定表の編集画面（D-R2-6。R1c で扱う）。
- 既存の2ルールを規約の digest で公開し直すこと（D-R2-4）。
- Prood の Workflow の固定参照を、新しく公開した revision に切り替えること。
- 公開した revision を消す機能（ADR 0005、企画書 6.3）。
- Draflow のコードとキットの契約の変更。必要だと分かった場合は、実装の前に Draflow に差分を提案する。

## 7. Prood で決める部分

- API の path・HTTP の status・認証の方式
- 一覧と取得を許す利用者
- 保存テストを取得の応答に含めるか
- 監査ログでの見せ方
- 記録を置く文書

## 8. 指示文（Prood の開発担当へ）

> Draflow の R2-P2 が完了しました（Draflow #116）。Draflow の CI は Prood `1a90f32` を固定し、R2 の縦断試験が Prood の上で SQLite と PostgreSQL の両方で通っています。これを受けて、Prood 側で次の対応をお願いします。
>
> - R2-P1 で作った公開の処理（`createRulePublicationUseCases`）を、`apps/server` の headless の API から使えるようにしてください。公開、revision の一覧、revision の取得の3つです。画面は作らないでください（PO 決定 D-R2-6）。
> - 公開は R2-P1 と同じく、無効化されていないワークスペースの `admin` だけに許してください。拒否の `reasons` は、use case が返した並びのまま返してください。`latest` で定義を返す入口は作らないでください。
> - 既存の `due-change.long-delay-route@1` と `agent-change.route@1` は、一覧と取得でも revision 1 として返してください（返さない場合は理由を文書に書いてください）。digest が規約より前の `JSON.stringify` によるものであることを、コードと文書に明記してください（PO 決定 D-R2-4）。
> - Draflow R2 の結果、公開の流れ、API の形と権限を、Prood の文書に記録してください。
> - 今後、Draflow の CI が import している Prood の入口（`docs/r2-p2-prood-handoff.md` の第4節の一覧）の形を変えるときは、PR の本文に「Draflow への影響」として書いてください。R2-P1 の `resolveRule` が Promise になった変更もこれに当たります。
> - 合格の基準は、公開の API の契約試験が SQLite と PostgreSQL の両方で通ること、キット 0.4.0 の 66 件が `skipped` なしで通り続けることです。
> - 要件の詳細・合格の基準・やらないことは、Draflow の `docs/r2-p2-prood-handoff.md` を参照してください。Draflow のコードとキットの契約は変更しないでください。
> - PR で、API の形（path・status・権限）、試験の結果、Draflow への影響の有無を報告してください。

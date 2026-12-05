# Prood R2-P1 委託ブリーフ　ルール定義の保存と公開

R2（Rules Management）のうち Prood 側の R2-P1 を、Prood リポジトリの開発担当に委託するための文書である。Draflow 側の成果（R2-00〜R2-08）から、Prood が実装する範囲、合格の基準、取り込むものをまとめる。

- **基準の版。** Draflow main（本書を足した PR のマージ後）、Prood main `5b9908a`、[ADR 0005](adr/0005-decision-tables-publication.md)、[R2 計画](rules-r2-plan.md)。
- **読む人。** Prood の実装担当（エージェントを含む）と、委託する PO。最後の「指示文」は、そのまま渡せる形にした。
- **PO の決定（2026-12-05）。** D-R2-4：公開済みの revision は保存した digest のまま使う。D-R2-5：定義はホスト（Prood）が保存し、公開する。D-R2-6：R2 では画面を作らない。

## 1. 目的と完了条件

R2-P1 の目的は、Prood を規則（`draflow.rule`）と決定表（`draflow.decisionTable`）の正本にすることである。Prood が revision を保存して公開し、Draflow の Rule Evaluate ノードは、Prood から固定した revision だけを解決する。業務記録・承認記録と同じく、業務の定義も Prood が正本を持つ（PO 決定 D1）。

| Issue | 内容 | 完了条件 |
| --- | --- | --- |
| R2-P1 | ルール定義の保存と公開。`resolveRule` を定数から保存先の参照に置き換える | キット 0.4.0 の `rule-publication` の 5 case に、SQLite と PostgreSQL の両方で `skipped` なしで合格する。既存の case（0.3.0 までの 61 件）も引き続き合格する。新しく公開する revision の digest は規約どおり（`checkPublication` が算出したもの）。既存の2ルールは D-R2-4 のとおり、今の digest のまま解決できる |

R2-P1 のマージ後、Draflow は R2-P2 で Prood の固定コミットを上げ、R2 の縦断試験（`apps/server/test/r2.test.mjs`）を Prood の上で `skipped` なしで通す。

## 2. 今の Prood（`5b9908a`）

- **ルールは定数。** `packages/application/src/draflow-adapter.ts` の `PUBLISHED_PROOD_RULES` に `due-change.long-delay-route@1` と `agent-change.route@1` がある。`resolveProodPublishedRule` は、どのワークスペースにも同じ定数を返す。
- **adapter はワークスペースごと。** `createDraflowHostAdapter(deps, workspaceId)` が `approvals`・`commands`・`delivery`・`resolveRule` を返し、Prood のワーカーはワークスペースごとに Rule Evaluate ノードを作る。
- **キット。** `packages/vendor/draflow-host-conformance-0.3.0.tgz`（ローカルパッチ0件）。`@draflow/rules` には依存していない。

## 3. 作業範囲

### 3.1　保存

- **ワークスペースごとに持つ。** 定義は `(workspaceId, ruleId, revision)` で一意にする。別のワークスペースからは解決できない。
- **保存する項目。** 定義の文書（wrapper のない JSON）、`contentDigest`、公開者、公開時刻（Prood の権威時刻）。保存テストを revision と一緒に保存するかは Prood が決める。
- **公開後は変えない。** 更新も削除もしない。同じ `(workspaceId, ruleId, revision)` に違う内容を書かない。DB の一意制約で守ることを推奨する。
- **JSON の型。** PostgreSQL の `jsonb` はキーの順序を変えるが、問題ない。digest は保存した値を使い、読み出した JSON から算出し直さないためである。内容の比較も `checkPublication` が正規形の JSON で行う。

### 3.2　公開の use case

入力は `workspaceId`・`actor`・`definition`（wrapper のない文書）・`tests`（任意の保存テスト、`draflow.ruleTests`）である。

1. **権限。** `actor` がそのワークスペースで公開してよい利用者かを確かめる。誰に許すかは Prood が決める（ワークスペースの管理者など）。許されなければ `forbidden` で拒否し、何も保存しない。
2. **検証。** 同じ `ruleId` の最新の revision を `previous` にして、`@draflow/rules/manage` の `checkPublication({ candidate: definition, previous, tests })` を実行する。`previous` は保存した wrapper（`{ definition, contentDigest, dependencies: [] }`）の形で渡す。初めての ID なら `previous` を渡さない。
3. **保存。** 結果が `publishable: true` のときだけ、`definition` を結果の `contentDigest` とともに保存する。`false` なら、結果の `reasons` をそのまま返して拒否する。
4. **直列化。** 同じ `ruleId` の公開は直列にする。2つの候補が同じ revision を同時に公開しようとしたら、一方だけを保存し、もう一方は `revision_conflict` で拒否する。一意制約に当たったら、最新の revision を読み直して手順2からやり直せば、正しい理由が返る。
5. **監査。** 公開者と時刻を記録する。Prood の通常の監査ログにも残すことを推奨する。

`checkPublication` の理由は次のとおりで、空のときだけ公開してよい（ADR 0005 の5）。

| 理由 | 意味 |
| --- | --- |
| `invalid_definition` | 規則か決定表として検証に通らない |
| `id_mismatch` | `previous` と `id` が違う（ID で `previous` を引けば起きない） |
| `already_published` | `previous` と同じ revision で、内容も同じ |
| `revision_conflict` | `previous` と同じ revision で、内容が違う |
| `revision_not_newer` | `revision` が `previous` より小さい |
| `invalid_tests` | 保存テストが検証に通らないか、別の定義を対象にしている |
| `tests_failed` | 保存テストの case が不合格 |

### 3.3　解決（`resolveRule`）

- **その revision だけ。** `resolveRule({ id, revision })` は、adapter のワークスペースに保存した、その `(ruleId, revision)` だけを返す。なければ `undefined`。別の revision や最新の revision に置き換えない（R1a からの責務）。
- **形。** `{ definition, contentDigest, dependencies: [] }`。Rule Evaluate ノードは `definition.schema` で規則と決定表を使い分ける（R2-06）。呼び出しごとに複写を返す。
- **既存の2ルール（D-R2-4）。** `due-change.long-delay-route@1` と `agent-change.route@1` は、今の内容と今の digest のまま解決できるようにする。digest は算出規約より前の `JSON.stringify` によるもので、規約の digest とは一致しないことを記録に注記する。
  - どのワークスペースでも、この2つを公開済みの revision 1 として扱う。保存先に移行で入れても、定数を読む経路を残してもよい。
  - どちらの場合も、この ID の revision 2 を公開するときは、revision 1 を `previous` として `checkPublication` に渡す。内容の比較は正規形の JSON で行うので、規約外の digest でも正しく判定される。

### 3.4　キットのホスト

`tests/contracts/prood-conformance-host.ts` に `rulePublication` を足す。キットは Prood の保存先に直接触らず、次の呼び出しだけを使う。

| メソッド | Prood での役割 |
| --- | --- |
| `prepare(scene)` | scene のワークスペースに、公開してよい利用者を1人用意し、その ID を返す。scene のほかの利用者（申請者・承認者・メンバー）は公開できないままにする |
| `publish({ tenantId, actor, definition, tests? })` | 3.2 の use case を通す。結果は `{ status: 'published', id, revision, contentDigest }` か `{ status: 'refused', reasons }` |
| `resolve({ tenantId, id, revision })` | 3.3 の解決と同じ経路で返す |
| `revisions({ tenantId, id })` | その ID の各 revision の `{ revision, contentDigest, publishedBy, publishedAt }` を revision の順に返す |

## 4. 合格の基準：キット 0.4.0 の `rule-publication`

| case | 確かめること |
| --- | --- |
| `rule-publication.publish-resolve` | 決定表と規則を公開すると、同じ内容と規約の digest で解決できる。別のワークスペースからは解決できない。解決の結果を変えても保存した内容は変わらない。公開者と時刻が記録される |
| `rule-publication.immutable` | 同じ revision の別の内容（`revision_conflict`）、同じ内容（`already_published`）、小さい revision（`revision_not_newer`）を拒否する。同じ revision への同時の公開は1つだけが保存される |
| `rule-publication.exact` | 頼んだ revision だけを返す。ない revision（0・負・小数・大きな値）と ID は `undefined` |
| `rule-publication.retained` | 新しい revision の公開、400日の経過、`runExpiry` のあとも、revision 1 が同じ内容と記録で解決できる |
| `rule-publication.checked` | 公開者でない利用者、別ワークスペースの利用者、存在しない利用者は `{ status: 'refused', reasons: ['forbidden'] }`。検証に通らない定義、保存テストの誤り・不合格では何も保存しない。保存テストは候補に対して実行される |

キットの試験は、Prood の CI で今と同じく `conformanceCases` を case ごとに新しいホストで実行する。`rulePublication` がないホストでは、この 5 件は `skipped` になる。

## 5. 取り込むもの

I1a-05 と同じ手順で、`packages/vendor/` に tarball を置き、パッケージごとの `UPSTREAM.json`（今の `draflow-host-conformance-UPSTREAM.json` と、新しく `draflow-rules-UPSTREAM.json`）に記録し、`pnpm.overrides` で差し替える。ローカルパッチは0件にする。

| パッケージ | tarball | バイト | sha256 | 用途 |
| --- | --- | --- | --- | --- |
| `@draflow/host-conformance` 0.4.0 | `draflow-host-conformance-0.4.0.tgz` | 96,668 | `35e5e9e044a17145fd29986aa0daf25b2eeed72f3e1c8dff9cd7051b9e0dba17` | 試験（devDependency） |
| `@draflow/rules` 0.1.0 | `draflow-rules-0.1.0.tgz` | 90,637 | `fae6124341abd1ca5128f8284aa05439e2b5bef67e3f8797c4cb06bbdd1cc427` | 公開の use case の `checkPublication`（実行時の依存） |

- **作り方。** Draflow main で `pnpm package:check --out <dir>` を実行すると、上の2つを含む tarball ができる（Node 22.23.0、pnpm 10.34.9）。同じソースからは同じバイト列になる。
  - 本書の PR で、pack するときに依存の並びを固定した（`.pnpmfile.cjs`）。それまでは `workspace:` の置き換えの順で `package.json` の並びが変わり、tarball のバイト列が実行ごとに変わることがあった。
- **`@draflow/rules`。** 実行時の依存はない。npm には公開していないので、版の番号ではなく sha256 で識別する。Prood が使うのは `@draflow/rules/manage` の `checkPublication`（必要なら `computeContentDigest`）と、型（`ResolvedRuleDefinition`・`ResolvedDecisionTable`）である。`checkPublication` は WebCrypto（`crypto.subtle`）を使うので、Node 20 以降で動かす。
- **キット 0.4.0 で変わったこと。** 能力 `rulePublication` と、その case 5 件が加わった。0.3.0 までの case と契約の型は変わっていない。キットは引き続き実行時の依存を持たない。digest はキットの中の規約の写し（`canonicalDigest`）で確かめる。

## 6. 実装上の注意

- **digest を自分で算出しない。** 保存する digest は `checkPublication` が返した `contentDigest` を使う。キットの定義はキーを正規形の順に並べていないので、`JSON.stringify` の結果をハッシュすると不合格になる。
- **理由はそのまま返す。** 拒否の `reasons` は `checkPublication` が返したものを、並びも変えずに返す。`forbidden` のときは `['forbidden']` だけを返す。
- **拒否では何も保存しない。** 拒否のあと `revisions` に行が増えていないこと、`resolve` が `undefined` であることを、キットが確かめる。
- **時間と sweep で消さない。** 期限の sweep（`runExpiry`）や保持期間の処理で、公開した revision を消さない。将来 revision を消す機能を作るなら、実行中の run・タスク・業務記録・監査期間が参照していないことを確かめてからにする（企画書 6.3）。
- **認可に digest を使わない。** digest は内容を識別するだけで、権限の根拠にはしない（企画書 6.3）。

## 7. R2-P1 でやらないこと

- 管理画面（D-R2-6）。公開の操作をどの画面や API に置くかは Prood が決める。R2-P1 で要るのは use case とキットのホストである。
- 既存の2ルールを規約の digest で公開し直すこと（D-R2-4 で採らなかった案 B）。
- Workflow の固定参照を新しい revision に上げること。
- Draflow のコードの変更。キットの契約の変更が必要だと分かった場合は、実装の前に Draflow に差分を提案する。

## 8. Prood で決める部分

- 公開してよい利用者（役割）と、その管理
- 保存テストを保存するか、どこに置くか
- 公開の API や画面の形
- 既存の2ルールの持ち方（移行で保存先に入れるか、定数を読む経路を残すか）
- 監査ログの形

決めた結果、キットの `RulePublication` の型を変える必要が出たら、実装を進める前に Draflow と合意する。

## 9. 指示文（Prood の開発担当へ）

> Prood で R2-P1（ルール定義の保存と公開）を実装してください。目的は、Prood を規則と決定表の正本にすることです。Draflow の Rule Evaluate ノードは、Prood が公開した revision だけを解決します。
>
> - 規則（`draflow.rule`）と決定表（`draflow.decisionTable`）を、ワークスペースごとに `(ruleId, revision)` で保存してください。公開した revision は変えず、消さないでください。
> - 公開の use case では、同じ ID の最新の revision を `previous` にして `@draflow/rules/manage` の `checkPublication` を実行し、`publishable` のときだけ、その `contentDigest` で保存してください。同じ ID の公開は直列にしてください。公開者と時刻を記録してください。
> - `resolveRule` を定数から保存先の参照に置き換えてください。頼まれた revision だけを返し、最新の revision に置き換えないでください。既存の `due-change.long-delay-route@1` と `agent-change.route@1` は、今の内容と digest のまま解決できるようにしてください（PO 決定 D-R2-4）。
> - 合格の基準は、Draflow の適合試験キット 0.4.0 の `rule-publication` の 5 case と、既存の case すべてです。SQLite と PostgreSQL の両方で、`skipped` なしで通してください。
> - キット 0.4.0 と `@draflow/rules` の tarball を、I1a-05 と同じ手順でローカルパッチ0件で取り込んでください。sha256 は Draflow の `docs/r2-p1-handoff.md` の第5節にあります。
> - 要件・キットのメソッドと Prood での役割・注意点は、Draflow の `docs/r2-p1-handoff.md` を参照してください。
> - Draflow のコードは変更しないでください。契約の変更が必要だと判断したら、実装の前に理由と差分を報告してください。
> - PR で、通った case の ID と、`skipped` の case とその理由、取り込んだ tarball の sha256 を報告してください。

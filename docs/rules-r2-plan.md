# Rules R2 計画　Rules Management

対象は Draflow main `2a2b610`（I1b-05 のマージ後）と Prood `5b9908a`（CI の `prood-integration` の固定コミット）。機能拡張企画書 v0.3 の R2（第13.1節「決定表FIRST/UNIQUE、公開管理、差分、保存テスト」、第6.3節、第6.5節、受入ケース R-10）を実装単位に分解する。

R2 の到達点は次のとおり。

- **決定表：** FIRST または UNIQUE の決定表を、R1a と同じ純粋評価器の意味論（`strict/1`）で評価できる。一致・既定値・未一致・競合・評価エラーの区別が結果の形で明示される（R-10）。
- **digest の規約：** 公開時に定義本体から算出する digest の規約を固定する。Draflow は参照実装と test vector を配る。評価器は今までどおり digest を算出も検査もしない（企画書 6.2、R-12）。
- **公開管理：** 不変 revision の公開に要るもの（公開前の検証、digest、前の revision との差分、保存テストの実行）を headless API として揃える。ホストは自分のストアと画面からこれを使う。
- **既存への影響なし：** `draflow.rule` の `strict/1` の挙動、`@draflow/rules` の root のサイズ予算（6.3 KB）、Rule Evaluate ノードの既存の契約は変わらない（P-02）。

**担当の分け方は I1a・I1b と同じである。**
- **Prood：** 定義の保存と公開を持つ（PO 決定 D1 と企画書 6.3「初期はホストのJSON配置でよく」の延長）。
- **Draflow：** 決定表の AST と評価器、digest の規約、差分、保存テスト、公開前の検証、キットの公開契約、テスト用ホストでの縦断試験を受け持つ。
- **進め方：** Prood に求めることは、キットの契約と case として Draflow 側で先に定め、テスト用ホストで完了させる。その後、同じ試験を Prood に流す（I1a 計画の第5節）。

## 1. 着手時点の確認（2026-12-05）

| 対象 | 状態 |
| --- | --- |
| `@draflow/rules` | `RULES_BUILD` `0.1.0`。`draflow.rule` の `schemaVersion: 1`、`semanticsVersion: 'strict/1'` だけを受ける。結果は `matched`・`notMatched`・`invalid` の3つ（`packages/rules/src/evaluate.ts`）。I1b の間、`packages/rules/src` に変更はない |
| subpath | `@draflow/rules/state`（I1a-02、D-B4 で subpath のまま）。root は 5.25 KB gzip（予算 6.3 KB）、`state` は予算 8.8 KB（`scripts/size-report.mjs`） |
| 上限 | `DEFAULT_RULE_LIMITS`：深さ 16、条件数 256、`in` 256、文字列 4096、入力 field 128、定義 64 KiB、入力 64 KiB、出力 16 KiB（`packages/rules/src/limits.ts`） |
| digest | 評価器は受け取った `contentDigest` を証跡に複写するだけ（R1a）。算出規約は決まっていない。テスト用ホストの digest は `sha256:agent-change-route-1` のような固定文字列である |
| Rule Evaluate ノード | `@draflow/rule-node`。`ruleId`・`revision`・`contentDigest` で固定参照し、Matched / Not matched の2出力に振り分ける。`invalid` はノードの失敗（`packages/rule-node/src/node.ts`） |
| キット | 0.3.0。ルールの解決・公開についての契約と case はない。ルールはワーカーの `resolveRule` で、ホストのアダプターから受け取る |
| Prood のルール | `due-change.long-delay-route@1` と `agent-change.route@1` を `packages/application/src/draflow-adapter.ts` に定数で持つ（`PUBLISHED_PROOD_RULES`）。保存・公開の仕組みはない。digest は試験で `"sha256:" + sha256(JSON.stringify(definition))` として確かめており、キーの順序に依存する |
| Prood の自動化ルール | Phase 8.4 の自動化ルール（`packages/application/src/automation.ts`）は Prood 独自の形式で、`draflow.rule` ではない。R1b-04 で、R1b では置き換えないと決めた |

## 2. 決めること

推奨案を先に書く。PO の判断が要った D-R2-4（既存 digest の移行）、D-R2-5（公開の持ち主）、D-R2-6（管理画面の置き場所）は、2026-12-05 にすべて推奨案で確定した。それ以外も推奨案で進める。決定は [ADR 0005](adr/0005-decision-tables-publication.md) に記録した（R2-00）。

### D-R2-1　決定表の文書の形

- **推奨（案 A）：** 別の文書 `draflow.decisionTable`（`schemaVersion: 1`）にする。
  - **共通部分：** `id`・`revision`・`semanticsVersion`・`title`・`description`・`metadata`・`inputSchema`・`outputSchema` は `draflow.rule` と同じ形と意味である。行の条件は `strict/1` の `Condition` をそのまま使う。ホストへの渡し方も同じ `{ definition, contentDigest, dependencies }` である。
  - **決定表に固有の部分：**

    ```json
    {
      "schema": "draflow.decisionTable",
      "schemaVersion": 1,
      "id": "due-change.approval-route",
      "revision": 1,
      "semanticsVersion": "strict/1",
      "hitPolicy": "first",
      "inputSchema": { "id": "...", "revision": 1, "fields": { "delayDays": { "type": "number", "integer": true, "required": true, "nullable": false } } },
      "outputSchema": { "id": "...", "revision": 1, "type": "object", "fields": { "approvalRoute": { "type": "string", "required": true, "nullable": false } } },
      "rows": [
        { "id": "long-delay", "when": { "all": [{ "field": "delayDays", "op": "gte", "value": 14 }] }, "then": { "approvalRoute": "workspaceAdmin" } },
        { "id": "short-delay", "when": { "all": [{ "field": "delayDays", "op": "gte", "value": 1 }] }, "then": { "approvalRoute": "projectLead" } }
      ],
      "default": { "then": { "approvalRoute": "none" } }
    }
    ```

  - **規則：**
    - `hitPolicy` は `first` か `unique` のどちらか。
    - `outputSchema` は必須。どの行の `then` も `default.then` も、公開前の検証で `outputSchema` に合うことを確かめる。
    - `rows` は1行以上。行の `id` は必須で、表の中で一意。trace・差分・保存テストは行を `id` で指す。
    - `default` は省略できる。省略は「既定値なし」を明示する（未一致は `notMatched` になる）。
- **理由：**
  - **schemaVersion の意味：** `schemaVersion` は同じ文書の構造の契約である（企画書 6.3）。決定表は別の種類の文書であって、`draflow.rule` の新しい版ではない。
  - **古い consumer の扱い：** `evaluateRule` に決定表を渡すと、今の検証で `not_a_rule` の `invalid` になる。黙って誤評価しない（R-09 の趣旨）。
- **案 B（不採用）：** `draflow.rule` の `schemaVersion: 2` で、`when`/`then` の代わりに `rows` を持てるようにする。`draflow.rule` の既存 consumer に、どちらの形でも読める実装を求めることになる。

### D-R2-2　決定表の結果

- **推奨：** 結果の状態は `RuleResult` と同じ3つ（`matched`・`notMatched`・`invalid`）のままにする。何に当たったかは `hit` で明示する。
  - **`matched`：** `hit` は `{ kind: 'row', id, index }`（当たった行）か `{ kind: 'default' }`（既定値）。`output` はその `then` の複写。
  - **`notMatched`：** どの行にも当たらず、`default` もない。`output` は持たない。
  - **`invalid`：** 定義・入力・上限の誤りは R1a と同じ。UNIQUE で2行以上に当たった場合も `invalid` にする。issue の code は新しい `conflict`、reason は `multiple_rows_matched` で、当たった行の `id` を全部持つ。入力値は持たない。
- **評価の順序：**
  - **FIRST：** `rows` を配列の順に評価し、最初に当たった行で止める。後ろの行は trace で `skipped` になる。
  - **UNIQUE：** 競合を見つけるため、全行を評価する（行をまたいだ短絡はしない）。行の中の `all`・`any` の短絡は R1a と同じである。
  - **行の中の `invalid`：** どちらの hitPolicy でも、そこで止めて表全体を `invalid` にする。後ろの行は `skipped` になる。
- **trace：** 行ごとに `{ row, result, conditions }` を持つ。`conditions` は R1a の `TraceEntry` で、path は表の中の JSON Pointer（`/rows/0/when/all/1` など）。
- **理由：**
  - **ノードとの互換：** 3状態のままにすれば、Rule Evaluate ノードの2出力と `invalid` の扱いをそのまま使える（D-R2-7）。
  - **R-10 の区別：** 既定値は `hit.kind`、未一致は `notMatched`、競合と評価エラーは `invalid` の code で区別できる。
  - **競合は誤り：** 企画書 6.5 は「UNIQUEでは複数一致を競合エラーとする」としている。どれか1行を選んで返すことはしない。

### D-R2-3　digest の算出規約

- **推奨：** `contentDigest = "sha256:" + 小文字16進(SHA-256(UTF-8(canonical(definition))))`。
  - **canonical：** RFC 8785（JCS）に合わせる。
    - オブジェクトのキーは UTF-16 のコード単位の順に並べる。
    - 空白は入れない。
    - 数値は ECMAScript の `Number.prototype.toString` の表記。
    - 文字列は JSON の最小限のエスケープ。
    - 定義は R1a の plain data の検査を先に通す。通らないもの（getter・循環・非有限数・危険なキー）は digest を出さずに拒否する。
  - **対象：** `definition` の文書全体（`title`・`description`・`metadata` を含む）。`dependencies` は含めない。依存先は自分の digest を持ち、参照の側で固定するためである。
  - **置き場所：** 新しい subpath `@draflow/rules/manage` の2つの関数。
    - `canonicalJson(definition): string`：同期。自分のハッシュ実装を使うホスト向け。
    - `computeContentDigest(definition): Promise<string>`：WebCrypto（`crypto.subtle.digest`）を使う。Node 20 以降とブラウザで同じ結果になる。
  - **検査の仕方：** test vector（`packages/rules/test/fixtures/digest-vectors.json`）を Node（vitest）と Chromium（Playwright）で計算し、一致を確かめる。キーの順序だけが違う定義が同じ digest になる vector と、値の違いで digest が変わる vector を含める。
- **理由：**
  - **評価器に入れない：** root と `table` の評価器に同期のハッシュを入れると、サイズ予算を壊す（企画書 6.2）。digest は公開時と、ホストが解決時に任意で検査するものとして、別の subpath に置く。
  - **キーの順序に依存しない：** Prood の今の算出（`JSON.stringify`）は、定数の書き方を変えただけで digest が変わる。保存先を変えたり DB の JSON 型を通したりすれば、キーの順序は保たれない。
  - **認可には使わない：** digest は参照の情報であって、認可の根拠にはしない（企画書 6.3）。本書の規約もこれを変えない。

### D-R2-4　既存 digest の移行（PO、2026-12-05 に推奨案で確定）

- **推奨（案 A）：** 公開済みの revision は、保存した digest のまま使う。新しい規約は、次に公開する revision から適用する。
  - **理由：** digest は revision とともに固定された参照である。Workflow の Rule Evaluate ノードは `contentDigest` を固定して持つ。算出し直すと、公開済みの Workflow と実行中の run の参照が一致しなくなり、ノードがエラーで止まる（R1b の固定参照）。
  - **影響：** Prood の `due-change.long-delay-route@1` と `agent-change.route@1` は今の digest のまま残る。規約に合わない digest であることは、R2-P1 で Prood の記録に注記する。
- **案 B：** 両ルールを、規約どおりの digest で revision 2 として公開し直し、Workflow の参照も revision 2 に上げる。規約がすべての revision でそろう代わりに、Workflow の公開と、実行中の run の扱い（旧 revision の保持）が必要になる。

### D-R2-5　公開の持ち主（PO、2026-12-05 に推奨案で確定）

- **推奨（案 A）：** ホスト（Prood）が定義を保存し、公開する。Draflow は headless の API とキットの契約を配る。
  - **Draflow が配るもの（`@draflow/rules/manage`）：**
    - `canonicalJson` と `computeContentDigest`（D-R2-3）
    - `diffDefinitions(before, after)`（D-R2-8）
    - `runSavedTests(resolved, tests, options)`（D-R2-9）
    - `checkPublication({ candidate, previous, tests })`：検証・digest・差分・保存テストをまとめて実行する。公開してよいか（`publishable`）、その理由の一覧、算出した digest を返す。保存はしない。
  - **ホストが持つもの：**
    - revision の保存。公開後は内容を変えない（同じ `id`・`revision` に違う内容を書かない）。
    - 公開の操作と、その権限・監査。
    - 実行中の run・タスク・業務記録・監査期間が参照する revision の保持（企画書 6.3）。
    - `resolveRule` が `latest` に解決しないこと（R1a からの責務）。
  - **キットの契約（kit 0.4.0）：** 上のホストの責務を case にする（R2-07）。
- **理由：**
  - **正本を1つにする：** 業務記録・承認記録と同じく、業務の定義もホストが正本を持つ（D1）。Draflow のサーバーに保存すると、Prood との同期と二重の正本が生じる。
  - **企画書 6.3 の延長：** 「初期はホストのJSON配置でよく、管理UIはR2」。保存先をホストに置いたまま、公開に要る部品を足す。
- **案 B：** Draflow のサーバー（`apps/server`）に定義のストアと管理 API を持たせ、ホストはそこから解決する。Draflow 単体でも公開管理が完結する代わりに、上の二重の正本を抱える。

### D-R2-6　管理画面の置き場所（PO、2026-12-05 に推奨案で確定）

- **推奨：** R2 は headless の API とキットの契約までとする。画面は扱わない。
  - **Draflow の画面：** revision の一覧、差分の表示、保存テストの実行と結果、決定表の編集は、R1c の `rule-designer`（Designer／Simulator、企画書 6.4）で作る。R1c は同じ validator・evaluator・`manage` の API を使う。
  - **Prood の画面：** 公開の操作をどの画面に置くかは Prood が決める。Draflow の計画の範囲外である。
- **理由：** 企画書は、編集と往復保存の受入（R-09）を R1c に置いている。R2 で画面を作ると、R1c の Designer と重複するか、先取りになる。headless の API が先にあれば、R1c と Prood の画面はどちらもその上に作れる。
- **案：** R2 で、差分と保存テストの結果だけを表示する最小の画面を demo に置く。R1c を待たずに確かめられる代わりに、R1c で作り直す可能性が高い。

### D-R2-7　Rule Evaluate ノードでの決定表

- **推奨：** R2 でノードに決定表を受けさせる。
  - **解決：** パラメーターは変えない（`ruleId`・`revision`・`contentDigest`）。解決した文書の `schema` で、`evaluateRule` と `evaluateDecisionTable` を使い分ける。
  - **出力：** 2出力のまま。`matched`（行か既定値）は Matched へ、`notMatched` は Not matched へ流す。`json.rule.hit` に当たったものを載せる。`invalid`（UNIQUE の競合を含む）はノードの失敗である。
  - **依存：** ノードは `@draflow/rules/table` を import する。ノード自身のコード（rules を外部にした値）の予算は、計測して見直す。
- **理由：** 承認経路の選択（企画書 13.2 の最初の用途）は、2つ以上の経路を持つと決定表の形になる。ノードが受けなければ、決定表を Workflow から使えない。

### D-R2-8　差分

- **推奨：** `diffDefinitions(before, after)` は、同じ `id` の2つの revision の違いを、意味の単位で並べて返す。
  - **単位：**
    - 決定表の行：`id` で対応を取り、追加・削除・移動（順序の変更）・条件の変更・出力の変更を分ける。FIRST では順序の変更が結果を変えうるので、移動を別の種類として示す。
    - `hitPolicy`・`default`・`semanticsVersion` の変更
    - `inputSchema`・`outputSchema` の field の追加・削除・型・必須・null 許可の変更
    - `title`・`description`・`metadata` の変更
    - `draflow.rule` は `when` の条件と `then` の変更
  - **形：** 各変更は種類と JSON Pointer の path を持ち、前後の値を持つ。定義の定数は機密値ではないので値を持ってよい。
  - **判定しないこと：** 互換性の判定（その変更で Workflow の入力の射影が壊れるか）はしない。`inputSchema` の変更は種類として示し、判断はホストと人に任せる。
  - **文書の種類が違う場合：** 決定表と `draflow.rule` の間は、文書全体の置き換えとして1件で返す。

### D-R2-9　保存テスト

- **推奨：** 保存テストは、定義とは別の文書 `draflow.ruleTests`（`schemaVersion: 1`）にする。

  ```json
  {
    "schema": "draflow.ruleTests",
    "schemaVersion": 1,
    "target": { "id": "due-change.approval-route" },
    "cases": [
      { "id": "two-weeks", "input": { "delayDays": 14 }, "expect": { "status": "matched", "hit": { "kind": "row", "id": "long-delay" }, "output": { "approvalRoute": "workspaceAdmin" } } },
      { "id": "no-delay", "input": { "delayDays": 0 }, "expect": { "status": "matched", "hit": { "kind": "default" } } },
      { "id": "negative", "input": { "delayDays": -1.5 }, "expect": { "status": "invalid", "issueCode": "invalid_input" } }
    ]
  }
  ```

  - **期待値：** `status` は必須。`output`・`hit`・`issueCode` は書いたものだけを比べる。`hit` は結果と同じ形（`{ kind: 'row', id }` か `{ kind: 'default' }`）で書く。行の `id` が `default` でも、その行と既定値を取り違えない。
  - **実行：** `runSavedTests` は各 case を評価し、合否と実際の結果（`conditions` の trace 付き）を返す。`checkPublication` はこれを実行し、1件でも不合格なら `publishable: false` にする。
  - **revision との関係：** テストは `target.id` だけを指し、revision は指さない。定義の revision をまたいで使い続け、意味が変わったところでテストを直す。テストを直しても定義の digest は変わらない。
  - **上限：** case 数（既定 256）と1件の入力の大きさに上限を置く。入力は R1a の入力の上限で検査する。
- **理由：**
  - **定義と分ける：** テストを定義に入れると、テストを足すだけで新しい revision と digest が要る。
  - **移行の回帰データ：** 企画書 6.4 は、既存の条件を置き換えるときに「旧条件の意味を回帰データで固定してから移行」することを求める。保存テストはその回帰データの置き場所になる。
  - **データの扱い：** テストの入力は合成データにする。実データを入れないことは、ホストの運用の責務である。

### D-R2-10　置き場所とサイズ

- **推奨：** root の `@draflow/rules` には何も足さない。
  - `@draflow/rules/table`：決定表の型・検証・`evaluateDecisionTable`。R1a の条件評価を共有する（`state` と同じ作り）。
  - `@draflow/rules/manage`：digest・差分・保存テスト・公開前の検証。`table` を import する。
  - **サイズ：** root の予算 6.3 KB は変えない。`table` と `manage` は、それぞれ単独でバンドルした値を計測し、計測値 +20% を予算にする（R1a-04 と同じ決め方）。
  - **境界試験：** root と `table` にハッシュの処理と WebCrypto の参照がないことを検査する（R-12）。`manage` だけが `crypto.subtle` を参照してよい。
- **上限：** 決定表の行数に `maxRows`（既定 256）を足す。条件数の上限 `maxConditions` は表全体で数える。

## 3. 範囲外

- COLLECT、動的な出力式、Rule 間の参照、完全な DMN 互換（企画書 6.5、15.3）。要件が出てから判断する。
- 管理画面と決定表の編集画面（D-R2-6）。R1c で扱う。
- 汎用の Inbox（U1）。
- Prood の Phase 8.4 の自動化ルールの置き換え（R1b-04 の判断のまま）。
- 定義のストアを Draflow のサーバーに持つこと（D-R2-5 で案 A を採った）。
- digest を認可の根拠にすること。
- S2・H2。

## 4. Issue 分割

1 issue = 1 delta とする。T は Draflow とテスト用ホストだけで完了する。P は Prood の作業で、受入は Draflow のキットと縦断試験である。

| ID | 変更 | 主なファイル | 受入の中心 |
| --- | --- | --- | --- |
| R2-00 | 本書の決定の記録（完了） | `docs/adr/0005-decision-tables-publication.md`、`docs/adr/0001-rules-package.md` | D-R2-1〜D-R2-10 と PO の決定が記録される。ADR 0001 の subpath の一覧と依存の向きを更新する |
| R2-01 | 決定表の型と検証、`table` subpath の骨組み（完了） | `packages/rules/src/table/*.ts`、`packages/rules/package.json`、`scripts/size-report.mjs`、`scripts/package-check.mjs`、境界試験 | `draflow.decisionTable` を path 付きで検証する：未知の `hitPolicy`、空の `rows`、行の `id` の欠落・重複、`outputSchema` に合わない `then`・`default`、`maxRows`・`maxConditions` の境界値。`evaluateRule` に決定表を渡すと `not_a_rule`。tarball だけで import できる |
| R2-02 | 決定表の評価（完了） | `packages/rules/src/table/evaluate.ts`、`packages/rules/test/fixtures/table-*.json`、`apps/demo/test/rules-equivalence.spec.mjs` | R-10：FIRST は定義順で最初の行、後ろは `skipped`。UNIQUE は全行を評価し、2行以上で `conflict`。既定値は `hit.kind: 'default'`、既定値なしの未一致は `notMatched`、入力の誤りは `invalid` で、それぞれ区別される。同じ fixture を Node と Chromium で評価し一致する。サイズを計測して予算を置く |
| R2-03 | digest の規約（完了） | `packages/rules/src/manage/digest.ts`、`packages/rules/test/fixtures/digest-vectors.json`、Playwright の同値試験 | test vector が Node と Chromium で一致する。キーの順序だけが違う定義は同じ digest。plain data でない定義は拒否する。root と `table` にハッシュの処理がない（R-12） |
| R2-04 | 差分（完了） | `packages/rules/src/manage/diff.ts` | D-R2-8 の各種類（行の追加・削除・移動・変更、schema の field、`hitPolicy`、`default`、文書の種類の違い）を fixture で確かめる。入力を変更しない |
| R2-05 | 保存テストと公開前の検証（完了） | `packages/rules/src/manage/tests.ts`、`packages/rules/src/manage/publication.ts` | `draflow.ruleTests` の検証、各期待値の比較、不合格で `publishable: false`、同じ `id`・`revision` に違う digest の候補を拒否、revision が前より大きくない候補を拒否。`manage` のサイズを計測して予算を置く |
| R2-06 | Rule Evaluate ノードの決定表対応（完了） | `packages/rule-node/src/node.ts`、`packages/rule-node/test/*.ts`、`apps/server/test/rule-node.test.mjs` | 決定表を固定参照で解決し、行と既定値は Matched、未一致は Not matched、競合はノードの失敗。`json.rule.hit` が載る。既存の `draflow.rule` の試験は変えずに通る。`NodeHost` で再起動後も同じ結果 |
| R2-07 | キットの公開契約（kit 0.4.0）（完了） | `packages/host-conformance/src/*`、テスト用ホスト | 新しい能力 `rulePublication`：公開した revision を同じ内容で解決できる、同じ `id`・`revision` に違う内容を公開できない、`latest` に解決しない、run が参照中の revision を消さない、新しい公開の digest が `computeContentDigest` と一致する。テスト用ホストが全 case に合格する |
| R2-08 | 縦断試験（完了） | `apps/server/test/r2.test.mjs`、`apps/server/test/fixtures/r2/*` | テスト用ホストに決定表を `checkPublication` を通して公開し、承認経路の選択を決定表で行う Workflow が3つ以上の経路に振り分ける。保存テストの不合格で公開が止まる。旧 revision を参照する run は、新 revision の公開後も旧 revision で進む |
| R2-P1 | Prood の定義の保存と公開（依頼書：[r2-p1-handoff.md](r2-p1-handoff.md)）（完了：Prood #48・`1a90f32`） | Prood（`draflow-adapter.ts` の定数を置き換える） | kit 0.4.0 の `rulePublication` の case に、SQLite と PostgreSQL で合格する。新しい公開の digest は規約どおり。既存2ルールの扱いは D-R2-4 の決定に従う |
| R2-P2 | Prood での縦断（完了） | Draflow の `prood-integration` | R2-08 の縦断試験を Prood の上で `skipped` なしで通す。CI の Prood の固定コミットを上げる |

**順序：**
- R2-00 は最初に出し、PO の決定が出たら更新する。
- R2-01 → R2-02 → R2-06 は順番に進める。
- R2-03 は R2-01 と並行してよい。R2-04 は R2-01 の後。
- R2-05 は R2-02・R2-03・R2-04 の後。R2-07 は R2-03・R2-05 の後。R2-08 は R2-06・R2-07 の後。
- R2-P1 は R2-07 の後、R2-P2 は R2-P1 と R2-08 の後。I1b と同じく、Prood への依頼は R2-07 のマージ後に、キットの tarball と依頼書で渡す。

## 5. v0.3 受入ケースとの対応

| 受入ケース | 確認する Issue | 方法 |
| --- | --- | --- |
| R-10 FIRST の順序、UNIQUE の複数一致、未一致・既定値 | R2-02、R2-06 | vitest、fixture、Node と Chromium の同値試験 |
| R-07 新版の公開、依存の欠落、意味論の変更 | R2-05、R2-07、R2-08 | 同じ revision の上書きの拒否、旧 revision を参照する run が旧 revision で進む |
| R-03 上限 | R2-01、R2-05 | `maxRows`・保存テストの上限の境界値 |
| R-04 Node とブラウザの同値 | R2-02、R2-03 | 決定表の評価と digest の vector を Node と Chromium で比べる |
| R-08 Rules だけの consumer | R2-01、R2-03 | `package:check` で `table` と `manage` を tarball から import する |
| R-12 digest を評価器で扱わない | R2-03 | 境界試験（root と `table` にハッシュの処理がない） |
| P-02 従来構成への非混入 | R2-01、R2-06 | root の予算 6.3 KB と既存の element・demo の値が変わらない。既存のノード試験を変えずに通す |
| R-09 Designer での JSON 往復 | R1c | R2 では扱わない。R2 の文書の形（行の `id`、順序）は R1c の往復試験の前提になる |

## 6. 計測

- **サイズ：** `table` と `manage` を単独でバンドルして計測し、計測値 +20% を予算にする。rule-node の予算は R2-06 で見直す。root の予算 6.3 KB は変えない。
  - **R2-01：** `table`（型と検証だけ）は 4.51 KB（4,622 B）gzip で、予算を 5.4 KB にした。
  - **R2-02：** 評価器を足して 6.03 KB（6,178 B）gzip になり、予算を 7.3 KB に改めた。root は 5,496 B。
  - **R2-03：** `manage`（digest の規約だけ）は 2.25 KB（2,301 B）gzip で、予算を 2.7 KB にした。root と `table` は変わらない。
  - **R2-04：** 差分を足して `manage` は 3.59 KB（3,680 B）gzip になり、予算を 4.4 KB に改めた。
  - **R2-05：** 保存テストと公開前の検証を足して `manage` は 9.56 KB（9,785 B）gzip になり、予算を 11.5 KB に改めた。保存テストを実行するため、規則と決定表の評価器を両方含む。公開の処理はホストのサーバーで行うものなので、ブラウザ向けの予算としては扱わない。
  - **R2-06：** rule-node（rules と `table` を外部にした値）は決定表に対応して 1.98 KB（2,026 B）gzip になり、予算を R1b の 2.1 KB から 2.4 KB に改めた。rules の各入口の値は変わらない。
  - **root：** main（`0fecf69`）で 5,437 B。R2-01 で検査の共通部分（版・見出し・出力・条件の検査と、`checkResolved` の文書の検査）を `table` から使えるように切り出し、5,499 B（+62 B）になった。予算 6.3 KB の範囲内である。

## 7. 実施の記録

### R2-01（決定表の型と検証）

- **入口：** `@draflow/rules/table` が `validateDecisionTable`・`TABLE_SCHEMA`・`DEFAULT_TABLE_LIMITS` と型を公開する。評価器は R2-02 で足す。
- **上限の置き場所：** `maxRows` は `RuleLimits` に足さず、`state` の `stateLimits` と同じ形で `tableLimits` に置いた。root の `DEFAULT_RULE_LIMITS` と `evaluateRule` の受け付けるオプションを変えないためである。条件・入力・出力の上限は `limits`（`RuleLimits`）をそのまま使う。
- **共有：** wrapper の検査（digest・`dependencies`・plain data・定義の大きさ）は `checkResolved` を、文書の検査を引数に取る形にして共有した。条件の検査は1つの `ConditionChecker` で全行を数える。
- **新しい reason：** `not_a_decision_table`・`unknown_hit_policy`・`no_rows`・`too_many_rows`。行の `id` の重複は `state` と同じ `duplicate_id`。
- **確かめたこと：** vitest 584 件（`packages/rules/test/table.test.ts` 15 件を追加）、サーバーの試験 337 件 pass・54 件 skip（変化なし）、`pnpm size`、`pnpm package:check`（tarball だけで `table` を import し、検証・重複 ID の拒否・`evaluateRule` の拒否を確かめる）。
- **評価時間：** `pnpm bench:rules` に、256 行・各行1条件の決定表の FIRST（最後の行で一致）と UNIQUE を足す。R1a と同じく上限は設けず、結果を本書に記録する。
  - **R2-02 の計測**（Node 22、Apple Silicon、5,000 回、定義 19,483 B）：

    | hitPolicy | trace | p50 | p95 | p99 |
    | --- | --- | --- | --- | --- |
    | first | none | 0.322 ms | 0.407 ms | 0.499 ms |
    | first | conditions | 0.296 ms | 0.402 ms | 0.489 ms |
    | unique | none | 0.331 ms | 0.407 ms | 0.495 ms |
    | unique | conditions | 0.299 ms | 0.407 ms | 0.497 ms |

    R1a の 256 条件の規則（約 0.2 ms）と同じく、時間の大半は毎回の定義の検証である。行数が同じなら FIRST と UNIQUE の差は誤差の範囲だった。`compileRule` に当たるものは、R1a と同じ理由で今は足さない。

### R2-02（決定表の評価）

- **入口：** `evaluateDecisionTable(resolved, input, { limits?, tableLimits?, trace? })`。結果は ADR 0005 の2のとおりで、`matched` は `hit` と `output` を必ず持つ。
- **評価器の共有：** root の `Evaluator` を行ごとに作り、入力の値と issue の collector を共有する。行の trace はその `Evaluator` の trace をそのまま使う。飛ばした行は、R1a の短絡と同じく全条件を `skipped` で記録する。
- **競合の issue：** `{ code: 'conflict', reason: 'multiple_rows_matched', path: '/rows', rows: [...] }`。`DecisionIssue` に `rows`（当たった行の `id`、定義順）を足した。入力値は持たない。
- **fixture：** `packages/rules/test/fixtures/table-evaluation.json`（18 件）。FIRST の順序と並べ替え、既定値の有無、UNIQUE の単一一致・全行評価・競合（既定値があっても競合）、行の `invalid` が後ろの行を `skipped` にすること、入力の誤り、検証の失敗、`default` という `id` の行、trace の3種類、未知の trace を含む。vitest と Chromium（`apps/demo/test/rules-equivalence.spec.mjs`）で同じ結果になることを確かめる。
- **確かめたこと：** vitest 609 件、Playwright の同値試験 3 件、サーバーの試験 337 件 pass・54 件 skip（変化なし）、`pnpm size`、`pnpm package:check`（tarball から行・既定値・競合を評価する）、`pnpm bench:rules`。

### R2-03（digest の規約）

- **入口：** `@draflow/rules/manage` が `canonicalJson` と `computeContentDigest` を公開する。どちらも定義の誤りを例外にせず、`{ ok: false, issues }` で返す。`computeContentDigest` が reject するのは WebCrypto がない環境だけである。
- **規約の実装：** plain data の検査（定義の検証と同じ上限）を通してから、キーを UTF-16 のコード単位の順に並べ、プリミティブは `JSON.stringify` で書く。RFC 8785 の数値の表記と文字列のエスケープは、ECMAScript の `JSON.stringify` と同じである。対になっていないサロゲートは `lone_surrogate` で拒否する。
- **境界：** WebCrypto を読むのは `src/manage/webcrypto.ts` の1か所だけで、型も rules の中に持つ。境界試験は、その1か所を除いてホストのグローバルの参照がないこと、root・`state`・`table` の入口から `manage` に import で届かないこと（R-12）を検査する。UTF-8 の符号化は自前で、Node の `Buffer` と同じバイト列になることを試験で確かめる。
- **test vector：** `packages/rules/test/fixtures/digest-vectors.json`（10 件）。digest は `node:crypto` で計算し、試験する WebCrypto の経路とは独立させた。キーの順序、入れ子、RFC 8785 の数値と UTF-16 のキー順の例、文字列のエスケープ、空の入れ物、決定表の fixture とキーを逆順にした同じ表（同じ digest）、`agent-change.route@1`、定数を1つ変えた定義（別の digest）を含む。
- **ブラウザ：** `crypto.subtle` は安全なコンテキストでしか使えない。Chromium の同値試験は HTTPS のページで vector を計算する。
- **Prood の digest との違い：** Prood の公開済みの2ルールの digest は、定数の書き順のままの `JSON.stringify` の結果をハッシュしたものである。キーが並べ替えられていないので、規約の digest とは一般に一致しない（vector の `agent-change.route@1` は `sha256:5e58dea4…`）。D-R2-4 のとおり、公開済みの revision は保存した digest のまま使う。
- **確かめたこと：** vitest 629 件、Playwright の同値試験 4 件、サーバーの試験 337 件 pass・54 件 skip（変化なし）、`pnpm size`、`pnpm package:check`（tarball から canonical JSON と digest を計算する）。

### R2-04（差分）

- **入口：** `diffDefinitions(before, after, { limits? })` を `@draflow/rules/manage` に足した。結果は `{ ok: true, changes }` か `{ ok: false, issues }` で、例外は投げない。
- **変更の形：** `{ part, change, path, row?, field?, before?, after? }`。`change` は `added`・`removed`・`changed`・`moved`。`path` は `after` の中の JSON Pointer で、削除だけは `before` の中を指す。`part` は ADR 0005 の7の単位（`document`・`header`・`semantics`・`hitPolicy`・`inputSchema`・`inputField`・`outputSchema`・`outputField`・`when`・`then`・`row`・`rowCondition`・`rowOutput`・`default`・`other`）。
- **並び：** 見出し、意味論、hitPolicy、入力スキーマ、出力スキーマ、`when`、`then`、行（削除した行を先に、次に `after` の行の順）、既定値、その他。同じ入力からはいつも同じ並びになる。
- **行の移動：** 両方にある行の並びの最長共通部分列から外れた行を `moved` とする。行の挿入や削除でずれただけの行は移動にしない。2行の入れ替えは、`after` で先に来た行を移動とする。`id` は一意なので、最長共通部分列は `after` の順に並べた `before` の位置の最長増加部分列として O(n log n) の時間と O(n) のメモリで求める。検証前の候補は `maxRows` を超えうるため、行数の2乗のメモリは使わない。
- **path：** 行に残っていたプロパティが消えた場合（行の `when` や `then` の削除など）、path は `before` でその行があった位置を指す。
- **プロパティの読み方：** 自分のプロパティだけを読む。`toString` のような名前の field も、継承した値と取り違えない。
- **検証との関係：** 両方が plain data のオブジェクトであることだけを確かめる。検証に通らない候補とも比べられるようにするためで、検証は R2-05 の `checkPublication` が行う。行の `id` が欠けているか重複していれば、行は `/rows` 全体で比べる。
- **扱いを決めていない文書：** `draflow.state` などの、規則と決定表以外のプロパティは、`other` として値全体で比べる。
- **確かめたこと：** vitest 647 件（`packages/rules/test/diff.test.ts` の 18 件を追加）、`pnpm typecheck`、Playwright の同値試験 4 件、サーバーの試験 337 件 pass・54 件 skip（変化なし）、`pnpm size`、`pnpm package:check`（tarball から revision の変更と行の移動を差分にする）。

### R2-05（保存テストと公開前の検証）

- **入口：** `@draflow/rules/manage` に `runSavedTests`・`checkPublication`・`RULE_TESTS_SCHEMA`・`DEFAULT_TEST_LIMITS` を足した。
- **保存テストの検査：** `draflow.ruleTests` の文書を path 付きで検査する。`target.id`、case の `id`（必須・一意）、`input`（オブジェクトであること。入力スキーマに合うかは case が `invalid` として試験しうるので、ここでは見ない）、期待値（`status` は必須、`output` と `hit` は `matched` のときだけ、`issueCode` は `invalid` のときだけ、`hit` はタグ付きの形）。新しい reason は `not_rule_tests`・`no_cases`・`too_many_cases`・`unknown_status`・`expectation_not_applicable`・`invalid_hit`・`unknown_issue_code`・`target_mismatch`。
- **実行：** 定義と保存テストの両方が検証に通り、`target.id` が定義の `id` と同じときだけ実行する。各 case を `conditions` の trace で評価し、書かれた期待値だけを比べて、違ったもの（`status`・`output`・`hit`・`issueCode`）を返す。規則に `hit` を期待した case は必ず不合格になる。
- **公開前の検証：** ADR 0005 の5のとおり。digest を先に算出し、その digest で wrapper を作って検証する。検証に通らない候補には保存テストを実行しない。`previous` があれば差分を返す。
- **確かめたこと：** vitest 664 件（`packages/rules/test/publication.test.ts` の 17 件を追加）、`pnpm typecheck`、Playwright の同値試験 4 件、サーバーの試験 337 件 pass・54 件 skip（変化なし）、`pnpm size`、`pnpm package:check`（tarball から revision 2 が公開できること、行を逆順にした候補が保存テストで止まることを確かめる）。

### R2-06（Rule Evaluate ノードの決定表対応）

- **解決：** パラメーターは変えていない。解決した文書の `schema` が `draflow.decisionTable` なら `validateDecisionTable` と `evaluateDecisionTable` を、それ以外は従来どおり `validateRuleDefinition` と `evaluateRule` を使う。`schema` は検証の前に自分のプロパティの値として読み、ホストの getter を動かさない。規則でも決定表でもない文書は、規則として検査され `not_a_rule` で失敗する。
- **型：** `RuleResolver` は `ResolvedRuleDefinition | ResolvedDecisionTable` を返せるようになった（`ResolvedDefinition`）。規則だけを返す既存の resolver はそのまま型が合う。`RuleEvaluateResult` に決定表の `matched`（`hit` 付き）と `notMatched` を足した。
- **出力：** 行と既定値は Matched、既定値のない未一致は Not matched へ流す。`json.rule` は `status`・`hit`・`output`・`evidence`・`trace`（`{ rows }`）を持つ。`value` は規則と同じく載せない。
- **失敗：** UNIQUE の競合は新しいエラーコード `rule_conflict` で、メッセージに当たった行の `id` を載せる（定義のデータで、入力の値ではない）。それ以外の `invalid` は従来どおり `rule_input_invalid` である。
- **上限：** ホストは `tableLimits`（`maxRows`）をノードの作成時に渡せる。条件と入出力の上限は `limits` を共有する。
- **依存：** rule-node が import する rules の subpath は `./table` だけで、境界試験がそれを検査する。`./manage` と `./state` は import しない。
- **確かめたこと：** vitest（`packages/rule-node/test/node.test.ts` に決定表の 8 件を追加。既存の規則の試験は変えずに通る）、`pnpm typecheck`、サーバーの試験（`apps/server/test/rule-node.test.mjs` に、`NodeHost` の再起動後に同じ revision の決定表で行と既定値に振り分ける試験と、UNIQUE の競合で run が失敗する試験を追加）、`pnpm size`、`pnpm package:check`（tarball から決定表の行に振り分ける）。

### R2-07（キットの公開契約、kit 0.4.0）

- **能力：** `ConformanceHost.rulePublication`（`RulePublication`）を足した。ない host では、新しい case は `skipped` になる。契約の種類に `rule-publication` を足した。
  - `prepare(scene)`：公開してよい利用者（`publisher`）をテナントに用意する。scene のほかの利用者は公開できない。
  - `publish({ tenantId, actor, definition, tests? })`：wrapper のない定義の文書を公開する。結果は `published`（`id`・`revision`・`contentDigest`）か `refused`（`reasons`）。理由は `forbidden` と `checkPublication` の理由である。
  - `resolve({ tenantId, id, revision })`：その revision だけを、Rule Evaluate ノードの resolver が返す形（`definition`・`contentDigest`・`dependencies`）で返す。なければ `undefined`。
  - `revisions({ tenantId, id })`：各 revision の `contentDigest`・`publishedBy`・`publishedAt`（監査）。
- **ホストへの求め：** 公開の前に、同じ `id` の最新の revision を `previous` にして `checkPublication` を実行し、`publishable` のときだけ、その digest で保存する。同じ `id` の公開は直列にする。テナントごとに持つ（Prood の `createDraflowHostAdapter` は組織ごとに resolver を作る）。
- **case（5件）：**

  | case | 確かめること |
  | --- | --- |
  | `rule-publication.publish-resolve` | 決定表と規則が同じ内容と規約の digest で解決できる、別テナントからは解決できない、解決の結果は複写である、公開者と時刻が記録される |
  | `rule-publication.immutable` | 同じ revision の別の内容（`revision_conflict`）、同じ内容（`already_published`）、小さい revision（`revision_not_newer`）を拒否する。同じ revision の同時の公開は1つだけが保存される |
  | `rule-publication.exact` | 頼んだ revision だけを返す。ない revision（0・負・小数・大きな値を含む）と ID は `undefined` |
  | `rule-publication.retained` | 新しい revision の公開、時間の経過、ホストの sweep のあとも、古い revision が同じ内容と記録で解決できる |
  | `rule-publication.checked` | 公開者でない利用者と別テナントの利用者は `forbidden`。検証に通らない定義、保存テストの誤り・不合格では何も保存しない。保存テストは候補に対して実行される |

- **依存なし：** キットは実行時の依存を持たないまま（I1a-05）。digest は、キットの中の `canonicalDigest`（`node:crypto` を使う規約の写し）で確かめる。キットの試験で、R2-03 の test vector とキットの定義について `computeContentDigest` と一致することを確かめる。キットの定義はキーを規約の順に並べていないので、`JSON.stringify` をハッシュするホストは不合格になる。
- **テスト用ホスト：** `createTestHost({ checkPublication })` のときだけ `rulePublication` を持つ。`checkPublication` は呼ぶ側が `@draflow/rules/manage` から渡す。公開は1つずつ処理し、検証と保存を1つの手順にする。
- **型：** `PublishRefusal` から `forbidden` を除いたものが `PublicationReason` と同じであること、`checkPublication` がそのまま `PublicationChecker` に合うことを型の試験で確かめる。
- **確かめたこと：** vitest（キットの試験に、digest の一致、`checkPublication` なしでの `skipped`、契約を破るホスト4種の検出を追加）、`pnpm typecheck`、`pnpm package:check`（キットの tarball だけでは公開の case だけが `skipped` になり、rules の tarball の `checkPublication` を渡すと 66 件すべてが通る）。
- **Prood への引き渡し：** R2-P1 の依頼は、本 issue のマージ後に kit 0.4.0 の tarball と依頼書で渡す。

### R2-08（縦断試験）

- **試験：** `apps/server/test/r2.test.mjs`（3件）と `apps/server/test/fixtures/r2/approval-route.mjs`。I1a・I1b と同じく、ホストをドライバーとして受け取り、キットの `ConformanceHost` だけを通して観察する。
- **公開と解決：** テスト用ホストは `checkPublication` を渡して作り（R2-07）、決定表を `rulePublication.publish` で公開する。ワーカーの Rule Evaluate ノードは、ホストの `rulePublication.resolve` から解決する。Workflow は公開の結果（`id`・`revision`・`contentDigest`）を固定参照にする。
- **承認経路の表：** `due-change.approval-route`（FIRST）。14日以上は `workspaceAdmin`、5日以上は `projectAdmin`（revision 2 では10日以上）、1日以上は `projectLead`、それ以外は既定値の `taskRequester`。標準ノードに Switch はないので、Workflow は `json.rule.output.approvalRoute` を If ノードの連なりで4つの承認に振り分ける。
- **確かめること：**
  - 21日・7日・2日・-3日の変更が、行3つと既定値で4つの承認に振り分けられ、それぞれ承認後に適用される。各 run の `json.rule` に revision 1 と `hit` が載る。
  - 7日の経路を変える revision 2 は、保存テストが前の経路を期待しているので `tests_failed` で公開されない。行を逆順にした候補も止まる。テストを新しい経路に直すと公開できる。
  - revision 1 で承認待ちの run は、revision 2 の公開と Workflow の切り替え、ワーカーの再起動のあとも revision 1 の経路で進む。次の依頼は revision 2 で振り分けられる。revision 1 は同じ内容のまま解決できる。
- **ハーネス：** `setup` に、Rule Evaluate ノードの resolver を作る `rules(kit, scene)` を足した。ドライバーに `skipRules` を足し、Prood は `rulePublication` を持つまで `skipped`（理由は R2-P1）になる。I1a の Workflow の部品（`node`・`edge`・`send`）を共有する。
- **CI：** Prood 上の縦断（CI の `prood-integration`）に `r2.test.mjs` を足すのは R2-P2 で行う。
- **確かめたこと：** サーバーの試験 342 件 pass・57 件 skip（R2 の3件が加わり、Prood の3件が skip）、`pnpm typecheck`、vitest 685 件、`pnpm package:check`。Prood の checkout（`5b9908a`）を指定すると、R2 の試験は理由付きで skip になる。

### R2-P1 の依頼

- **依頼書：** [r2-p1-handoff.md](r2-p1-handoff.md)。Prood が実装する範囲（ワークスペースごとの保存、`checkPublication` を通す公開の use case、固定した revision だけの解決、既存2ルールの D-R2-4 の扱い）、合格の基準（kit 0.4.0 の `rule-publication` の5件と既存の case）、取り込む tarball、指示文をまとめた。
- **tarball：** kit 0.4.0 と `@draflow/rules` 0.1.0。Prood は公開の use case で `checkPublication` を使うので、`@draflow/rules` も取り込む。sha256 は依頼書の第5節にある。
- **pack の再現性：** `pnpm pack` は `workspace:` の範囲を置き換えるときに依存の並びを変えることがあり、tarball のバイト列が実行ごとに変わった。`.pnpmfile.cjs` の `beforePacking` で依存の並びを固定し、2回の pack ですべての tarball が同じバイト列になることを確かめた。

### R2-P1（Prood の実装、完了）

Prood #48 が `1a90f32` で main に入った（2026-12-05）。Draflow は報告を Prood の main で確かめ、R2-P2 で CI の固定コミットにした。

- **取り込み：** kit 0.4.0 と `@draflow/rules` 0.1.0。tarball の sha256 は依頼書と同じ（`35e5e9e0…`・`fae61243…`）で、ローカルパッチは0件。`UPSTREAM.json` は Draflow `0f92430`（#115）を記録する。
- **キット：** SQLite・PostgreSQL 16・PostgreSQL 18 で 66 件すべてが通り、`skipped` はない（Prood の報告）。
- **Prood が決めたこと（依頼書の第8節）：**
  - 保存先は `published_rule_revisions`（`UNIQUE (workspace_id, rule_id, revision)`）。更新と削除の手段を持たず、`runExpiry` と保持期間の処理の対象外。保存テストは同じ行に保存する。
  - 公開できるのは、無効化されていないワークスペースの `admin` だけ。
  - 同じ ID の公開は、PostgreSQL では advisory lock、SQLite では `BEGIN IMMEDIATE` と一意制約で直列にする。公開は同じトランザクションで outbox に `rule.definition.published` として記録する。
  - 既存の2ルールは定数を読む経路を残し、今の digest のまま全ワークスペースから解決できる（D-R2-4）。revision 2 の公開では revision 1 を `previous` にする。
- **変わった型：** Prood の `resolveRule` は Promise を返すようになった。Rule Evaluate ノードの `RuleResolver` は Promise を受け付けるので、ワーカーは変えずに動く。

### R2-P2（Prood での縦断）

- **CI：** `prood-integration` の Prood の固定コミットを `1a90f32` に上げ、SQLite と PostgreSQL の両方の実行に `r2.test.mjs` を足した。
- **試験の変更：** `prood-worker.test.mjs` は Prood の `resolveRule` の結果を `await` する（R2-P1 で Promise になった）。
- **確かめたこと：** Prood `1a90f32` の上で、CI の `prood-integration` と同じ組み合わせを手元で実行した。
  - SQLite：I1a・I1b・R2 の縦断と障害の試験、ワーカーの試験、業務の試験。73 件 pass、`skipped` なし。
  - PostgreSQL 18（ホストと Draflow の台帳の両方）：同じ試験と業務の試験。73 件 pass、`skipped` なし。
  - Playwright：Prood の画面の試験（SQLite で7件、PostgreSQL で U-01・U-02 の5件）が通る。
  - R2 の3件は、テスト用ホストと Prood の両方で `skipped` なしで通る。
- **Prood 側の対応：** R2-P1 の公開の処理は use case とキットのホストからしか呼べず、Prood のサーバーに公開の API がない。公開の API（headless）、既存2ルールの digest の注記、Draflow の CI が import する入口を変えるときの知らせ方を、[r2-p2-prood-handoff.md](r2-p2-prood-handoff.md) で Prood に依頼する。

### R2-P2 の Prood 側の対応（完了）

Prood #50 が `9ac62ff` で main に入った（2026-12-06）。Draflow は報告を Prood の main で確かめ、CI の固定コミットにした。

- **公開の API：** `apps/server/src/routes/rules.ts`。認証は Prood のセッションで、`latest` で定義を返す入口はない。
  - 公開：`POST /api/v1/workspaces/:workspaceId/rules/publish`。無効化されていない `admin` だけ（判定は use case の中）。成功は 201。拒否は `reasons` を use case の並びのまま返し、`forbidden` は 403、`revision_conflict`・`already_published`・`revision_not_newer` は 409、検証の誤りと保存テストの不合格は 422、本文が 256 KiB を超えると 413。
  - 一覧：`GET .../rules/:ruleId/revisions`。取得：`GET .../rules/:ruleId/revisions/:revision`。どちらもワークスペースのメンバーに許し、それ以外とない revision は 404。
- **既存の2ルール（D-R2-4）：** 一覧と取得で revision 1（`publishedBy: "system"`）として返し、`legacyDigest: true` を付ける。規約外の digest であることを、コードと Prood の ADR 0007 に明記した。
- **Draflow への影響：** Draflow の CI が import する入口は変わっていない（Prood の報告。キットの tarball、`prood-conformance-host.ts`、`prood-u01-app.ts` に差分がなく、`draflow-adapter.ts` の差分はコメントだけであることを確かめた）。`1a90f32..9ac62ff` には Prood の Stage 4 の migration v29（`email_notifications`）も含まれる。
- **確かめたこと：** Prood `9ac62ff` の上で、CI の `prood-integration` と同じ組み合わせを手元で実行した。SQLite で 73 件、PostgreSQL 18（ホストと Draflow の台帳の両方）で 73 件が pass し、`skipped` はない。R2 の3件は Prood の上で両方とも通る。Playwright の Prood の画面の試験も、SQLite で7件、PostgreSQL で5件が通る。

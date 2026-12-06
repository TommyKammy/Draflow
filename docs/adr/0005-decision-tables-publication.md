# ADR 0005　決定表、digest の規約、公開管理

- **状態**　採用（2026-12-05）。PO が D-R2-4・D-R2-5・D-R2-6 を推奨案で確定した。実装は R2-01 以降。
- **対象**　`packages/rules` の新しい subpath `@draflow/rules/table` と `@draflow/rules/manage`、`packages/rule-node`、`packages/host-conformance`（kit 0.4.0）
- **関連**　機能拡張企画書 v0.3 第6.3節・第6.5節・第13.1節（R2）、受入ケース R-10、[R2 計画](../rules-r2-plan.md)、[ADR 0001](0001-rules-package.md)、[ADR 0002](0002-rule-node.md)

## 背景

企画書 v0.3 は R2（Rules Management）に、決定表 FIRST/UNIQUE、公開管理、差分、保存テストを求めている。完了条件は、初期から存在する不変 revision を維持し、未一致・競合・順序を明示することである（R-10）。

R1a・R1b の時点で、次のことが決まっていなかった。

- **digest の算出規約。** 評価器は受け取った `contentDigest` を証跡に複写するだけである（ADR 0001 の7）。企画書 6.3 は「算出規約を固定する」と求めているが、規約はなかった。Prood は `JSON.stringify` の結果をハッシュしており、キーの順序に依存する。
- **公開の持ち主。** Prood はルールを定数で持ち、保存と公開の仕組みがない。キットにもルールの公開の契約がない。
- **決定表の形と結果。** `draflow.rule` は条件が1つで、出力も1つである。複数の経路を持つ承認経路の選択は、`draflow.rule` を経路の数だけ並べることになる。

## 決定

### 1. 決定表の文書

- **別の文書にする。** `schema: 'draflow.decisionTable'`、`schemaVersion: 1` とする。`draflow.rule` の新しい `schemaVersion` にはしない。`schemaVersion` は同じ文書の構造の契約で（企画書 6.3）、決定表は別の種類の文書だからである。
- **`draflow.rule` と共通の部分。** `id`・`revision`・`semanticsVersion`・`title`・`description`・`metadata`・`inputSchema`・`outputSchema` は同じ形と意味である。ホストへの渡し方も同じ `{ definition, contentDigest, dependencies }` で、`dependencies` は空だけを受ける。
- **固有の部分。**
  - `hitPolicy`：`first` か `unique`。
  - `rows`：1行以上。各行は `{ id, when, then }`。`when` は `strict/1` の `Condition`。`id` は必須で表の中で一意。trace・差分・保存テストは行を `id` で指す。
  - `default`：省略できる。あれば `{ then }`。省略は「既定値なし」を明示する。
  - `outputSchema`：必須。どの行の `then` も `default.then` も、検証で `outputSchema` に合うことを確かめる。
- **古い consumer。** `evaluateRule` に決定表を渡すと `not_a_rule` の `invalid` になる。黙って誤評価しない。

### 2. 決定表の結果

| 場合 | 結果 |
| --- | --- |
| 行に当たった | `matched`、`hit: { kind: 'row', id, index }`、`output` はその行の `then` の複写 |
| どの行にも当たらず、`default` がある | `matched`、`hit: { kind: 'default' }`、`output` は `default.then` の複写 |
| どの行にも当たらず、`default` がない | `notMatched`。`output` は持たない |
| UNIQUE で2行以上に当たった | `invalid`。issue の code は新しい `conflict`、reason は `multiple_rows_matched`、path は `/rows`。当たった行の `id` を `DecisionIssue.rows` に定義順で全部持ち、入力値は持たない |
| 定義・入力・上限の誤り | R1a と同じ `invalid` |

- **状態は3つのまま。** `RuleResult` と同じ `matched`・`notMatched`・`invalid` にし、Rule Evaluate ノードの2出力と `invalid` の扱いをそのまま使えるようにする。既定値と行は `hit.kind` で区別する。
- **評価の順序。** FIRST は `rows` を配列の順に評価し、最初に当たった行で止める。後ろの行は trace で `skipped` になる。UNIQUE は競合を見つけるため全行を評価する。行の中の `all`・`any` の短絡は R1a と同じである。
- **行の中の `invalid`。** どちらの hitPolicy でも、行の評価で `invalid` が出たらそこで止め、表全体を `invalid` にする。後ろの行は `skipped` になる。
- **trace。** 行ごとに `{ row, result, conditions }` を持つ。`conditions` は R1a の `TraceEntry` で、path は表の中の JSON Pointer（`/rows/0/when/all/1` など）。
- **上限。** 行数に `maxRows`（既定 256）を足す。`RuleLimits` には入れず、`state` の `stateLimits` と同じく `tableLimits` で指定する。`maxConditions` は表全体で数える。

### 3. digest の算出規約

```
contentDigest = "sha256:" + 小文字16進( SHA-256( UTF-8( canonical(definition) ) ) )
```

- **canonical。** RFC 8785（JCS）に合わせる。
  - オブジェクトのキーは UTF-16 のコード単位の順に並べる。
  - 空白は入れない。
  - 数値は ECMAScript の `Number.prototype.toString` の表記（`-0` は `0`）。
  - 文字列は JSON の最小限のエスケープ。
- **先に検査する。** ADR 0001 の4（plain data）を通らない定義は、digest を出さずに拒否する。対になっていないサロゲートを含む文字列とキーも拒否する（`lone_surrogate`）。RFC 8785 は I-JSON を前提とし、I-JSON はこれを表せないためである。
- **対象。** `definition` の文書全体（`title`・`description`・`metadata` を含む）。`dependencies` は含めない。依存先は自分の digest を持ち、参照の側で固定するためである。`draflow.rule`、`draflow.decisionTable`、`draflow.state` のどれにも同じ規約を使う。
- **認可には使わない。** digest は参照の情報であり、認可の根拠にはしない（企画書 6.3）。
- **評価器では扱わない。** root と `table` の評価器は、今までどおり digest を算出も照合もしない（ADR 0001 の7）。

### 4. 既存 digest の移行（PO 決定）

- **公開済みの revision は、保存した digest のまま使う。** 新しい規約は、次に公開する revision から適用する。
- **理由。** Workflow の Rule Evaluate ノードは `contentDigest` を固定して持つ（ADR 0002）。算出し直すと、公開済みの Workflow と実行中の run の参照が一致しなくなり、ノードがエラーで止まる。
- **Prood。** `due-change.long-delay-route@1` と `agent-change.route@1` は今の digest のまま残る。規約に合わない digest であることを、Prood の記録に注記する（R2-P1）。

### 5. 公開の持ち主（PO 決定）

- **ホストが定義を保存し、公開する。** Draflow は headless の API とキットの契約を配る。業務記録・承認記録と同じく、業務の定義もホストが正本を持つ（PO 決定 D1）。
- **Draflow が配る API（`@draflow/rules/manage`）。**

  ```ts
  canonicalJson(definition, { limits? }): { ok: true; json } | { ok: false; issues };                    // 同期
  computeContentDigest(definition, { limits? }): Promise<{ ok: true; contentDigest } | { ok: false; issues }>; // WebCrypto
  diffDefinitions(before, after): DefinitionChange[];
  runSavedTests(resolved, tests, options?): { ok: true; report } | { ok: false; issues };
  checkPublication({ candidate, previous?, tests? }, options?): Promise<PublicationCheck>; // publishable、reasons、digest、issues、差分、テスト結果
  ```

  `checkPublication` は保存しない。`candidate` は wrapper のない定義の文書で、`previous` はホストが保存している直前の revision である。理由（`reasons`）は次のとおりで、空のときだけ公開してよい。
  - `invalid_definition`：規則か決定表として検証に通らない
  - `id_mismatch`：`previous` と `id` が違う
  - `already_published`：`previous` と同じ revision で、内容も同じ（公開するものがない）
  - `revision_conflict`：`previous` と同じ revision で、内容が違う
  - `revision_not_newer`：`revision` が `previous` より小さい
  - `invalid_tests`：保存テストが検証に通らないか、別の定義を対象にしている
  - `tests_failed`：保存テストの case が不合格

  同じ revision の内容は、digest ではなく正規形の JSON で比べる。4により、規約より前に公開した revision は規約に合わない digest を持つためである。
- **ホストの責務。**
  - 公開後は内容を変えない。同じ `id`・`revision` に違う内容を書かない。
  - 公開の操作と、その権限・監査。
  - 実行中の run・タスク・業務記録・監査期間が参照する revision を保持する（企画書 6.3）。
  - `resolveRule` が `latest` に解決しない（R1a からの責務）。
- **キットの契約（kit 0.4.0）。** 新しい能力 `rulePublication` として、上のホストの責務と「新しい公開の digest が `computeContentDigest` と一致する」を case にする。
  - **形（R2-07）。** `prepare`（公開者の用意）、`publish`（wrapper のない文書と任意の保存テスト。結果は `published` か、`forbidden` と `checkPublication` の理由による `refused`）、`resolve`（その revision だけ。Rule Evaluate ノードの resolver が返す形）、`revisions`（公開者と時刻）。定義はテナントごとに持つ。
  - **ホストの手順。** 同じ `id` の最新の revision を `previous` にして `checkPublication` を実行し、`publishable` のときだけその digest で保存する。同じ `id` の公開は直列にする。
  - **キットは依存を持たない。** digest は規約の写し（`canonicalDigest`）で確かめ、キットの試験で `computeContentDigest` と一致することを確かめる。

### 6. 管理画面（PO 決定）

- **R2 は headless の API とキットの契約までとする。** 画面は作らない。
- **Draflow の画面。** revision の一覧、差分の表示、保存テストの実行と結果、決定表の編集は、R1c の `rule-designer` で、同じ validator・evaluator・`manage` の API の上に作る。
- **Prood の画面。** 公開の操作をどの画面に置くかは Prood が決める。
- **R1c での形（追記、2026-12-06）。** 画面は任意のパッケージ `@draflow/rule-designer` に置く。Designer は保存も公開もせず、公開の依頼をイベントでホストに渡す（[ADR 0006](0006-rule-designer.md)）。

### 7. 差分

- **意味の単位で返す。** 同じ `id` の2つの revision について、変更の種類と JSON Pointer の path、前後の値を返す。定義の定数は機密値ではないので値を持ってよい。
- **種類。**
  - 決定表の行：`id` で対応を取り、追加・削除・移動（順序の変更）・条件の変更・出力の変更を分ける。FIRST では順序が結果を変えうるので、移動を別の種類にする。
  - `hitPolicy`・`default`・`semanticsVersion` の変更
  - `inputSchema`・`outputSchema` の field の追加・削除・型・必須・null 許可の変更
  - `title`・`description`・`metadata` の変更
  - `draflow.rule` の `when` と `then` の変更
  - 文書の種類が違う場合は、文書全体の置き換えとして1件
- **互換性は判定しない。** その変更で Workflow の入力の射影が壊れるかは、ホストと人が判断する。
- **検証しない。** 両方が plain data のオブジェクトであることだけを確かめ、検証に通らない候補とも比べられるようにする。

### 8. 保存テスト

- **定義とは別の文書。** `schema: 'draflow.ruleTests'`、`schemaVersion: 1`、`target: { id }`、`cases: [{ id, title?, input, expect }]`。テストを足しても、定義の revision と digest は変わらない。
- **期待値。** `status` は必須。`output`・`hit`・`issueCode` は書いたものだけを比べる。`hit` は結果と同じタグ付きの形（`{ kind: 'row', id }` か `{ kind: 'default' }`）で書き、行の `id` が `default` でも既定値と取り違えない。
- **revision をまたぐ。** テストは `target.id` だけを指す。意味が変わったところでテストを直す。
- **上限。** case 数（既定 256）、文書全体の大きさ（既定 1 MiB）、1件の入力（R1a の入力の上限）を検査する。case 数と文書の大きさは `testLimits` で指定する。
- **データ。** 入力は合成データにする。実データを入れないことはホストの運用の責務である。

### 9. パッケージの境界

- **root には足さない。** `@draflow/rules`（`.`）の API とサイズ予算 6.3 KB は変えない。
- **`./table`。** 決定表の型・`validateDecisionTable`・`evaluateDecisionTable`。R1a の条件評価を共有する（`./state` と同じ作り）。root と同じ境界試験（時計・乱数・IO・ホストのグローバルを参照しない）を適用する。
- **`./manage`。** digest・差分・保存テスト・公開前の検証。`./table` を import する。
  - **例外は1つだけ。** `globalThis.crypto.subtle.digest` の参照だけを許す。境界試験で、`manage` のこの1か所以外にハッシュ・WebCrypto・ホストのグローバルの参照がないことを検査する。型は rules の中に最小限の宣言を持ち、`lib` に DOM を足さない。
  - **UTF-8 は自前。** `TextEncoder` は使わず、rules の中で符号化する（ADR 0001 の5 と同じ考え方）。
  - **WebCrypto がない環境。** `computeContentDigest` は例外で拒否する（Promise を reject する）。定義の誤りは例外にせず `issues` で返す。ブラウザでは、安全なコンテキスト（HTTPS か localhost）でなければ `crypto.subtle` がない。`canonicalJson` は環境によらず使える。
- **依存の向き。** rules の subpath を import してよいのは、ADR 0001・0002 の規則のとおり rule-node（`./table` まで）と、試験・apps/server の試験だけである。rule-node は `./manage` を import しない。
- **サイズ。** `./table` と `./manage` は単独でバンドルした値を計測し、計測値 +20% を予算にする。

### 10. Rule Evaluate ノード

- **パラメーターは変えない。** `ruleId`・`revision`・`contentDigest` で固定参照し、解決した文書の `schema` で `evaluateRule` と `evaluateDecisionTable` を使い分ける。
- **出力は2つのまま。** `matched`（行か既定値）は Matched、`notMatched` は Not matched、`invalid`（UNIQUE の競合を含む）はノードの失敗である。`json.rule.hit` に当たったものを載せる。
- **既存の契約は変わらない。** `draflow.rule` を参照する Workflow の結果と `json.rule` の形は変えない。
- **失敗の区別。** UNIQUE の競合はエラーコード `rule_conflict` で、当たった行の `id` を示す。それ以外の `invalid` は `rule_input_invalid` のままである。決定表の行数の上限は、ホストがノードの作成時に `tableLimits` で渡す（R2-06）。

## 検討した代替案

| 案 | 採らなかった理由 |
| --- | --- |
| `draflow.rule` の `schemaVersion: 2` に `rows` を足す | `draflow.rule` の既存 consumer に、2つの形を読める実装を求める。別の種類の文書を同じ schema に入れることになる |
| 決定表の既定値を `notMatched` に `output` を付けて返す | `notMatched` は出力を持たない（ADR 0001）。R1b のノードは `notMatched` を Not matched に流すので、既定値の出力が経路と食い違う |
| 既定値を新しい状態 `defaulted` にする | ノードに3つ目の出力が要り、既存の `RuleResult` を使う側がすべて新しい状態を扱う必要がある。`hit.kind` で同じ区別ができる |
| UNIQUE の競合で最初の行を返す | 企画書 6.5 は複数一致を競合エラーとしている |
| digest に `JSON.stringify` をそのまま使う | キーの順序に依存する。保存先を変えたり DB の JSON 型を通したりすると、同じ定義の digest が変わる |
| 評価器で digest を算出・照合する | ADR 0001 の7と同じ理由（非同期化か同期ハッシュの同梱が要り、API とサイズに影響する） |
| 既存の revision を新しい規約で算出し直す（D-R2-4 の案 B） | 公開済みの Workflow と実行中の run の固定参照が一致しなくなる |
| Draflow のサーバーに定義のストアを持つ（D-R2-5 の案 B） | Prood と Draflow に二重の正本が生じ、PO 決定 D1 と食い違う |
| R2 で最小の管理画面を demo に作る（D-R2-6 の案） | R1c の Designer と重複するか、先取りになる |
| 保存テストを定義の中に入れる | テストを足すだけで新しい revision と digest が要る |

## 結果

- **得られること。** 決定表を、R1a と同じ意味論・同じ上限・同じ証跡の形で評価できる。一致・既定値・未一致・競合・評価エラーを区別できる（R-10）。digest は保存の仕方によらず同じ値になる。
- **ホストの作業。** Prood は定義の保存と公開を実装し、kit 0.4.0 の `rulePublication` に合格する必要がある（R2-P1）。
- **規約の混在。** D-R2-4 により、公開済みの2ルールは規約に合わない digest のまま残る。次の revision の公開で規約に移る。
- **サイズ。** root は変わらない。`./table` と `./manage` に新しい予算が加わる。
- **画面は後になる。** R2 の間、公開管理は API と試験だけで確かめる。人が使う画面は R1c と Prood に残る。
